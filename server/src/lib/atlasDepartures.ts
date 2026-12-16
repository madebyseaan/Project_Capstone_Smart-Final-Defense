/**
 * atlasDepartures.ts — adapter for ATLAS `departures[]` (contract 2026-12-01).
 *
 * ATLAS owns the employment fact. SMART owns the consequences. This module only
 * normalizes the feed entry and matches classes; it never infers a departure
 * from a teacher disappearing, and it never guesses a missing date.
 *
 * Contract shape (top-level on GET /faculty-assignments/effective):
 *   departures: [{
 *     facultyId, facultyExternalId,
 *     reason: "RESIGNED" | "LEFT" | "RETIRED",
 *     on: "YYYY-MM-DD",
 *     state: "SCHEDULED" | "ACTIVE",
 *     classes: [{ subjectId?, sectionId?, toFacultyId|null, toFacultyExternalId|null }]
 *   }]
 */

export type DepartureReason =
  | "RETIRED"
  | "RETIRED_OR_RESIGNED"
  | "RESIGNED"
  | "LEFT"
  | "DECEASED"
  | "TRANSFERRED"
  | "OTHER";
export type DepartureState = "SCHEDULED" | "ACTIVE";
export type DepartureSource = "ATLAS" | "ADMIN" | "ENROLLPRO";

/**
 * FIX-07a2: enrichment precedence for an already-recorded departure reason.
 *
 * ATLAS can become more specific after SMART stored a generic reason (for
 * example RESIGNED from a legacy feed, later "Retired / Resigned"). Enrichment
 * is one-way: it upgrades to DECEASED, RETIRED or RETIRED_OR_RESIGNED and
 * never downgrades DECEASED or RETIRED. Resolved RESIGNED/LEFT/OTHER never
 * overwrite a stored reason.
 */
export function shouldEnrichDepartureReason(
  stored: DepartureReason | string | null | undefined,
  resolved: DepartureReason | string | null | undefined,
): boolean {
  const storedReason = String(stored ?? "").trim().toUpperCase();
  const resolvedReason = String(resolved ?? "").trim().toUpperCase();

  if (resolvedReason === "DECEASED") return storedReason !== "DECEASED";
  if (resolvedReason === "RETIRED") {
    return storedReason !== "RETIRED" && storedReason !== "DECEASED";
  }
  if (resolvedReason === "RETIRED_OR_RESIGNED") {
    return (
      storedReason !== "RETIRED" &&
      storedReason !== "RETIRED_OR_RESIGNED" &&
      storedReason !== "DECEASED"
    );
  }
  return false;
}

export interface DepartureClass {
  subjectId: number | null;
  sectionId: number | null;
  toFacultyId: number | null;
  toFacultyExternalId: string | null;
}

export interface NormalizedDeparture {
  atlasFacultyId: number | null;
  facultyExternalId: string | null;
  reason: DepartureReason;
  effectiveDate: Date;
  state: DepartureState;
  classes: DepartureClass[];
}

export interface DepartureClassSelector {
  subjectId: string | null;
  sectionId: string | null;
  successorTeacherId: string | null;
}

export interface TeacherClassRow {
  classAssignmentId: string;
  subjectId: string;
  sectionId: string;
}

