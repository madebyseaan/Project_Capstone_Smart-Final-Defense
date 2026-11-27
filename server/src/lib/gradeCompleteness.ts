/**
 * gradeCompleteness.ts — read-only "does every enrolled learner have a grade?"
 * check for a school year.
 *
 * The 2026-11-26 incident produced a subject with zero grade rows. The older
 * placement check (dataIntegrity.ts) only fires while archived assignments still
 * hold grades, so it went silent after Clear Grades. This check asks the
 * opposite question: for every section + subject + completed term, does every
 * enrolled learner have a grade on ANY assignment of that subject (active or
 * archived)?
 *
 * Completed terms are taken from TermGradeLock rows — the same signal the
 * scheduler writes when a term ends. With no locks the check returns no gaps,
 * so it never invents alarms for terms that have not started.
 *
 * Read-only. The pure evaluator is exported for unit tests.
 */

import type { Term } from "@prisma/client";
import { prisma } from "./prisma";
import { canonicalSubjectKey } from "./promotion";

export type CompletenessGapCode =
  | "ENROLLED_SUBJECT_WITHOUT_GRADES"
  | "DUPLICATE_ACTIVE_ASSIGNMENT";

export interface CompletenessGap {
  code: CompletenessGapCode;
  severity: "WARNING" | "CRITICAL";
  message: string;
  sectionId: string;
  sectionName: string;
  gradeLevel: string;
  subjectCode: string;
  subjectName: string;
  term: Term | null;
  enrolledStudents: number;
  missingStudents: number;
}

export interface CompletenessReport {
  generatedAt: string;
  schoolYear: string;
  ok: boolean;
  completedTerms: Term[];
  gaps: CompletenessGap[];
  metrics: {
    sectionsChecked: number;
    subjectsChecked: number;
    termsChecked: number;
    gaps: number;
  };
}

export interface CompletenessSection {
  id: string;
  name: string;
  gradeLevel: string;
  enrolledStudentIds: string[];
}

export interface CompletenessAssignment {
  id: string;
  isActive: boolean;
  sectionId: string;
  subjectCode: string;
  subjectName: string;
}

export interface CompletenessGrade {
  studentId: string;
  classAssignmentId: string;
  term: Term;
}

export interface CompletenessInput {
  schoolYear: string;
  completedTerms: Term[];
  sections: CompletenessSection[];
  assignments: CompletenessAssignment[];
  grades: CompletenessGrade[];
}

const TERM_ORDER: Term[] = ["T1", "T2", "T3"];

function sortTerms(terms: Term[]): Term[] {
  return [...new Set(terms)].sort((a, b) => TERM_ORDER.indexOf(a) - TERM_ORDER.indexOf(b));
}

export function evaluateCompleteness(input: CompletenessInput): CompletenessReport {
  const completedTerms = sortTerms(input.completedTerms);
  const gaps: CompletenessGap[] = [];

  if (completedTerms.length === 0) {
    return {
      generatedAt: new Date().toISOString(),
      schoolYear: input.schoolYear,
      ok: true,
      completedTerms: [],
      gaps: [],
      metrics: {
        sectionsChecked: input.sections.length,
        subjectsChecked: 0,
        termsChecked: 0,
        gaps: 0,
      },
    };
  }

  const sectionById = new Map(input.sections.map((section) => [section.id, section]));

  const groups = new Map<string, CompletenessAssignment[]>();
  for (const assignment of input.assignments) {
    const key = `${assignment.sectionId}::${canonicalSubjectKey(
      assignment.subjectCode,
      assignment.subjectName,
    )}`;
    const group = groups.get(key) ?? [];
    group.push(assignment);
    groups.set(key, group);
  }

  const gradesByAssignment = new Map<string, CompletenessGrade[]>();
  for (const grade of input.grades) {
    const list = gradesByAssignment.get(grade.classAssignmentId) ?? [];
    list.push(grade);
    gradesByAssignment.set(grade.classAssignmentId, list);
  }

  let subjectsChecked = 0;

  for (const group of groups.values()) {
    const ordered = [...group].sort((a, b) => a.id.localeCompare(b.id));
    const primary = ordered[0];
    const active = ordered.filter((assignment) => assignment.isActive);
    const section = sectionById.get(primary.sectionId);
    if (!section) continue;

    const memberIds = new Set(ordered.map((assignment) => assignment.id));
    const hasAnyGrade = ordered.some((assignment) =>
      (gradesByAssignment.get(assignment.id) ?? []).length > 0,
    );

    // An archived row that never held a grade is a retired subject, not a gap.
    const offered = active.length > 0 || hasAnyGrade;
    if (!offered) continue;

    subjectsChecked += 1;

    if (active.length > 1) {
      gaps.push({
        code: "DUPLICATE_ACTIVE_ASSIGNMENT",
        severity: "CRITICAL",
        message:
          `${section.name}: ${primary.subjectName} has ${active.length} active class assignments. ` +
          `Only one teacher can own a class.`,
        sectionId: section.id,
        sectionName: section.name,
        gradeLevel: section.gradeLevel,
        subjectCode: primary.subjectCode,
        subjectName: primary.subjectName,
        term: null,
        enrolledStudents: section.enrolledStudentIds.length,
        missingStudents: 0,
      });
    }

    for (const term of completedTerms) {
      const gradedStudents = new Set<string>();
      for (const assignmentId of memberIds) {
        for (const grade of gradesByAssignment.get(assignmentId) ?? []) {
          if (grade.term === term) gradedStudents.add(grade.studentId);
        }
      }

      const missing = section.enrolledStudentIds.filter(
        (studentId) => !gradedStudents.has(studentId),
      ).length;

      if (missing === 0) continue;

      gaps.push({
        code: "ENROLLED_SUBJECT_WITHOUT_GRADES",
        severity: "CRITICAL",
        message:
          `${section.name}: ${primary.subjectName} has no ${term} grade for ` +
          `${missing} of ${section.enrolledStudentIds.length} enrolled learner(s).`,
        sectionId: section.id,
        sectionName: section.name,
        gradeLevel: section.gradeLevel,
        subjectCode: primary.subjectCode,
        subjectName: primary.subjectName,
        term,
        enrolledStudents: section.enrolledStudentIds.length,
        missingStudents: missing,
      });
    }
  }

  gaps.sort(
    (a, b) =>
      a.sectionName.localeCompare(b.sectionName) ||
      a.subjectName.localeCompare(b.subjectName) ||
      TERM_ORDER.indexOf(a.term ?? "T1") - TERM_ORDER.indexOf(b.term ?? "T1") ||
      a.code.localeCompare(b.code),
  );

  return {
    generatedAt: new Date().toISOString(),
    schoolYear: input.schoolYear,
    ok: gaps.length === 0,
    completedTerms,
    gaps,
    metrics: {
      sectionsChecked: input.sections.length,
      subjectsChecked,
      termsChecked: completedTerms.length,
      gaps: gaps.length,
    },
  };
}

