/**
 * Shared helpers for the demo seed's "one special learner per grade level"
 * modes. Demo picks cover Grade 7, Grade 8, and Grade 9 exactly once. Grade 10
 * is excluded on purpose: 1-2 failures there produce JHS_COMPLETER (no remedial
 * row, no BEC/Regular demotion scenario), so it cannot demonstrate the
 * retained / conditionally-promoted / program-probation outcomes.
 */
export const PER_GRADE_LEVELS = ["GRADE_7", "GRADE_8", "GRADE_9"] as const;

export function gradeLevelLabel(gradeLevel: string): string {
  return gradeLevel.replace("GRADE_", "Grade ");
}

/**
 * Group already-sorted eligible items by grade level and return the first
 * unused item per grade, in Grade 7 → Grade 9 order. `usedIds` is shared with
 * the caller so a learner picked for one special category can never be picked
 * again for another.
 */
export function pickOnePerGrade<T>(
  sortedItems: T[],
  gradeOf: (item: T) => string,
  idOf: (item: T) => string,
  usedIds: Set<string>,
): T[] {
  const byGrade = new Map<string, T[]>();
  for (const item of sortedItems) {
    const grade = gradeOf(item);
    if (!(PER_GRADE_LEVELS as readonly string[]).includes(grade)) continue;
    const bucket = byGrade.get(grade) ?? [];
    bucket.push(item);
    byGrade.set(grade, bucket);
  }

  const picked: T[] = [];
  for (const grade of PER_GRADE_LEVELS) {
    const candidate = (byGrade.get(grade) ?? []).find((item) => !usedIds.has(idOf(item)));
    if (candidate) picked.push(candidate);
  }
  return picked;
}
