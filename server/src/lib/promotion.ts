/**
 * promotion.ts — Single source of truth for EOSY subject finals + promotion status.
 *
 * Counting rule: one SUBJECT = one row (final = average of its T1–T3 term finals).
 * Never count individual term grades as subjects.
 *
 * DepEd rules (JHS):
 *   0 failing subjects  → PROMOTED (next grade); Grade 10 → JHS_COMPLETER
 *   1–2 failing         → CONDITIONALLY_PROMOTED (next grade); Grade 10 → JHS_COMPLETER (completer with conditions — no separate enum value exists; failing subjects remain visible in subject rows)
 *   ≥3 failing          → RETAINED (same grade)
 *   no grades at all    → RETAINED (same grade)
 *
 * Historical/form query rule (T5): queries here filter by schoolYear ONLY — never by
 * ClassAssignment.isActive / Enrollment.isArchived, so data survives rollover archiving.
 */

import { GradeLevel, PromotionStatus, Term, AuditAction, AuditSeverity } from "@prisma/client";
import { prisma } from "./prisma";
import { createAuditLog } from "./audit";
import { DEPED_AREA_NAMES, computeRemedialSubjectName } from "./subjectDisplay";
import { isBlockingDraftGrade } from "./rotationMetadata";
import { PASSING_GRADE } from "./gradingConstants";

// Re-exported so existing importers keep one import site.
export { PASSING_GRADE };

export interface SubjectTermInput {
  subjectCode: string;
  subjectName: string;
  teacher?: string;
  T1: number | null;
  T2: number | null;
  T3: number | null;
  isNonPromotional?: boolean;
  rotationTermGroupId?: string | null;
  rotationTermRank?: number | null;
  rotationOutputLabel?: string | null;
  learningAreaCode?: string | null;
  learningAreaLabel?: string | null;
  componentOf?: string | null;
  displayOrder?: number | null;
  displayName?: string | null;
  /** EnrollPro sync-grades classification flags (optional for other callers). */
  isCore?: boolean;
  isProgramCore?: boolean;
}

export interface SubjectFinalRow {
  subjectCode: string;
  subjectName: string;
  teacher: string;
  T1: number | null;
  T2: number | null;
  T3: number | null;
  finalRating: number | null;
  remarks: string | null;
  status: "GRADED" | "PARTIAL" | "NG";
  displayName?: string | null;
  /** EnrollPro sync-grades classification flags. */
  isCore?: boolean;
  isProgramCore?: boolean;
}

export interface PromotionDecision {
  promotionStatus: PromotionStatus | null;
  promotedToGradeLevel: GradeLevel | null;
  failingCount: number;
  generalAverage: number | null;
  generalRemarks: string | null;
}

export const NEXT_GRADE_LEVEL: Record<GradeLevel, GradeLevel | null> = {
  GRADE_7: "GRADE_8",
  GRADE_8: "GRADE_9",
  GRADE_9: "GRADE_10",
  GRADE_10: null,
};

const TERM_KEYS = ["T1", "T2", "T3"] as const;

export function canonicalSubjectKey(code: string, name: string): string {
  return `${code}::${name}`.toUpperCase();
}

