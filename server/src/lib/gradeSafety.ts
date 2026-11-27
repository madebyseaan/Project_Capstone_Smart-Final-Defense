/**
 * gradeSafety.ts — guard rails for destructive grade maintenance.
 *
 * Clear Grades is a demo tool, but it deletes every grade row for the school
 * year, including rows attached to archived assignments. Those rows are exactly
 * the ones EnrollPro still reads after a teacher handoff (2026-11-26 incident).
 *
 * The route asks this module who is at risk, refuses without an explicit
 * confirmation, and names every class in the refusal.
 */

export interface ArchivedGradeRiskRow {
  id: string;
  archivedReason: string | null;
  section: { id: string; name: string; gradeLevel: string };
  subject: { code: string; name: string };
  teacher: { user: { firstName: string | null; lastName: string | null } } | null;
  _count: { grades: number };
}

export interface ArchivedGradesAtRisk {
  assignmentId: string;
  sectionId: string;
  sectionName: string;
  gradeLevel: string;
  subjectCode: string;
  subjectName: string;
  teacherName: string;
  gradeCount: number;
  archivedReason: string | null;
}

/**
 * Filter for "archived assignment that still holds grades". Deliberately
 * ignores `archivedReason`: a reassigned class keeps its grades on the old
 * record too, and EnrollPro reads them from there.
 */
export function archivedGradeRiskWhere(schoolYear: string) {
  return {
    schoolYear,
    isActive: false,
    grades: { some: {} },
  };
}

/**
 * The delete filter Clear Grades must use. Archived assignments are preserved
 * unless the operator explicitly opts into erasing them.
 */
export function clearGradesWhere(schoolYear: string, eraseArchived: boolean) {
  return {
    classAssignment: {
      schoolYear,
      ...(eraseArchived ? {} : { isActive: true }),
    },
  };
}

export function summarizeArchivedGradesAtRisk(
  rows: ArchivedGradeRiskRow[],
): ArchivedGradesAtRisk[] {
  return rows
    .map((row) => ({
      assignmentId: row.id,
      sectionId: row.section.id,
      sectionName: row.section.name,
      gradeLevel: row.section.gradeLevel,
      subjectCode: row.subject.code,
      subjectName: row.subject.name,
      teacherName: row.teacher?.user
        ? `${row.teacher.user.firstName ?? ""} ${row.teacher.user.lastName ?? ""}`.trim()
        : "",
      gradeCount: row._count.grades,
      archivedReason: row.archivedReason,
    }))
    .sort(
      (a, b) =>
        a.sectionName.localeCompare(b.sectionName) ||
        a.subjectName.localeCompare(b.subjectName) ||
        a.teacherName.localeCompare(b.teacherName) ||
        a.assignmentId.localeCompare(b.assignmentId),
    );
}

export function archivedGradeRiskMessage(items: ArchivedGradesAtRisk[]): string {
  if (items.length === 0) return "";
  const gradeCount = items.reduce((sum, item) => sum + item.gradeCount, 0);
  const names = items
    .slice(0, 5)
    .map((item) => `${item.subjectName} (${item.sectionName})`)
    .join(", ");
  const more = items.length > 5 ? ` and ${items.length - 5} more` : "";
  return (
    `Clear Grades would erase ${gradeCount} grade(s) from ${items.length} archived ` +
    `class(es) that no active teacher has replaced: ${names}${more}. ` +
    `Restore or reassign them first, or confirm to erase anyway.`
  );
}
