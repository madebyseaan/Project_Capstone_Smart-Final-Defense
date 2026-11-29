/**
 * subjectClassificationAudit.ts — A6 read-only pre-dual-read audit.
 *
 * Reports classification coverage and program mismatches for one school year.
 * No writes, no mode changes, no grade recompute.
 */

import type { PrismaClient, SubjectType } from "@prisma/client";
import { isProgramMismatch } from "./subjectClassificationRules";

export interface MissingProfileRow {
  id: string;
  code: string;
  name: string;
  type: SubjectType;
  classificationSource: string;
}

export interface ProgramMismatchRow {
  id: string;
  code: string;
  name: string;
  programCodes: string[];
  sectionPrograms: string[];
  sections: string[];
}

export interface SpecialCodeRow {
  id: string;
  code: string;
  name: string;
  effectiveProfileKey: string | null;
  needsReview: boolean;
  needsReviewReason: string | null;
  activeThisYear: boolean;
}

export interface SubjectClassificationAuditReport {
  schoolYear: string;
  generatedAt: string;
  subjects: number;
  activeYearSubjectCount: number;
  activeYearSubjectCodes: string[];
  counts: {
    byType: Record<string, number>;
    byProfile: Record<string, number>;
    bySource: Record<string, number>;
    byReviewReason: Record<string, number>;
    retired: number;
  };
  activeSubjectsWithoutProfile: MissingProfileRow[];
  programMismatches: ProgramMismatchRow[];
  specialCodesWithoutProfile: SpecialCodeRow[];
}

const SPECIAL_PREFIXES = ["SPFL_", "SPJ_", "SPR_"];

function increment(map: Record<string, number>, key: string | null): void {
  const label = key ?? "null";
  map[label] = (map[label] ?? 0) + 1;
}

function isSpecialCode(code: string): boolean {
  const normalized = code.toUpperCase();
  return SPECIAL_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export async function auditSubjectClassification(
  db: PrismaClient,
  options: { schoolYear: string },
): Promise<SubjectClassificationAuditReport> {
  const subjects = await db.subject.findMany({
    select: {
      id: true,
      code: true,
      name: true,
      type: true,
      gradingProfileKey: true,
      classificationSource: true,
      needsReview: true,
      needsReviewReason: true,
      programCodes: true,
      retiredAt: true,
    },
  });

  const assignments = await db.classAssignment.findMany({
    where: { schoolYear: options.schoolYear },
    select: {
      subjectId: true,
      section: { select: { name: true, program: true } },
    },
  });

  const programsBySubject = new Map<string, Set<string>>();
  const sectionsBySubject = new Map<string, Set<string>>();
  for (const assignment of assignments) {
    const programs = programsBySubject.get(assignment.subjectId) ?? new Set<string>();
    programs.add(assignment.section.program);
    programsBySubject.set(assignment.subjectId, programs);

    const sections = sectionsBySubject.get(assignment.subjectId) ?? new Set<string>();
    sections.add(assignment.section.name);
    sectionsBySubject.set(assignment.subjectId, sections);
  }

  const activeSubjectIds = new Set(assignments.map((assignment) => assignment.subjectId));
  const activeSubjects = subjects.filter(
    (subject) => activeSubjectIds.has(subject.id) && subject.retiredAt == null,
  );

  const counts: SubjectClassificationAuditReport["counts"] = {
    byType: {},
    byProfile: {},
    bySource: {},
    byReviewReason: {},
    retired: 0,
  };

  for (const subject of subjects) {
    increment(counts.byType, subject.type);
    increment(counts.byProfile, subject.gradingProfileKey);
    increment(counts.bySource, subject.classificationSource);
    increment(counts.byReviewReason, subject.needsReviewReason);
    if (subject.retiredAt != null) counts.retired += 1;
  }

  const activeSubjectsWithoutProfile: MissingProfileRow[] = activeSubjects
    .filter((subject) => subject.gradingProfileKey == null)
    .map((subject) => ({
      id: subject.id,
      code: subject.code,
      name: subject.name,
      type: subject.type,
      classificationSource: subject.classificationSource,
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  const programMismatches: ProgramMismatchRow[] = [];
  for (const subject of activeSubjects) {
    const programs = programsBySubject.get(subject.id);
    if (!programs || !isProgramMismatch(subject.programCodes, programs)) continue;
    programMismatches.push({
      id: subject.id,
      code: subject.code,
      name: subject.name,
      programCodes: subject.programCodes,
      sectionPrograms: Array.from(programs).sort(),
      sections: Array.from(sectionsBySubject.get(subject.id) ?? []).sort(),
    });
  }
  programMismatches.sort((a, b) => a.code.localeCompare(b.code));

  const specialCodesWithoutProfile: SpecialCodeRow[] = subjects
    .filter((subject) => isSpecialCode(subject.code) && subject.gradingProfileKey == null)
    .map((subject) => ({
      id: subject.id,
      code: subject.code,
      name: subject.name,
      effectiveProfileKey: subject.gradingProfileKey,
      needsReview: subject.needsReview,
      needsReviewReason: subject.needsReviewReason,
      activeThisYear: activeSubjectIds.has(subject.id),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));

  return {
    schoolYear: options.schoolYear,
    generatedAt: new Date().toISOString(),
    subjects: subjects.length,
    activeYearSubjectCount: activeSubjectIds.size,
    activeYearSubjectCodes: subjects
      .filter((subject) => activeSubjectIds.has(subject.id))
      .map((subject) => subject.code)
      .sort((a, b) => a.localeCompare(b)),
    counts,
    activeSubjectsWithoutProfile,
    programMismatches,
    specialCodesWithoutProfile,
  };
}