export function mergeRotationSubjects(inputs: SubjectTermInput[]): SubjectTermInput[] {
  const standalone: SubjectTermInput[] = [];
  const groups = new Map<string, SubjectTermInput[]>();

  for (const row of inputs) {
    if (row.rotationTermGroupId) {
      const list = groups.get(row.rotationTermGroupId) ?? [];
      list.push(row);
      groups.set(row.rotationTermGroupId, list);
    } else {
      standalone.push(row);
    }
  }

  const merged: SubjectTermInput[] = [];
  for (const [groupId, subs] of groups) {
    const terms: Record<string, number | null> = { T1: null, T2: null, T3: null };
    for (const sub of subs) {
      if (sub.rotationTermRank && sub.rotationTermRank >= 1 && sub.rotationTermRank <= 3) {
        const termKey = `T${sub.rotationTermRank}` as "T1" | "T2" | "T3";
        const value = sub[termKey];
        if (value !== null && terms[termKey] === null) {
          terms[termKey] = value;
        }
      }
    }
    const representative = [...subs].sort((a, b) => (a.rotationTermRank ?? 0) - (b.rotationTermRank ?? 0))[0];
    merged.push({
      subjectCode: representative.rotationOutputLabel ?? representative.subjectCode,
      subjectName: representative.rotationOutputLabel
        ? representative.rotationOutputLabel.charAt(0) + representative.rotationOutputLabel.slice(1).toLowerCase()
        : representative.subjectName,
      teacher: representative.teacher,
      T1: terms.T1,
      T2: terms.T2,
      T3: terms.T3,
      rotationTermGroupId: groupId,
      learningAreaCode: representative.learningAreaCode ?? null,
      learningAreaLabel: representative.learningAreaLabel ?? null,
      componentOf: representative.componentOf ?? null,
      displayOrder: representative.displayOrder ?? null,
      displayName: representative.rotationOutputLabel
        ? DEPED_AREA_NAMES[representative.rotationOutputLabel.toUpperCase()] ?? null
        : representative.displayName ?? null,
      // A rotation group is one learning area: if any component is core or
      // program-core, the merged row is too.
      isCore: subs.some((sub) => sub.isCore === true),
      isProgramCore: subs.some((sub) => sub.isProgramCore === true),
    });
  }

  return [...standalone, ...merged];
}

export function finalizeSubjectRows(inputs: SubjectTermInput[]): SubjectFinalRow[] {
  const promotional = mergeRotationSubjects(inputs.filter((row) => !row.isNonPromotional));

  const rows: SubjectFinalRow[] = promotional.map((row) => {
    const terms = TERM_KEYS.map((key) => row[key]).filter((v): v is number => v !== null);
    const status: SubjectFinalRow["status"] =
      terms.length === 3 ? "GRADED" : terms.length > 0 ? "PARTIAL" : "NG";
    const finalRating = terms.length > 0 ? Math.round(terms.reduce((a, b) => a + b, 0) / terms.length) : null;
    return {
      subjectCode: row.subjectCode,
      subjectName: row.displayName ?? row.subjectName,
      teacher: row.teacher ?? "",
      T1: row.T1,
      T2: row.T2,
      T3: row.T3,
      finalRating,
      remarks: finalRating !== null ? (finalRating >= PASSING_GRADE ? "Passed" : "Failed") : null,
      status,
      displayName: row.displayName,
      isCore: row.isCore ?? false,
      isProgramCore: row.isProgramCore ?? false,
    };
  });

  return rows.sort((a, b) => a.subjectName.localeCompare(b.subjectName));
}

export function evaluatePromotion(gradeLevel: GradeLevel, rows: SubjectFinalRow[]): PromotionDecision {
  const graded = rows.filter((r) => r.finalRating !== null);
  const generalAverage =
    graded.length > 0
      ? Math.round(graded.reduce((sum, r) => sum + (r.finalRating as number), 0) / graded.length)
      : null;
  const failingCount = rows.filter((r) => r.finalRating !== null && r.finalRating < PASSING_GRADE).length;

  let promotionStatus: PromotionStatus;
  let promotedToGradeLevel: GradeLevel | null;

  if (graded.length === 0) {
    promotionStatus = "RETAINED";
    promotedToGradeLevel = gradeLevel;
  } else if (gradeLevel === "GRADE_10") {
    promotionStatus = failingCount >= 3 ? "RETAINED" : "JHS_COMPLETER";
    promotedToGradeLevel = failingCount >= 3 ? "GRADE_10" : null;
  } else if (failingCount === 0) {
    promotionStatus = "PROMOTED";
    promotedToGradeLevel = NEXT_GRADE_LEVEL[gradeLevel];
  } else if (failingCount <= 2) {
    promotionStatus = "CONDITIONALLY_PROMOTED";
    promotedToGradeLevel = NEXT_GRADE_LEVEL[gradeLevel];
  } else {
    promotionStatus = "RETAINED";
    promotedToGradeLevel = gradeLevel;
  }

  return {
    promotionStatus,
    promotedToGradeLevel,
    failingCount,
    generalAverage,
    generalRemarks: generalAverage !== null ? (generalAverage >= PASSING_GRADE ? "Passed" : "Failed") : null,
  };
}

const PROMOTION_STATUS_LABELS: Record<PromotionStatus, string> = {
  PROMOTED: "Promoted",
  CONDITIONALLY_PROMOTED: "Conditionally Promoted",
  RETAINED: "Retained",
  JHS_COMPLETER: "JHS Completer",
};

