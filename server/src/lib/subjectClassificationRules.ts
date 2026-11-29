/**
 * subjectClassificationRules.ts — pure classification rules shared by the
 * ATLAS ingest (C5) and the pre-dual-read audit (A6).
 */

import { normalizeProgramCode } from "./programCode";

export const PROGRAM_MISMATCH_REASON = "PROGRAM_MISMATCH";

/** Reasons that outrank PROGRAM_MISMATCH. */
export const HIGHER_PRIORITY_REVIEW_REASONS = new Set([
  "UNKNOWN_PROFILE",
  "MISSING_CLASSIFICATION",
  "RECLASSIFICATION_PENDING",
  "ADMIN_OVERRIDE",
  "SPECIAL_PROGRAM_CONFIRMATION",
]);

/**
 * `[]` = all programs (never a mismatch). Otherwise every active-year section
 * program must appear in the declared list. `["REGULAR"]` therefore only allows
 * REGULAR sections; any other list is an explicit allow-list.
 */
export function isProgramMismatch(
  programCodes: readonly string[],
  sectionPrograms: Iterable<string>,
): boolean {
  if (programCodes.length === 0) return false;

  const allowed = new Set(programCodes.map((code) => normalizeProgramCode(code)));
  for (const program of sectionPrograms) {
    if (!allowed.has(normalizeProgramCode(program))) return true;
  }
  return false;
}