export interface MatchedClass {
  classAssignmentId: string;
  subjectId: string;
  sectionId: string;
  successorTeacherId: string | null;
}

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function toPositiveInt(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** `YYYY-MM-DD` is a calendar date in UTC. Full ISO timestamps are accepted too. */
export function parseDepartureDate(raw: unknown): Date | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  if (DAY_PATTERN.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    // Reject rolled-over calendar dates such as 2026-02-31.
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return null;
    }
    return parsed;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Known departure reasons. ATLAS distinguishes retirement from resignation, so
 * both are recorded as sent. Anything else is recorded honestly as OTHER — an
 * unknown value never becomes RESIGNED, LEFT or RETIRED.
 */
export function normalizeDepartureReason(raw: unknown): DepartureReason {
  const value = String(raw ?? "").trim().toUpperCase();
  if (
    value === "RESIGNED" ||
    value === "LEFT" ||
    value === "RETIRED" ||
    value === "RETIRED_OR_RESIGNED"
  ) {
    return value;
  }
  return "OTHER";
}

export function normalizeDepartureState(raw: unknown): DepartureState {
  return String(raw ?? "").trim().toUpperCase() === "ACTIVE" ? "ACTIVE" : "SCHEDULED";
}

/**
 * Apply rule: ACTIVE always applies; SCHEDULED applies only once its date has
 * arrived (a missed scheduled event is caught by the next run).
 */
export function shouldApplyDeparture(
  state: DepartureState | undefined,
  effectiveDate: Date,
  today: Date,
): boolean {
  if (state === "ACTIVE") return true;
  const day = Date.UTC(effectiveDate.getUTCFullYear(), effectiveDate.getUTCMonth(), effectiveDate.getUTCDate());
  const now = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return day <= now;
}

export type NormalizeDepartureResult =
  | { ok: true; value: NormalizedDeparture }
  | { ok: false; reason: string };

/** One entry -> one decision. A malformed entry is skipped, never applied. */
export function normalizeDeparture(raw: unknown): NormalizeDepartureResult {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "entry is not an object" };
  const row = raw as Record<string, unknown>;

  const atlasFacultyId = toPositiveInt(row.facultyId);
  const facultyExternalId =
    row.facultyExternalId == null ? null : String(row.facultyExternalId).trim() || null;
  if (!atlasFacultyId && !facultyExternalId) {
    return { ok: false, reason: "missing facultyId and facultyExternalId" };
  }

  const effectiveDate = parseDepartureDate(row.on);
  if (!effectiveDate) {
    return { ok: false, reason: `invalid effective date "on" for faculty ${atlasFacultyId ?? facultyExternalId}` };
  }

  const classes: DepartureClass[] = Array.isArray(row.classes)
    ? row.classes.map((entry) => {
        const cls = (entry ?? {}) as Record<string, unknown>;
        return {
          subjectId: toPositiveInt(cls.subjectId),
          sectionId: toPositiveInt(cls.sectionId),
          toFacultyId: toPositiveInt(cls.toFacultyId),
          toFacultyExternalId:
            cls.toFacultyExternalId == null ? null : String(cls.toFacultyExternalId).trim() || null,
        };
      })
    : [];

  return {
    ok: true,
    value: {
      atlasFacultyId,
      facultyExternalId,
      reason: normalizeDepartureReason(row.reason),
      effectiveDate,
      state: normalizeDepartureState(row.state),
      classes,
    },
  };
}

/** Tolerant list parse: an older feed without the field is simply "no departures". */
export function normalizeDepartures(raw: unknown): { normalized: NormalizedDeparture[]; skipped: string[] } {
  if (!Array.isArray(raw)) return { normalized: [], skipped: [] };
  const normalized: NormalizedDeparture[] = [];
  const skipped: string[] = [];
  raw.forEach((entry, index) => {
    const result = normalizeDeparture(entry);
    if (result.ok) normalized.push(result.value);
    // Include the raw entry: the first real payload that does not match this
    // contract must be diagnosable from the log alone.
    else skipped.push(`departures[${index}]: ${result.reason} — raw=${jsonPreview(entry)}`);
  });
  return { normalized, skipped };
}

function jsonPreview(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    if (!text) return String(value);
    return text.length > 400 ? `${text.slice(0, 400)}…` : text;
  } catch {
    return "<unserializable>";
  }
}

/**
 * Match ATLAS class selectors to the teacher's SMART assignments.
 *
 * - selector with subject + section matches that pair;
 * - section only matches every class in that section;
 * - subject only matches every class of that subject;
 * - no selectors at all means the whole teaching load.
 *
 * The first matching selector wins, so an explicit unassigned row is not
 * overwritten by a broader one.
 */
export function matchDepartureClasses(
  selectors: DepartureClassSelector[],
  teachingClasses: TeacherClassRow[],
): MatchedClass[] {
  const matched = new Map<string, MatchedClass>();

  if (selectors.length === 0) {
    for (const row of teachingClasses) {
      matched.set(row.classAssignmentId, { ...row, successorTeacherId: null });
    }
    return [...matched.values()];
  }

  for (const selector of selectors) {
    for (const row of teachingClasses) {
      if (selector.subjectId && selector.subjectId !== row.subjectId) continue;
      if (selector.sectionId && selector.sectionId !== row.sectionId) continue;
      if (matched.has(row.classAssignmentId)) continue;
      matched.set(row.classAssignmentId, { ...row, successorTeacherId: selector.successorTeacherId });
    }
  }

  return [...matched.values()];
}