export function promotionStatusLabel(status: PromotionStatus | null): string | null {
  if (!status) return null;
  return PROMOTION_STATUS_LABELS[status];
}

export interface RemedialOutcomeInput {
  subjectCode: string;
  subjectName?: string | null;
  outcome?: string | null;
  recomputedGrade?: number | null;
}

/**
 * Derive a promotion status for a school year that has no stored
 * `Enrollment.promotionStatus` (legacy/imported years).
 *
 * Uses the same DO 13 matrix as EOSY (`evaluatePromotion`), then credits
 * passed remedial subjects: a conditionally-promoted learner whose failed
 * subjects were all remediated and passed is reported as fully PROMOTED.
 */
export function derivePromotionStatus(
  gradeLevel: GradeLevel,
  rows: SubjectFinalRow[],
  remedial: RemedialOutcomeInput[] = [],
): PromotionStatus | null {
  const decision = evaluatePromotion(gradeLevel, rows);
  if (decision.promotionStatus !== "CONDITIONALLY_PROMOTED") return decision.promotionStatus;

  const failing = rows.filter((r) => r.finalRating !== null && r.finalRating < PASSING_GRADE);
  if (failing.length === 0) return decision.promotionStatus;

  const passedCodes = new Set(
    remedial
      .filter((r) => r.outcome === "PASSED" || (r.recomputedGrade ?? 0) >= PASSING_GRADE)
      .map((r) => r.subjectCode.toUpperCase()),
  );

  return failing.every((r) => passedCodes.has(r.subjectCode.toUpperCase()))
    ? "PROMOTED"
    : decision.promotionStatus;
}

export interface DraftBlocker {
  studentId: string;
  studentName: string;
  subjectCode: string;
  subjectName: string;
  term: Term;
}

export interface EnrollmentPromotion {
  enrollmentId: string;
  studentId: string;
  lrn: string;
  studentName: string;
  subjects: SubjectFinalRow[];
  decision: PromotionDecision;
  stored: { promotionStatus: PromotionStatus | null; promotedToGradeLevel: GradeLevel | null };
}

export interface SectionPromotions {
  section: { id: string; name: string; gradeLevel: GradeLevel; schoolYear: string };
  enrollments: EnrollmentPromotion[];
  draftBlockers: DraftBlocker[];
}