/** Short, stable sentence for the audit log and scheduler output. */
export function completenessAuditMessage(report: CompletenessReport): string {
  const sections = new Set(report.gaps.map((gap) => gap.sectionId)).size;
  const missing = report.gaps.reduce((sum, gap) => sum + gap.missingStudents, 0);
  const duplicateActive = report.gaps.filter(
    (gap) => gap.code === "DUPLICATE_ACTIVE_ASSIGNMENT",
  ).length;
  const parts = [
    `${report.gaps.length} grade gap(s) across ${sections} section(s) in ${report.schoolYear}`,
    `${missing} missing learner-term record(s)`,
  ];
  if (duplicateActive > 0) parts.push(`${duplicateActive} duplicate active assignment(s)`);
  return `${parts.join("; ")}.`;
}

export async function buildGradeCompletenessReport(
  schoolYear: string,
  opts?: { terms?: Term[] },
): Promise<CompletenessReport> {
  const empty: CompletenessReport = {
    generatedAt: new Date().toISOString(),
    schoolYear,
    ok: true,
    completedTerms: [],
    gaps: [],
    metrics: { sectionsChecked: 0, subjectsChecked: 0, termsChecked: 0, gaps: 0 },
  };

  let completedTerms: Term[];

  if (opts?.terms && opts.terms.length > 0) {
    // Caller knows which term is being reviewed (e.g. the registrar is about to
    // finalize it). Evaluate that term even if it has not been locked yet.
    completedTerms = sortTerms(opts.terms);
  } else {
    const year = await prisma.schoolYear.findUnique({
      where: { label: schoolYear },
      select: { id: true },
    });
    if (!year) return empty;

    const locks = await prisma.termGradeLock.findMany({
      where: {
        schoolYearId: year.id,
        // A term is "completed" once the scheduler/admin ever locked it. Rows
        // created for a future term have neither flag and must not raise alarms.
        OR: [{ isLocked: true }, { lockedAt: { not: null } }],
      },
      select: { term: true },
    });
    completedTerms = sortTerms(locks.map((lock) => lock.term));
  }

  if (completedTerms.length === 0) return empty;

  const [enrollments, assignments, grades] = await Promise.all([
    prisma.enrollment.findMany({
      where: { schoolYear, status: "ENROLLED" },
      select: { sectionId: true, studentId: true },
    }),
    prisma.classAssignment.findMany({
      where: { schoolYear },
      select: {
        id: true,
        isActive: true,
        sectionId: true,
        section: { select: { id: true, name: true, gradeLevel: true } },
        subject: { select: { code: true, name: true } },
      },
    }),
    prisma.grade.findMany({
      where: {
        classAssignment: { schoolYear },
        // Only completed terms matter; keeps the health-page query small.
        term: { in: completedTerms },
      },
      select: { studentId: true, classAssignmentId: true, term: true },
    }),
  ]);

  const sectionMap = new Map<string, CompletenessSection>();
  for (const assignment of assignments) {
    sectionMap.set(assignment.section.id, {
      id: assignment.section.id,
      name: assignment.section.name,
      gradeLevel: assignment.section.gradeLevel,
      enrolledStudentIds: [],
    });
  }
  for (const enrollment of enrollments) {
    sectionMap.get(enrollment.sectionId)?.enrolledStudentIds.push(enrollment.studentId);
  }

  return evaluateCompleteness({
    schoolYear,
    completedTerms,
    sections: [...sectionMap.values()],
    assignments: assignments.map((assignment) => ({
      id: assignment.id,
      isActive: assignment.isActive,
      sectionId: assignment.sectionId,
      subjectCode: assignment.subject.code,
      subjectName: assignment.subject.name,
    })),
    grades,
  });
}
