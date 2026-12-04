/**
 * subjectClassificationRules.ts — pure classification rules shared by the
 * ATLAS ingest (C5) and the pre-dual-read audit (A6).
 */

import { normalizeProgramCode } from "./programCode";
import { SF10_GROUP_MAP, baseSubjectCode } from "./subjectDisplay";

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

// ---------------------------------------------------------------------------
// EnrollPro `sync-grades` subject flags (2026-11-28 handoff)
//
// `isCore`         — DepEd JHS core learning area (FIL, ENG, MATH, SCI, AP,
//                    ESP, TLE, MAPEH), independent of the section program.
// `isProgramCore`  — retention-critical for the section's SCP program.
//
// ATLAS `isCoreCurriculum` is authoritative when present. Older rows have
// `isCoreCurriculum = null`; only then does the code-table fallback apply.
// The fallback is the documented live catalog, not a name heuristic:
// SPA_SPEC / SPS_SPEC / STE_* / DEVL_READING / HG are NOT core.
// ---------------------------------------------------------------------------

/** DepEd JHS core learning areas, keyed by their resolved SF10 group. */
const CORE_LEARNING_AREAS = new Set(["FIL", "ENG", "MATH", "SCI", "AP", "ESP", "TLE", "MAPEH"]);

const STE_CORE_RETENTION_AREAS = new Set(["SCI", "MATH", "ENG"]);
const OTHER_SCP_CORE_RETENTION_AREAS = new Set(["SCI", "MATH"]);
const PROGRAM_PREFIXES_WITH_LEGACY_FALLBACK = new Set(["SPA", "SPS", "STE"]);

export interface SubjectFlagInput {
  code: string;
  isCoreCurriculum?: boolean | null;
  programCodes?: readonly string[] | null;
}

/**
 * Resolve a subject code to its SF10/DEPED learning-area group.
 * SCI_BIO/SCI_CHEM/SCI_ES/SCI_PHYS → SCI; MUSIC/ARTS/PE/HEALTH → MAPEH;
 * TLE branches → TLE. SPA_SPEC, SPS_SPEC, STE_*, DEVL_READING and HG resolve
 * to themselves (or null) and are therefore not core.
 */
export function resolveCoreLearningArea(code: string): string | null {
  const base = baseSubjectCode(code);
  if (!base) return null;
  const group = SF10_GROUP_MAP[base] ?? base;
  if (CORE_LEARNING_AREAS.has(group)) return group;
  // Branches that are not in the SF10 table still belong to a core area.
  if (base.startsWith("SCI_")) return "SCI";
  if (base.startsWith("TLE_")) return "TLE";
  return null;
}

/**
 * ATLAS `isCoreCurriculum` wins when it has a value. A null value is legacy
 * data; the code table then matches the live ATLAS catalog exactly.
 */
export function isCoreSubject(subject: SubjectFlagInput): boolean {
  if (subject.isCoreCurriculum !== null && subject.isCoreCurriculum !== undefined) {
    return subject.isCoreCurriculum;
  }
  return resolveCoreLearningArea(subject.code) !== null;
}

function hasDeclaredProgramScope(
  programCodes: readonly string[] | null | undefined,
  program: string,
): boolean {
  return (programCodes ?? []).some((code) => normalizeProgramCode(code) === program);
}

/**
 * Legacy fallback for SPA/SPS/STE subject codes before ATLAS `programCodes`
 * reaches a row. The prefixes are the ones SMART already uses for these
 * programs; other programs are never inferred from a prefix.
 */
function hasLegacyProgramPrefix(code: string, program: string): boolean {
  if (!PROGRAM_PREFIXES_WITH_LEGACY_FALLBACK.has(program)) return false;
  const base = baseSubjectCode(code);
  return base === program || base.startsWith(`${program}_`);
}

/**
 * Program-core rules, aligned with the 2026-11-28 EnrollPro handoff:
 *   STE  → STE-scoped subjects + Science, Mathematics, English
 *   SPA  → SPA-scoped subjects
 *   SPS  → SPS-scoped subjects
 *   other non-REGULAR SCP → program-scoped subjects + Science, Mathematics
 *   REGULAR → never
 *
 * `programCodes: []` means "all programs" (ATLAS), not "no information"; it
 * therefore never marks a subject as program-core on its own.
 */
export function isProgramCoreSubject(
  subject: SubjectFlagInput,
  sectionProgram: string | null | undefined,
): boolean {
  const program = normalizeProgramCode(sectionProgram);
  if (program === "REGULAR") return false;

  // A non-empty ATLAS list is an explicit allow-list. It wins over the legacy
  // prefix fallback: SPA_SPEC declared ["SPS"] is not core in an SPA section.
  const declaredScopes = subject.programCodes ?? [];
  if (declaredScopes.length > 0) {
    return hasDeclaredProgramScope(declaredScopes, program);
  }

  // No declared scope: legacy rows use the documented SPA/SPS/STE prefixes.
  if (hasLegacyProgramPrefix(subject.code, program)) return true;

  const area = resolveCoreLearningArea(subject.code);
  if (program === "STE") {
    return area !== null && STE_CORE_RETENTION_AREAS.has(area);
  }
  if (program === "SPA" || program === "SPS") {
    return false;
  }
  return area !== null && OTHER_SCP_CORE_RETENTION_AREAS.has(area);
}