export async function computeSectionPromotions(sectionId: string, schoolYear: string): Promise<SectionPromotions | null> {
  const section = await prisma.section.findFirst({
    where: { id: sectionId, schoolYear },
  });
  if (!section) return null;

  const enrollments = await prisma.enrollment.findMany({
    where: { sectionId: section.id, schoolYear, status: "ENROLLED" },
    include: { student: true },
    orderBy: { student: { lastName: "asc" } },
  });

  const classAssignments = await prisma.classAssignment.findMany({
    where: { sectionId: section.id, schoolYear },
    include: { subject: true, teacher: { include: { user: true } } },
  });

  const grades = await prisma.grade.findMany({
    where: { classAssignment: { sectionId: section.id, schoolYear } },
    include: { classAssignment: { include: { subject: true, teacher: { include: { user: true } } } } },
  });

  const draftBlockers: DraftBlocker[] = [];
  for (const grade of grades) {
    if (grade.status !== "DRAFT") continue;
    // Rotation components only require their own rank term; out-of-term rows
    // are stray data and never reach a final grade (mergeRotationSubjects).
    if (!isBlockingDraftGrade({ term: grade.term, subject: grade.classAssignment.subject })) continue;
    const enrollment = enrollments.find((e) => e.studentId === grade.studentId);
    if (!enrollment) continue;
    draftBlockers.push({
      studentId: grade.studentId,
      studentName: `${enrollment.student.lastName}, ${enrollment.student.firstName}`,
      subjectCode: grade.classAssignment.subject.code,
      subjectName: grade.classAssignment.subject.name,
      term: grade.term,
    });
  }

  const results: EnrollmentPromotion[] = enrollments.map((enrollment) => {
    // Preview decisions from ALL saved grades (DRAFT included) so a section
    // whose current-term grades are not yet finalized does not display every
    // learner as "no grades → RETAINED". Finalization is still gated by the
    // DRAFT blockers below, and when finalize actually runs every grade is
    // FINALIZED, so the persisted decision is unaffected.
    const studentGrades = grades.filter((g) => g.studentId === enrollment.studentId);

    const subjectMap = new Map<string, SubjectTermInput>();
    for (const ca of classAssignments) {
      if (ca.subject.isNonPromotional) continue;
      if ((ca.subject.code ?? '').toUpperCase().startsWith('HG')) continue;
      const key = canonicalSubjectKey(ca.subject.code, ca.subject.name);
      if (!subjectMap.has(key)) {
        subjectMap.set(key, {
          subjectCode: ca.subject.code,
          subjectName: ca.subject.name,
          teacher: ca.teacher?.user
            ? `${ca.teacher.user.firstName ?? ""} ${ca.teacher.user.lastName ?? ""}`.trim()
            : "",
          T1: null,
          T2: null,
          T3: null,
          rotationTermGroupId: ca.subject.rotationTermGroupId,
          rotationTermRank: ca.subject.rotationTermRank,
          rotationOutputLabel: ca.subject.rotationOutputLabel,
        });
      }
    }
    for (const grade of studentGrades) {
      const ca = grade.classAssignment;
      if (ca.subject.isNonPromotional) continue;
      if ((ca.subject.code ?? '').toUpperCase().startsWith('HG')) continue;
      const key = canonicalSubjectKey(ca.subject.code, ca.subject.name);
      if (!subjectMap.has(key)) {
        subjectMap.set(key, {
          subjectCode: ca.subject.code,
          subjectName: ca.subject.name,
          teacher: ca.teacher?.user
            ? `${ca.teacher.user.firstName ?? ""} ${ca.teacher.user.lastName ?? ""}`.trim()
            : "",
          T1: null,
          T2: null,
          T3: null,
          rotationTermGroupId: ca.subject.rotationTermGroupId,
          rotationTermRank: ca.subject.rotationTermRank,
          rotationOutputLabel: ca.subject.rotationOutputLabel,
        });
      }
      const row = subjectMap.get(key)!;
      const termKey = grade.term as "T1" | "T2" | "T3";
      if (grade.quarterlyGrade !== null && row[termKey] === null) {
        row[termKey] = grade.quarterlyGrade;
      }
    }

    const subjects = finalizeSubjectRows(Array.from(subjectMap.values()));
    const decision = evaluatePromotion(section.gradeLevel, subjects);

    return {
      enrollmentId: enrollment.id,
      studentId: enrollment.studentId,
      lrn: enrollment.student.lrn,
      studentName: `${enrollment.student.lastName}, ${enrollment.student.firstName}`,
      subjects,
      decision,
      stored: {
        promotionStatus: enrollment.promotionStatus ?? null,
        promotedToGradeLevel: enrollment.promotedToGradeLevel ?? null,
      },
    };
  });

  return {
    section: { id: section.id, name: section.name, gradeLevel: section.gradeLevel, schoolYear },
    enrollments: results,
    draftBlockers,
  };
}

export interface SectionEosyStatus {
  sectionId: string;
  sectionName: string;
  gradeLevel: GradeLevel | null;
  enrollmentCount: number;
  withStoredStatus: number;
  draftBlockerCount: number;
  finalized: boolean;
}

export type EosySectionState = "FINALIZED" | "PARTIAL" | "NOT_STARTED" | "EMPTY";

export interface SectionEosyFinalizationStatus extends SectionEosyStatus {
  program: string;
  sectionStatus: string;
  adviserName: string | null;
  state: EosySectionState;
}

export async function getSectionEosyStatus(sectionId: string, schoolYear: string): Promise<SectionEosyStatus | null> {
  const promotions = await computeSectionPromotions(sectionId, schoolYear);
  if (!promotions) return null;
  const withStoredStatus = promotions.enrollments.filter((e) => e.stored.promotionStatus !== null).length;
  return {
    sectionId,
    sectionName: promotions.section.name,
    gradeLevel: promotions.section.gradeLevel,
    enrollmentCount: promotions.enrollments.length,
    withStoredStatus,
    draftBlockerCount: promotions.draftBlockers.length,
    finalized:
      // RL-2a: a section with zero ENROLLED learners has nothing left to
      // finalize. Treating it as unfinalized permanently blocked rollover
      // (e.g. after a late transferee emptied the section).
      promotions.enrollments.length === 0 ||
      (withStoredStatus === promotions.enrollments.length &&
        promotions.draftBlockers.length === 0),
  };
}

