/**
 * enrollproPublish.ts — deterministic subject-row assembly for the EnrollPro
 * `sync-grades` contract.
 *
 * A subject may exist on more than one ClassAssignment for the same section and
 * school year (an archived record from a teacher handoff plus the successor's
 * active record). EnrollPro must receive ONE row per subject, and that row must
 * not depend on database read order:
 *
 *  - the active assignment supplies the subject identity and the teacher name;
 *  - per term, the active assignment's grade wins;
 *  - an archived assignment only fills a term the active record does not have;
 *  - among several archived candidates, the most recently finalized grade wins;
 *  - a subject whose assignments are ALL archived and that has no grade row at
 *    all for the learner is a stale offering and is not published. This is the
 *    same rule SF9/SF10 use (`docs/GRADE_PIPELINE_RULES.md` §3), so EnrollPro
 *    is never sent NG rows for subjects SMART itself hides.
 *
 * `finalizeSubjectRows` still runs afterwards for rotation merging and NG
 * status. This module never mutates a Grade row and never reads the database.
 */

import type { Term } from "@prisma/client";
import { canonicalSubjectKey, type SubjectTermInput } from "./promotion";
import { isCoreSubject, isProgramCoreSubject } from "./subjectClassificationRules";

const TERM_KEYS = ["T1", "T2", "T3"] as const;

export interface PublishAssignment {
  id: string;
  isActive: boolean;
  createdAt: Date | string;
  teacherName: string;
  subject: {
    code: string;
    name: string;
    isNonPromotional: boolean;
    rotationTermGroupId: string | null;
    rotationTermRank: number | null;
    rotationOutputLabel: string | null;
    /** ATLAS classification; null on legacy rows (code fallback applies). */
    isCoreCurriculum?: boolean | null;
    /** ATLAS program scopes; [] = all programs. */
    programCodes?: readonly string[] | null;
  };
}

export interface PublishGrade {
  id: string;
  studentId: string;
  classAssignmentId: string;
  term: Term;
  quarterlyGrade: number | null;
  finalizedAt: Date | string | null;
  createdAt: Date | string;
}

export type PublishSubjectRow = SubjectTermInput;

function timeOf(value: Date | string | null | undefined): number {
  if (value == null) return 0;
  const time = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

/** Active first, then newest record, then id — a total order with no ties. */
function byAssignmentPrecedence(a: PublishAssignment, b: PublishAssignment): number {
  if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
  return timeOf(b.createdAt) - timeOf(a.createdAt) || b.id.localeCompare(a.id);
}

/** Newest finalized grade first; undated rows last; id breaks the remaining tie. */
function byGradeRecency(a: PublishGrade, b: PublishGrade): number {
  return (
    timeOf(b.finalizedAt) - timeOf(a.finalizedAt) ||
    timeOf(b.createdAt) - timeOf(a.createdAt) ||
    b.id.localeCompare(a.id)
  );
}

/**
 * Build one subject row per canonical subject for a single learner.
 * Input order is irrelevant: the result is a pure function of the rows.
 *
 * `gradedAssignmentIds` carries every assignment with at least one grade row
 * for this learner (any status). The integration route passes it from a
 * status-agnostic query so a real subject with unfinalized grades still
 * publishes as NG; callers that omit it fall back to the supplied `grades`.
 */
export function buildStudentSubjectRows(params: {
  assignments: PublishAssignment[];
  grades: PublishGrade[];
  studentId: string;
  gradedAssignmentIds?: ReadonlySet<string>;
  /** Section program used for `isProgramCore` (defaults to REGULAR). */
  sectionProgram?: string | null;
}): PublishSubjectRow[] {
  const { assignments, grades, studentId } = params;

  const gradedAssignmentIds =
    params.gradedAssignmentIds ??
    new Set(
      grades
        .filter((grade) => grade.studentId === studentId)
        .map((grade) => grade.classAssignmentId),
    );

  const groups = new Map<string, PublishAssignment[]>();
  for (const assignment of assignments) {
    const key = canonicalSubjectKey(assignment.subject.code, assignment.subject.name);
    const group = groups.get(key) ?? [];
    group.push(assignment);
    groups.set(key, group);
  }

  const rows: PublishSubjectRow[] = [];

  // Sort the keys so two subjects with the same display name cannot swap
  // positions depending on DB read order.
  for (const [, group] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const sorted = [...group].sort(byAssignmentPrecedence);
    const primary = sorted[0];
    const memberIds = new Set(group.map((assignment) => assignment.id));

    // Stale offering: the subject is no longer active and this learner never
    // had a single grade row for it. SF10 omits it, so the EnrollPro payload
    // must omit it too — otherwise EnrollPro blocks EOSY on a phantom subject.
    const hasActiveMember = group.some((assignment) => assignment.isActive);
    const hasGradedMember = group.some((assignment) => gradedAssignmentIds.has(assignment.id));
    if (!hasActiveMember && !hasGradedMember) continue;

    const studentGrades = grades.filter(
      (grade) => grade.studentId === studentId && memberIds.has(grade.classAssignmentId),
    );

    const row: PublishSubjectRow = {
      subjectCode: primary.subject.code,
      subjectName: primary.subject.name,
      teacher: primary.teacherName,
      T1: null,
      T2: null,
      T3: null,
      isNonPromotional: primary.subject.isNonPromotional,
      rotationTermGroupId: primary.subject.rotationTermGroupId,
      rotationTermRank: primary.subject.rotationTermRank,
      rotationOutputLabel: primary.subject.rotationOutputLabel,
      // Classification is a property of the subject, not of one assignment.
      // OR across the group so a handoff cannot change the flags.
      isCore: group.some((assignment) => isCoreSubject(assignment.subject)),
      isProgramCore: group.some((assignment) =>
        isProgramCoreSubject(assignment.subject, params.sectionProgram),
      ),
    };

    for (const term of TERM_KEYS) {
      const primaryGrade = studentGrades.find(
        (grade) =>
          grade.classAssignmentId === primary.id &&
          grade.term === term &&
          grade.quarterlyGrade !== null,
      );

      if (primaryGrade) {
        row[term] = primaryGrade.quarterlyGrade;
        continue;
      }

      const fallback = studentGrades
        .filter(
          (grade) =>
            grade.classAssignmentId !== primary.id &&
            grade.term === term &&
            grade.quarterlyGrade !== null,
        )
        .sort(byGradeRecency)[0];

      if (fallback) row[term] = fallback.quarterlyGrade;
    }

    rows.push(row);
  }

  return rows;
}

/** Assignments with more than one active record for one section + subject. */
export function findDuplicateActiveAssignments(
  assignments: PublishAssignment[],
): Array<{ key: string; ids: string[] }> {
  const groups = new Map<string, string[]>();
  for (const assignment of assignments) {
    if (!assignment.isActive) continue;
    const key = canonicalSubjectKey(assignment.subject.code, assignment.subject.name);
    const ids = groups.get(key) ?? [];
    ids.push(assignment.id);
    groups.set(key, ids);
  }
  return [...groups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([key, ids]) => ({ key, ids: [...ids].sort() }));
}
