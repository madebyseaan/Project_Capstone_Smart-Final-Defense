/**
 * aimsLedgerState.ts — single source of truth for "is this AIMS assessment
 * currently in the class-record ledger?"
 *
 * The ledger is authoritative. `AimsScore.importedAt` is provenance/audit only:
 * when a teacher removes an AIMS column, clears a cell, or deletes a grade row,
 * the assessment must become importable again instead of being skipped forever
 * as "already imported".
 *
 * Rules (see docs/AIMS/AIMS_SCORE_INTEGRITY_AUDIT.md §5):
 *   - WW/PT: an item counts only while it carries a real score
 *     (`isAims === true && assessmentId === id && score > 0`). A cleared cell
 *     (0, blank, A/E) is "not present" so the next import restores it.
 *   - QA: counts only when `qaSource === "AIMS" && qaAssessmentId === id` and a
 *     score is present. A teacher-owned term assessment blocks the AIMS one
 *     instead of being counted as pending.
 */

export type AimsLedgerCategory = "WW" | "PT" | "QA";

export interface AimsLedgerItem {
  isAims?: boolean | null;
  assessmentId?: string | null;
  score?: number | null;
  status?: string | null;
}

export interface AimsLedgerGrade {
  writtenWorkScores?: unknown;
  perfTaskScores?: unknown;
  quarterlyAssessScore?: number | null;
  qaSource?: string | null;
  qaAssessmentId?: string | null;
}

export interface AimsStagingRowLike {
  studentId: string;
  assessmentId: string;
  category: string;
  assessmentTitle: string;
  gradedAt?: Date | string | null;
}

export interface AimsPendingAssessment {
  assessmentId: string;
  category: AimsLedgerCategory;
  title: string;
  studentsMissing: number;
}

export interface AimsCapacity {
  ww: number;
  pt: number;
}

/** assessmentId → the points value recorded the last time it was imported. */
export type AimsExpectedPoints = ReadonlyMap<string, number | null | undefined>;

const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

function asItems(value: unknown): AimsLedgerItem[] {
  return Array.isArray(value) ? (value as AimsLedgerItem[]) : [];
}

function itemHoldsScore(item: AimsLedgerItem, expected?: AimsExpectedPoints): boolean {
  if (item.status === "A" || item.status === "E") return false;
  const score = Number(item.score ?? 0);
  if (score > 0) return true;
  // A genuine zero from AIMS is "present" only when the last import recorded 0
  // too — otherwise a cleared cell (0) must be re-importable.
  if (score !== 0) return false;
  if (!expected || typeof item.assessmentId !== "string") return false;
  return expected.get(item.assessmentId) === 0;
}

/** True while a ledger item still carries a score (cleared cells do not). */
export function ledgerItemHoldsScore(
  item: AimsLedgerItem | null | undefined,
  expected?: AimsExpectedPoints,
): boolean {
  return Boolean(item) && itemHoldsScore(item as AimsLedgerItem, expected);
}

/** Assessment IDs currently represented in one learner's ledger row. */
export function ledgerAimsAssessmentIds(
  grade: AimsLedgerGrade | null | undefined,
  expectedPoints?: AimsExpectedPoints,
): Set<string> {
  const ids = new Set<string>();
  if (!grade) return ids;

  for (const item of [...asItems(grade.writtenWorkScores), ...asItems(grade.perfTaskScores)]) {
    if (item?.isAims !== true) continue;
    if (typeof item.assessmentId !== "string" || !item.assessmentId) continue;
    if (itemHoldsScore(item, expectedPoints)) ids.add(item.assessmentId);
  }

  if (
    grade.qaSource === "AIMS" &&
    typeof grade.qaAssessmentId === "string" &&
    grade.qaAssessmentId
  ) {
    const qaScore = Number(grade.quarterlyAssessScore ?? 0);
    const qaPresent =
      qaScore > 0 || (qaScore === 0 && expectedPoints?.get(grade.qaAssessmentId) === 0);
    if (qaPresent) ids.add(grade.qaAssessmentId);
  }

  return ids;
}

export function isAssessmentInLedger(
  grade: AimsLedgerGrade | null | undefined,
  assessmentId: string | null | undefined,
  precomputed?: ReadonlySet<string>,
): boolean {
  if (!assessmentId) return false;
  const ids = precomputed ?? (grade ? ledgerAimsAssessmentIds(grade) : EMPTY_IDS);
  return ids.has(assessmentId);
}

/**
 * QA is blocked (not pending) when the teacher already owns the term
 * assessment slot: it must not be counted as "still to import" forever.
 */
function qaBlockedByTeacher(grade: AimsLedgerGrade | null | undefined): boolean {
  if (!grade) return false;
  if (Number(grade.quarterlyAssessScore ?? 0) <= 0) return false;
  return grade.qaSource !== "AIMS";
}

/**
 * Distinct assessments that at least one learner still needs imported.
 * Mirrors the import decision exactly, so badges and the import step agree.
 */
export function computePendingAssessments(
  rows: AimsStagingRowLike[],
  gradesByStudent: ReadonlyMap<string, AimsLedgerGrade | null | undefined>,
  expectedPoints?: AimsExpectedPoints,
): AimsPendingAssessment[] {
  const result = new Map<string, AimsPendingAssessment>();
  const presentByStudent = new Map<string, ReadonlySet<string>>();

  for (const row of rows) {
    let present = presentByStudent.get(row.studentId);
    if (!present) {
      present = ledgerAimsAssessmentIds(gradesByStudent.get(row.studentId), expectedPoints);
      presentByStudent.set(row.studentId, present);
    }
    if (present.has(row.assessmentId)) continue;

    if (row.category === "QA" && qaBlockedByTeacher(gradesByStudent.get(row.studentId))) continue;

    const existing = result.get(row.assessmentId);
    if (existing) {
      existing.studentsMissing += 1;
      continue;
    }
    result.set(row.assessmentId, {
      assessmentId: row.assessmentId,
      category: row.category === "QA" ? "QA" : row.category === "PT" ? "PT" : "WW",
      title: row.assessmentTitle,
      studentsMissing: 1,
    });
  }

  return Array.from(result.values());
}

/**
 * Assessments that will not fit the DepEd column caps, in the same order the
 * importer allocates them (earliest graded first). Returned IDs are reported
 * and never stamped, so they stay importable after the teacher frees a column.
 */
export function overCapacityAssessments(
  rows: AimsStagingRowLike[],
  capacity: AimsCapacity,
): string[] {
  const byCategory = new Map<"WW" | "PT", Map<string, string>>();

  for (const row of rows) {
    if (row.category !== "WW" && row.category !== "PT") continue;
    const map = byCategory.get(row.category) ?? new Map<string, string>();
    const at = row.gradedAt ? new Date(row.gradedAt).toISOString() : "";
    const previous = map.get(row.assessmentId);
    if (previous === undefined || at < previous) map.set(row.assessmentId, at);
    byCategory.set(row.category, map);
  }

  const over: string[] = [];
  for (const [category, map] of byCategory) {
    const cap = category === "WW" ? capacity.ww : capacity.pt;
    const ordered = Array.from(map.entries()).sort(
      (a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]),
    );
    for (const [assessmentId] of ordered.slice(cap)) over.push(assessmentId);
  }
  return over;
}