export async function listSectionEosyStatuses(
  schoolYear: string,
): Promise<SectionEosyFinalizationStatus[]> {
  const [sections, enrollments, classAssignments, draftGrades] = await Promise.all([
    prisma.section.findMany({
      where: { schoolYear },
      select: {
        id: true,
        name: true,
        gradeLevel: true,
        program: true,
        status: true,
        adviser: {
          select: {
            user: { select: { firstName: true, lastName: true, username: true } },
          },
        },
      },
      orderBy: [{ gradeLevel: "asc" }, { name: "asc" }],
    }),
    prisma.enrollment.findMany({
      where: { schoolYear, status: "ENROLLED" },
      select: { sectionId: true, studentId: true, promotionStatus: true },
    }),
    prisma.classAssignment.findMany({
      where: { schoolYear },
      select: {
        id: true,
        sectionId: true,
        subject: {
          select: {
            code: true,
            rotationTermGroupId: true,
            rotationTermRank: true,
          },
        },
      },
    }),
    prisma.grade.findMany({
      where: { classAssignment: { schoolYear }, status: "DRAFT" },
      select: { studentId: true, classAssignmentId: true, term: true },
    }),
  ]);

  const enrollmentsBySection = new Map<
    string,
    Array<{ studentId: string; promotionStatus: string | null }>
  >();
  const enrolledStudentIdsBySection = new Map<string, Set<string>>();
  for (const enrollment of enrollments) {
    const list = enrollmentsBySection.get(enrollment.sectionId) ?? [];
    list.push(enrollment);
    enrollmentsBySection.set(enrollment.sectionId, list);

    const ids = enrolledStudentIdsBySection.get(enrollment.sectionId) ?? new Set<string>();
    ids.add(enrollment.studentId);
    enrolledStudentIdsBySection.set(enrollment.sectionId, ids);
  }

  const classAssignmentMeta = new Map<
    string,
    {
      sectionId: string;
      subject: {
        code: string | null;
        rotationTermGroupId: string | null;
        rotationTermRank: number | null;
      };
    }
  >();
  for (const assignment of classAssignments) {
    classAssignmentMeta.set(assignment.id, {
      sectionId: assignment.sectionId,
      subject: assignment.subject,
    });
  }

  const draftBlockersBySection = new Map<string, number>();
  for (const grade of draftGrades) {
    const meta = classAssignmentMeta.get(grade.classAssignmentId);
    if (!meta) continue;
    // HG never blocks; rotation components only block in their rank term.
    if (!isBlockingDraftGrade({ term: grade.term, subject: meta.subject })) continue;
    if (!enrolledStudentIdsBySection.get(meta.sectionId)?.has(grade.studentId)) continue;
    draftBlockersBySection.set(meta.sectionId, (draftBlockersBySection.get(meta.sectionId) ?? 0) + 1);
  }

  return sections.map((section) => {
    const sectionEnrollments = enrollmentsBySection.get(section.id) ?? [];
    const enrollmentCount = sectionEnrollments.length;
    const withStoredStatus = sectionEnrollments.filter(
      (enrollment) => enrollment.promotionStatus !== null,
    ).length;
    const draftBlockerCount = draftBlockersBySection.get(section.id) ?? 0;
    // RL-2a: a section with zero ENROLLED learners has nothing left to
    // finalize. Treating it as unfinalized permanently blocked rollover.
    const finalized =
      enrollmentCount === 0 ||
      (withStoredStatus === enrollmentCount && draftBlockerCount === 0);
    const state: EosySectionState =
      enrollmentCount === 0
        ? "EMPTY"
        : withStoredStatus === 0
          ? "NOT_STARTED"
          : finalized
            ? "FINALIZED"
            : "PARTIAL";
    const adviser = section.adviser?.user;
    const adviserName = adviser
      ? `${adviser.firstName ?? ""} ${adviser.lastName ?? ""}`.trim() || adviser.username
      : null;

    return {
      sectionId: section.id,
      sectionName: section.name,
      gradeLevel: section.gradeLevel,
      program: section.program,
      sectionStatus: section.status,
      adviserName,
      enrollmentCount,
      withStoredStatus,
      draftBlockerCount,
      finalized,
      state,
    };
  });
}

