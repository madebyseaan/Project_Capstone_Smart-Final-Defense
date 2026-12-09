/**
 * enrollproLifecycleStatus.ts — EnrollPro learner lifecycle-status helpers.
 *
 * EnrollPro exposes the lifecycle state through several different keys, and the
 * feed shape changes with the school year:
 *   - `/integration/v1/learners` (active year)      → `status` (application status)
 *   - `/integration/v1/learners` (archived year)    → `status: "ARCHIVED"`, while the
 *                                                     real terminal state lives on
 *                                                     `learner.learnerStatus`
 *   - `/integration/v1/default/smart/students`      → `enrollmentStatus`
 *   - EOSY section records                          → `eosyStatus`
 *
 * A transfer-out is often recorded only on `learnerStatus` (e.g. a learner
 * transferred out at the end of the year and never enrolled in the next one),
 * with `transferOutDate` null and `eosyStatus` still a promotion outcome.
 * Reading a single field silently hides those learners, so every feed read must
 * go through `classifyEpRow`, which treats an explicit terminal status as
 * authoritative over a non-terminal one (`ARCHIVED`, `OFFICIALLY_ENROLLED`).
 */

export type EpLifecycleStatus = "ENROLLED" | "DROPPED" | "TRANSFERRED" | "GRADUATED";

function nonEmptyStrings(values: unknown[]): string[] {
  return values.filter((value): value is string => typeof value === "string" && value.trim().length > 0);
}

/**
 * Keyword classification of an EnrollPro status. EnrollPro uses several
 * variants (OFFICIALLY_ENROLLED, TRANSFERRED_OUT, TRANSFERRED_OUT_TO_ALS,
 * DROPPED_OUT, SECTIONED, GRADUATED, COMPLETED, ...); match by keyword so no
 * variant is skipped. `TRANSFERRED_IN` means the learner is enrolled HERE.
 */
export function classifyEpStatus(raw: string | null | undefined): EpLifecycleStatus | null {
  const s = String(raw ?? "").toUpperCase().trim().replace(/[\s-]+/g, "_");
  if (!s) return null;
  if (s.includes("TRANSFER")) {
    return s.includes("_IN") || s.startsWith("TRANSFERRED_IN") ? "ENROLLED" : "TRANSFERRED";
  }
  if (s.includes("DROP")) return "DROPPED";
  if (s.includes("GRADUAT") || s.includes("COMPLETED")) return "GRADUATED";
  if (s.includes("ENROLL") || s === "SECTIONED") return "ENROLLED";
  return null;
}

/**
 * True for the statuses that remove a learner from the active roster.
 */
export function isEpTerminalStatus(
  status: EpLifecycleStatus | null,
): status is "DROPPED" | "TRANSFERRED" | "GRADUATED" {
  return status === "DROPPED" || status === "TRANSFERRED" || status === "GRADUATED";
}

/**
 * Best-effort lifecycle status string from any EnrollPro row shape.
 *
 * Authority precedence: `status`, `enrollmentStatus`, `eosyStatus` (and the
 * nested enrollment equivalents). Within that set an explicit terminal value
 * wins over a non-terminal one, because a lagging application status
 * ("OFFICIALLY_ENROLLED") must not mask a real `eosyStatus: "TRANSFERRED_OUT"`.
 *
 * `learnerStatus` / `learner.learnerStatus` is consulted ONLY when the
 * authoritative fields are empty or still say `ARCHIVED` (archived school years
 * keep the real outcome there). A stale `learnerStatus: "TRANSFERRED_OUT"` must
 * never override an active application status.
 */
export function readEpLifecycleStatus(row: any): string {
  if (!row) return "";
  const authoritative = nonEmptyStrings([
    row.status,
    row.enrollmentStatus,
    row.eosyStatus,
    row.enrollment?.status,
    row.enrollment?.enrollmentStatus,
  ]);

  for (const candidate of authoritative) {
    if (isEpTerminalStatus(classifyEpStatus(candidate))) return candidate;
  }

  // A real, non-terminal lifecycle status on the row blocks the learner-level
  // fallback: a stale `learnerStatus` must never override an active status.
  // Values without lifecycle meaning ("ARCHIVED", a promotion outcome) do not
  // block it — archived year rows keep the real outcome on `learnerStatus`.
  const lifecycleAuthoritative = authoritative.find((candidate) => classifyEpStatus(candidate) !== null);
  if (lifecycleAuthoritative) return lifecycleAuthoritative;

  const learnerFallback = nonEmptyStrings([
    row.learnerStatus,
    row.learner?.learnerStatus,
    row.learner?.status,
    row.lifecycleOutcome,
  ]);
  for (const candidate of learnerFallback) {
    if (isEpTerminalStatus(classifyEpStatus(candidate))) return candidate;
  }
  return authoritative[0] ?? learnerFallback[0] ?? "";
}

/** Convenience: classify straight from a feed row. */
export function classifyEpRow(row: any): EpLifecycleStatus | null {
  const classified = classifyEpStatus(readEpLifecycleStatus(row));
  if (classified) return classified;
  // No readable status string, but explicit lifecycle dates still identify a
  // terminal learner (helpful for admin-shaped rows).
  if (row?.transferOutDate) return "TRANSFERRED";
  if (row?.dropOutDate) return "DROPPED";
  return null;
}
