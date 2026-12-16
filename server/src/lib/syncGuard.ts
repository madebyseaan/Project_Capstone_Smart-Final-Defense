/**
 * syncGuard.ts
 *
 * Fail-closed helpers for destructive sync reconciliation steps.
 * See docs/SYNC_OUTAGE_GUARDRAIL_FIX_PLAN.md §4–§6.
 *
 * Principle: a destructive step (archive / suspend / drop / delete) may only
 * run when the source data is confidently complete. When in doubt, skip.
 *
 * The 2026-09-10 incident: ATLAS reported a POPULATED load (265 assignments)
 * while EnrollPro was down, so no row could be resolved to a SMART section.
 * The desired set was empty and 257 ClassAssignments were wrongly archived.
 */

export const MIN_RESOLUTION_COVERAGE = 0.9;
export const MAX_ARCHIVE_RATIO = 0.5;
export const MAX_DEACTIVATION_RATIO = 0.5;
/** At most a third of a year's sections may be treated as orphaned in one cycle. */
export const MAX_ORPHAN_RATIO = 1 / 3;

/** True when a data source returned a usable (non-empty) payload. */
export function isConfidentData(count: number): boolean {
  return count > 0;
}

export interface SectionOrphanConfidence {
  /** Safe to drop enrollments / delete the candidate sections. */
  confident: boolean;
  /** Why the destructive phase was refused (for logs/audit). */
  reason: string | null;
}

/**
 * Decide whether the orphaned-section cleanup may run.
 *
 * A partial EnrollPro sections feed looks identical to "these sections were
 * closed": every section missing from the payload is a candidate. Dropping
 * enrollments and deleting sections on a degraded pull is unrecoverable, so the
 * destructive phase only runs while the candidate set stays under a third of
 * the year. When in doubt the cleanup is skipped — SMART keeps its last-known
 * (stale) structure, which is the correct failure mode for bulk data.
 */
export function assessSectionOrphanConfidence(args: {
  epSectionCount: number;
  smartSectionCount: number;
  orphanCandidateCount: number;
  maxRatio?: number;
}): SectionOrphanConfidence {
  const { epSectionCount, smartSectionCount, orphanCandidateCount } = args;
  const maxRatio = args.maxRatio ?? MAX_ORPHAN_RATIO;

  if (smartSectionCount <= 0 || orphanCandidateCount <= 0) {
    return { confident: true, reason: null };
  }

  if (epSectionCount <= 0) {
    return { confident: false, reason: 'EnrollPro returned 0 sections for this school year' };
  }

  if (exceedsRatio(orphanCandidateCount, smartSectionCount, maxRatio)) {
    const pct = Math.round((orphanCandidateCount / smartSectionCount) * 100);
    return {
      confident: false,
      reason:
        `${orphanCandidateCount} of ${smartSectionCount} SMART sections (${pct}%) look orphaned — ` +
        `above the ${Math.round(maxRatio * 100)}% limit`,
    };
  }

  return { confident: true, reason: null };
}

/**
 * True when `destroyCount / totalActive` exceeds `maxRatio`.
 * A non-positive `totalActive` never trips (nothing to destroy relative to).
 */
export function exceedsRatio(destroyCount: number, totalActive: number, maxRatio: number): boolean {
  if (totalActive <= 0) return false;
  return destroyCount / totalActive > maxRatio;
}

export type EffectiveLoadState = 'EMPTY' | 'POPULATED' | 'UNAVAILABLE' | 'REJECTED';

export interface ResolutionConfidence {
  /** Safe to run the destructive archive/reconcile phase. */
  confident: boolean;
  /** Fraction of effective-load rows that resolved to a SMART section. */
  coverage: number;
  /** EP sections were unavailable, or POPULATED load resolved to zero rows. */
  sectionResolutionFailed: boolean;
}

/**
 * Decide whether the ATLAS stale-check may run its destructive phase.
 *
 * Only POPULATED is gated here; EMPTY has its own two-cycle confirmation guard.
 */
export function computeResolutionConfidence(args: {
  state: EffectiveLoadState | string;
  resolvedCount: number;
  totalAssignments: number;
  epSectionsAvailable: boolean;
  minCoverage?: number;
}): ResolutionConfidence {
  const { state, resolvedCount, totalAssignments, epSectionsAvailable } = args;
  const minCoverage = args.minCoverage ?? MIN_RESOLUTION_COVERAGE;

  if (state !== 'POPULATED') {
    return { confident: true, coverage: 1, sectionResolutionFailed: false };
  }

  const sectionResolutionFailed =
    !epSectionsAvailable || (totalAssignments > 0 && resolvedCount === 0);
  const coverage = totalAssignments > 0 ? resolvedCount / totalAssignments : 1;
  const confident = !sectionResolutionFailed && coverage >= minCoverage;

  return { confident, coverage, sectionResolutionFailed };
}