export async function listUnfinalizedSections(schoolYear: string): Promise<SectionEosyStatus[]> {
  const statuses = await listSectionEosyStatuses(schoolYear);
  return statuses.filter((status) => !status.finalized);
}

const EOSY_SNAPSHOT_SOURCE = "EOSY_FINALIZE";

interface EosySnapshotPayload {
  [key: string]: unknown;
}

export async function finalizeSectionEosy(opts: {
  sectionId: string;
  schoolYear: string;
  actor: { id: string; name: string; role: string };
}): Promise<
  | { ok: false; error: "SECTION_NOT_FOUND" }
  | { ok: false; error: "DRAFT_BLOCKED"; blockers: DraftBlocker[] }
  | { ok: true; processed: number; snapshotsCreated: number; remedialRowsCleared: number }
> {
  const promotions = await computeSectionPromotions(opts.sectionId, opts.schoolYear);
  if (!promotions) return { ok: false, error: "SECTION_NOT_FOUND" };
  if (promotions.draftBlockers.length > 0) {
    return { ok: false, error: "DRAFT_BLOCKED", blockers: promotions.draftBlockers };
  }

  const grades = await prisma.grade.findMany({
    where: { classAssignment: { sectionId: promotions.section.id, schoolYear: opts.schoolYear }, status: "FINALIZED" },
    include: { classAssignment: { include: { subject: true } } },
  });

  let snapshotsCreated = 0;
  let remedialRowsCleared = 0;

  await prisma.$transaction(async (tx) => {
    for (const enrollment of promotions.enrollments) {
      const studentGrades = grades.filter((g) => g.studentId === enrollment.studentId);

      for (const grade of studentGrades) {
        const ca = grade.classAssignment;
        const existing = await tx.gradeSnapshot.findFirst({
          where: {
            studentId: grade.studentId,
            classAssignmentId: grade.classAssignmentId,
            term: grade.term,
            snapshot: { path: ["source"], equals: EOSY_SNAPSHOT_SOURCE },
          },
          orderBy: { createdAt: "desc" },
        });
        const existingQuarterly = existing ? (existing.snapshot as EosySnapshotPayload).quarterlyGrade : undefined;
        if (existing && existingQuarterly === grade.quarterlyGrade) continue;

        await tx.gradeSnapshot.create({
          data: {
            gradeId: grade.id,
            studentId: grade.studentId,
            classAssignmentId: grade.classAssignmentId,
            teacherId: ca.teacherId,
            subjectCode: ca.subject.code,
            subjectName: ca.subject.name,
            sectionId: promotions.section.id,
            sectionName: promotions.section.name,
            schoolYear: opts.schoolYear,
            term: grade.term,
            snapshot: {
              source: EOSY_SNAPSHOT_SOURCE,
              finalizedBy: opts.actor.id,
              finalizedAt: new Date().toISOString(),
              writtenWorkScores: grade.writtenWorkScores,
              perfTaskScores: grade.perfTaskScores,
              quarterlyAssessScore: grade.quarterlyAssessScore,
              quarterlyAssessMax: grade.quarterlyAssessMax,
              writtenWorkPS: grade.writtenWorkPS,
              perfTaskPS: grade.perfTaskPS,
              quarterlyAssessPS: grade.quarterlyAssessPS,
              initialGrade: grade.initialGrade,
              quarterlyGrade: grade.quarterlyGrade,
              remarks: grade.remarks,
            },
          },
        });
        snapshotsCreated++;
      }

      await tx.enrollment.update({
        where: { id: enrollment.enrollmentId },
        data: {
          promotionStatus: enrollment.decision.promotionStatus,
          promotedToGradeLevel: enrollment.decision.promotedToGradeLevel,
        },
      });

      if (enrollment.decision.promotionStatus === "CONDITIONALLY_PROMOTED") {
        const failingRows = enrollment.subjects.filter(
          (r) => r.finalRating !== null && r.finalRating < PASSING_GRADE
        );
        if (failingRows.length > 0) {
          await tx.remedialClass.createMany({
            data: failingRows.map((row) => ({
              enrollmentId: enrollment.enrollmentId,
              schoolYear: opts.schoolYear,
              gradeLevel: promotions.section.gradeLevel,
              subjectCode: row.subjectCode,
              subjectName: computeRemedialSubjectName(row.subjectCode, row.subjectName, promotions.section.gradeLevel),
              originalGrade: row.finalRating!,
              status: "PENDING",
            })),
            skipDuplicates: true,
          });

          // If the learner is already pre-enrolled for a later school year, the
          // cycle is carried immediately: DEFERRED so it never blocks rollover
          // and shows on the tracker under the year they are enrolled in.
          const laterEnrollment = await tx.enrollment.findFirst({
            where: { studentId: enrollment.studentId, schoolYear: { gt: opts.schoolYear } },
            select: { id: true },
          });
          if (laterEnrollment) {
            await tx.remedialClass.updateMany({
              where: {
                enrollmentId: enrollment.enrollmentId,
                status: "PENDING",
                remedialMark: null,
                conductedFrom: null,
                conductedTo: null,
              },
              data: { status: "DEFERRED" },
            });
          }
        }
      } else {
        // Invariant: a never-conducted open remedial row may only exist while the
        // learner has no decision that invalidates it. Once the decision is
        // PROMOTED / RETAINED / JHS_COMPLETER such rows can never be completed
        // (completeRemedial rejects them) and would be invisible to the
        // tracker's Pending list while still showing in History. Rows with
        // remedial data entered (mark or conducted dates) are kept for the
        // registrar to resolve; COMPLETED rows are never touched.
        const orphaned = await tx.remedialClass.deleteMany({
          where: {
            enrollmentId: enrollment.enrollmentId,
            status: { in: ["PENDING", "DEFERRED"] },
            remedialMark: null,
            conductedFrom: null,
            conductedTo: null,
          },
        });
        remedialRowsCleared += orphaned.count;
      }
    }
  });

  return { ok: true, processed: promotions.enrollments.length, snapshotsCreated, remedialRowsCleared };
}

