/**
 * handoffDuplicates.ts — pure helpers for the "two active teachers on one
 * class" repair.
 *
 * A handoff must leave exactly one active assignment for a section + subject +
 * school year. When an older duplicate survives (manual + sync, failed
 * reassignment, restored row), the repair script keeps the record with the most
 * grades, then the newest one, and archives the rest. Grades are never moved.
 */

export interface DuplicateAssignmentRow {
  id: string;
  sectionId: string;
  sectionName: string;
  subjectId: string;
  subjectName: string;
  schoolYear: string;
  teacherId: string;
  isActive: boolean;
  createdAt: Date | string;
  gradeCount: number;
}

export interface DuplicateActiveGroup {
  key: string;
  sectionId: string;
  sectionName: string;
  subjectId: string;
  subjectName: string;
  schoolYear: string;
  keeperId: string;
  keeperTeacherId: string;
  archiveIds: string[];
  activeCount: number;
}

function timeOf(value: Date | string): number {
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/** Keeper: most grades, then newest record, then id (total order). */
export function chooseDuplicateKeeper(rows: DuplicateAssignmentRow[]): DuplicateAssignmentRow {
  return [...rows].sort(
    (a, b) =>
      b.gradeCount - a.gradeCount ||
      timeOf(b.createdAt) - timeOf(a.createdAt) ||
      b.id.localeCompare(a.id),
  )[0];
}

export function findDuplicateActiveGroups(
  rows: DuplicateAssignmentRow[],
): DuplicateActiveGroup[] {
  const groups = new Map<string, DuplicateAssignmentRow[]>();

  for (const row of rows) {
    if (!row.isActive) continue;
    const key = `${row.schoolYear}::${row.sectionId}::${row.subjectId}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  const result: DuplicateActiveGroup[] = [];

  for (const [key, group] of groups) {
    if (group.length <= 1) continue;
    const keeper = chooseDuplicateKeeper(group);
    const archiveIds = group
      .filter((row) => row.id !== keeper.id)
      .map((row) => row.id)
      .sort();

    result.push({
      key,
      sectionId: keeper.sectionId,
      sectionName: keeper.sectionName,
      subjectId: keeper.subjectId,
      subjectName: keeper.subjectName,
      schoolYear: keeper.schoolYear,
      keeperId: keeper.id,
      keeperTeacherId: keeper.teacherId,
      archiveIds,
      activeCount: group.length,
    });
  }

  return result.sort(
    (a, b) =>
      a.schoolYear.localeCompare(b.schoolYear) ||
      a.sectionName.localeCompare(b.sectionName) ||
      a.subjectName.localeCompare(b.subjectName),
  );
}