export async function unfinalizeSectionEosy(opts: {
  sectionId: string;
  schoolYear: string;
  actor: { id: string; name: string; role: string };
  force?: boolean;
}): Promise<
  | { ok: false; error: "SECTION_NOT_FOUND" | "NOT_FINALIZED" | "HAS_COMPLETED_REMEDIAL"; completedCount?: number }
  | { ok: true; deletedSnapshots: number; deletedRemedial: number }
> {
  const section = await prisma.section.findFirst({
    where: { id: opts.sectionId, schoolYear: opts.schoolYear },
  });
  if (!section) return { ok: false, error: "SECTION_NOT_FOUND" };

  const enrollments = await prisma.enrollment.findMany({
    where: { sectionId: section.id, schoolYear: opts.schoolYear, status: "ENROLLED" },
  });

  const hasStoredStatus = enrollments.some((e) => e.promotionStatus !== null);
  if (!hasStoredStatus) return { ok: false, error: "NOT_FINALIZED" };

  const enrollmentIds = enrollments.map((e) => e.id);

  const result = await prisma.$transaction(async (tx) => {
    const deletedSnapshots = await tx.gradeSnapshot.deleteMany({
      where: {
        sectionId: section.id,
        schoolYear: opts.schoolYear,
        snapshot: { path: ["source"], equals: EOSY_SNAPSHOT_SOURCE },
      },
    });

    // Remedial rows are intentionally preserved: they hold the registrar's
    // RCM, conducted dates, and completed outcomes. Unfinalizing only rolls
    // back the EOSY promotion decision (snapshots + stored status).
    await tx.enrollment.updateMany({
      where: { id: { in: enrollmentIds } },
      data: {
        promotionStatus: null,
        promotedToGradeLevel: null,
      },
    });

    return { deletedSnapshots: deletedSnapshots.count, deletedRemedial: 0 };
  });

  await createAuditLog(
    AuditAction.UPDATE,
    opts.actor,
    `EOSY Unfinalize: ${opts.sectionId} (${opts.schoolYear})`,
    "EOSY",
    `EOSY unfinalize for section ${opts.sectionId} SY ${opts.schoolYear}: ${result.deletedSnapshots} snapshots deleted, promotion statuses cleared, remedial records preserved`,
    undefined,
    AuditSeverity.WARNING
  );

  return { ok: true, ...result };
}
