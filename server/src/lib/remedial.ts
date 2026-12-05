/**
 * remedial.ts — Business logic for remedial class management.
 *
 * Remedial records are SMART-local (never pushed to EnrollPro).
 * Per-subject outcomes support the DO 13 §2.1 decision matrix.
 * G10 completers never receive remedial (grades adjusted instead);
 * retained learners repeat the grade level.
 */

import { GradeLevel, PromotionStatus } from "@prisma/client";
import { prisma } from "./prisma";
import { NEXT_GRADE_LEVEL, finalizeSubjectRows, canonicalSubjectKey, PASSING_GRADE } from "./promotion";
import { createAuditLog } from "./audit";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { getEnrollProRemedialPending } from "./enrollproClient";
import { logger } from "./logger";
import { computeDisplayName, computeRemedialSubjectName, isDepedAreaCode } from "./subjectDisplay";
import { resolveSubjectName } from "./atlasUtils";

export const REMEDIAL_PASSING_GRADE = PASSING_GRADE;

/**
 * Remedial cycle statuses.
 *
 * PENDING  — created by EOSY on the failed-year enrollment. The learner is not
 *            enrolled in a later school year yet, so the obligation still
 *            blocks rollover of the failed year.
 * DEFERRED — the learner re-enrolled in a later school year. The cycle is
 *            carried forward: visible on the Remedial Tracker under the year
 *            they are enrolled in, and no longer blocks rollover of the failed
 *            year (the obligation moved with the learner).
 * COMPLETED — RCM + conducted dates entered; outcome recorded.
 */
export const REMEDIAL_STATUS = {
  PENDING: "PENDING",
  DEFERRED: "DEFERRED",
  COMPLETED: "COMPLETED",
} as const;

/** Statuses that still represent an open, actionable remedial obligation. */
export const OPEN_REMEDIAL_STATUSES = [REMEDIAL_STATUS.PENDING, REMEDIAL_STATUS.DEFERRED] as const;

export interface RemedialRowInput {
  remedialMark: number;
  conductedFrom?: string;
  conductedTo?: string;
}

export interface SubjectOutcome {
  subjectCode: string;
  subjectName: string;
  originalGrade: number;
  rcm: number;
  recomputedGrade: number;
  outcome: string;
}

export interface RemedialCompleteResult {
  enrollmentId: string;
  previousStatus: PromotionStatus | null;
  newStatus: PromotionStatus;
  newGradeLevel: GradeLevel | null;
  subjectOutcomes: SubjectOutcome[];
}

export function computeRfg(originalGrade: number, rcm: number): number {
  return Math.round(((originalGrade + rcm) / 2) * 10) / 10;
}

export function determineOutcome(recomputedGrade: number): string {
  return recomputedGrade >= REMEDIAL_PASSING_GRADE ? "PASSED" : "FAILED_TUTORIAL";
}

export async function completeRemedial(
  enrollmentId: string,
  actor: { id: string; name: string; role: string },
  opts?: { retentionOverride?: boolean; conductedFrom?: string; conductedTo?: string; cycleSchoolYear?: string }
): Promise<RemedialCompleteResult> {
  const requested = await prisma.enrollment.findUnique({
    where: { id: enrollmentId },
    include: { student: true, section: true },
  });

  if (!requested) throw new Error("ENROLLMENT_NOT_FOUND");

  /**
   * Resolve the cycle owner. The tracker passes the *current-year* enrollment so
   * carried cycles stay visible under the year the learner is enrolled in, but
   * the rows always live on the enrollment of the year the subject was failed
   * (SF10 reads them from there). Accept either id.
   */
  const loadOwner = (id: string) =>
    prisma.enrollment.findUnique({
      where: { id },
      include: {
        student: true,
        section: true,
        remedialClasses: { where: { status: { in: [...OPEN_REMEDIAL_STATUSES] } } },
      },
    });

  let owner = await loadOwner(enrollmentId);

  if (!owner || owner.remedialClasses.length === 0) {
    const openRows = await prisma.remedialClass.findMany({
      where: {
        enrollment: { studentId: requested.studentId },
        status: { in: [...OPEN_REMEDIAL_STATUSES] },
        ...(opts?.cycleSchoolYear ? { schoolYear: opts.cycleSchoolYear } : {}),
      },
      select: { enrollmentId: true, schoolYear: true },
    });

    const cycleYears = [...new Set(openRows.map((r) => r.schoolYear))];
    if (cycleYears.length === 0) throw new Error("NO_PENDING_REMEDIAL_RECORDS");
    if (cycleYears.length > 1) throw new Error("AMBIGUOUS_REMEDIAL_CYCLE");

    owner = await loadOwner(openRows[0].enrollmentId);
  }

  if (!owner || owner.remedialClasses.length === 0) {
    throw new Error("NO_PENDING_REMEDIAL_RECORDS");
  }

  // A carried (DEFERRED) cycle may sit on an enrollment that a later EOSY pass
  // already moved off CONDITIONALLY_PROMOTED. Only the untouched PENDING cycle
  // still requires the CP flag.
  const hasDeferredRow = owner.remedialClasses.some((rc) => rc.status === REMEDIAL_STATUS.DEFERRED);
  if (!hasDeferredRow && owner.promotionStatus !== "CONDITIONALLY_PROMOTED") {
    throw new Error("ENROLLMENT_NOT_CONDITIONALLY_PROMOTED");
  }

  const enrollment = owner;
  const subjectOutcomes: SubjectOutcome[] = [];
  let allPassed = true;

  for (const rc of enrollment.remedialClasses) {
    if (rc.remedialMark === null) {
      throw new Error(`MISSING_RCM: ${rc.subjectName}`);
    }

    const rfg = computeRfg(rc.originalGrade, rc.remedialMark);
    const outcome = determineOutcome(rfg);
    if (outcome !== "PASSED") allPassed = false;

    subjectOutcomes.push({
      subjectCode: rc.subjectCode,
      subjectName: rc.subjectName,
      originalGrade: rc.originalGrade,
      rcm: rc.remedialMark,
      recomputedGrade: rfg,
      outcome,
    });
  }

  const failedGradeLevel = enrollment.remedialClasses[0]?.gradeLevel ?? enrollment.section.gradeLevel;

  let newStatus: PromotionStatus;
  let newGradeLevel: GradeLevel | null;

  if (allPassed) {
    newStatus = "PROMOTED";
    newGradeLevel = NEXT_GRADE_LEVEL[failedGradeLevel] ?? failedGradeLevel;
  } else if (opts?.retentionOverride) {
    newStatus = "RETAINED";
    newGradeLevel = failedGradeLevel;
  } else {
    newStatus = "CONDITIONALLY_PROMOTED";
    newGradeLevel = NEXT_GRADE_LEVEL[failedGradeLevel] ?? failedGradeLevel;
  }

  const previousStatus = enrollment.promotionStatus;

  await prisma.$transaction(async (tx) => {
    for (const so of subjectOutcomes) {
      const rcRecord = enrollment.remedialClasses.find(r => r.subjectCode === so.subjectCode);
      if (!rcRecord) continue;
      await tx.remedialClass.update({
        where: { id: rcRecord.id },
        data: {
          remedialMark: so.rcm,
          recomputedGrade: so.recomputedGrade,
          outcome: so.outcome,
          status: REMEDIAL_STATUS.COMPLETED,
          // Stamp conducted dates at completion so SF10 never ends up blank
          ...(opts?.conductedFrom ? { conductedFrom: new Date(`${opts.conductedFrom}T00:00:00.000Z`) } : {}),
          ...(opts?.conductedTo ? { conductedTo: new Date(`${opts.conductedTo}T00:00:00.000Z`) } : {}),
        },
      });
    }

    await tx.enrollment.update({
      where: { id: enrollment.id },
      data: {
        promotionStatus: newStatus,
        promotedToGradeLevel: newGradeLevel,
      },
    });
  });

  await createAuditLog(
    AuditAction.UPDATE,
    actor,
    `Remedial Complete: ${enrollment.student.lastName}, ${enrollment.student.firstName}`,
    "RemedialClass",
    `Completed remedial for enrollment ${enrollment.id} (cycle SY ${enrollment.schoolYear}): ${previousStatus} -> ${newStatus}. ` +
    `${subjectOutcomes.length} subject(s): ${subjectOutcomes.map(o => `${o.subjectName} RFG=${o.recomputedGrade} (${o.outcome})`).join(", ")}`,
    undefined,
    AuditSeverity.WARNING,
    enrollment.id,
    { subjectOutcomes, previousStatus, newStatus, newGradeLevel, cycleSchoolYear: enrollment.schoolYear, requestedEnrollmentId: enrollmentId }
  );

  return {
    enrollmentId: enrollment.id,
    previousStatus,
    newStatus,
    newGradeLevel,
    subjectOutcomes,
  };
}

export interface CertificateData {
  studentName: string;
  lrn: string;
  gradeLevel: string;
  section: string;
  schoolYear: string;
  subjects: {
    subjectName: string;
    originalGrade: number;
    remedialMark: number;
    recomputedGrade: number;
    outcome: string;
    conductedFrom?: Date;
    conductedTo?: Date;
  }[];
  overallResult: string;
}

export async function buildCertificate(enrollmentId: string): Promise<CertificateData | null> {
  const enrollment = await prisma.enrollment.findUnique({
    where: { id: enrollmentId },
    include: {
      student: true,
      section: true,
      remedialClasses: { where: { status: "COMPLETED" }, orderBy: { subjectName: "asc" } },
    },
  });

  if (!enrollment || enrollment.remedialClasses.length === 0) return null;

  const allPassed = enrollment.remedialClasses.every(
    (rc) => rc.outcome === "PASSED"
  );

  return {
    studentName: `${enrollment.student.lastName}, ${enrollment.student.firstName} ${enrollment.student.middleName ?? ""}`.trim(),
    lrn: enrollment.student.lrn,
    gradeLevel: enrollment.section.gradeLevel,
    section: enrollment.section.name,
    schoolYear: enrollment.schoolYear,
    subjects: enrollment.remedialClasses.map((rc) => ({
      subjectName: rc.subjectName,
      originalGrade: rc.originalGrade,
      remedialMark: rc.remedialMark ?? 0,
      recomputedGrade: rc.recomputedGrade ?? 0,
      outcome: rc.outcome ?? "PENDING",
      conductedFrom: rc.conductedFrom ?? undefined,
      conductedTo: rc.conductedTo ?? undefined,
    })),
    overallResult: allPassed ? "PROMOTED" : enrollment.promotionStatus === "RETAINED" ? "RETAINED" : "CONDITIONALLY_PROMOTED",
  };
}

// ---------------------------------------------------------------------------
// EnrollPro back-subjects sync
// Pulls conditionally promoted learners from EnrollPro's /remedial/pending
// endpoint and creates/updates local enrollments + RemedialClass records.
// Failing subjects are computed from SMART's own finalized grade data.
// ---------------------------------------------------------------------------

export interface BackSubjectsSyncResult {
  fetched: number;
  matched: number;
  enrollmentsUpdated: number;
  remedialCreated: number;
  remedialSkipped: number;
  skippedResolved: number;
  /** Learners whose cycle was already resolved in SMART (never resurrected). */
  resolvedInSmart: number;
  /** Open cycles that were carried forward because the learner is enrolled here. */
  carried: number;
  /** Learners EnrollPro reports that SMART cannot host a cycle for. */
  needsAttention: Array<{ lrn: string; reason: string }>;
  studentsNotFound: string[];
  /** Set when EnrollPro could not be reached — the route maps this to 503. */
  error?: string;
}

/** Compute previous school year label from current (e.g. "2028-2029" → "2027-2028") */
function previousSchoolYear(sy: string): string | null {
  const match = sy.match(/^(\d{4})-(\d{4})$/);
  if (!match) return null;
  return `${Number(match[1]) - 1}-${Number(match[2]) - 1}`;
}

export async function syncBackSubjectsFromEnrollPro(
  schoolYear: string,
  actor: { id: string; name: string; role: string },
): Promise<BackSubjectsSyncResult> {
  // 1. Fetch conditionally promoted students from EnrollPro.
  //    The client throws when EnrollPro is unreachable — rethrow so the route
  //    can answer 503 instead of reporting a fake "0 learners".
  const epResult = await getEnrollProRemedialPending({ page: 1, limit: 1000, throwOnError: true });
  const epItems: any[] = epResult?.items ?? [];
  logger.info(`[RemedialSync] Fetched ${epItems.length} conditionally promoted learners from EnrollPro for SY ${schoolYear}`);

  const result: BackSubjectsSyncResult = {
    fetched: epItems.length,
    matched: 0,
    enrollmentsUpdated: 0,
    remedialCreated: 0,
    remedialSkipped: 0,
    skippedResolved: 0,
    resolvedInSmart: 0,
    carried: 0,
    needsAttention: [],
    studentsNotFound: [],
  };

  if (epItems.length === 0) return result;

  const prevSY = previousSchoolYear(schoolYear);
  if (!prevSY) {
    logger.warn(`[RemedialSync] Cannot compute previous school year from "${schoolYear}"`);
    return result;
  }

  // 2. Pre-fetch all students by LRN for O(1) lookup
  const lrns = epItems.map((item: any) => item.lrn).filter(Boolean);
  const students = await prisma.student.findMany({
    where: { lrn: { in: lrns } },
    select: { id: true, lrn: true },
  });
  const studentByLrn = new Map(students.map((s) => [s.lrn, s.id]));
  logger.debug(`[RemedialSync] Matched ${studentByLrn.size} LRNs to local students`);

  // 3. Pre-fetch class assignments + subjects for the previous year
  const prevClassAssignments = await prisma.classAssignment.findMany({
    where: { schoolYear: prevSY },
    include: { subject: true },
  });
  const caById = new Map(prevClassAssignments.map((ca) => [ca.id, ca]));

  // 4. Process each learner
  for (const item of epItems) {
    const studentId = studentByLrn.get(item.lrn);
    if (!studentId) {
      result.studentsNotFound.push(item.lrn);
      continue;
    }

    // The learner must be enrolled in the target year — that is the gate that
    // makes them visible on the Remedial Tracker.
    const currentEnrollment = await prisma.enrollment.findFirst({
      where: { studentId, schoolYear },
      select: { id: true, promotionStatus: true, section: { select: { gradeLevel: true } } },
    });

    if (!currentEnrollment) {
      // Rule R1: not enrolled → not shown, but the registrar must still see it.
      result.studentsNotFound.push(`${item.lrn} (no enrollment for ${schoolYear})`);
      continue;
    }

    result.matched++;

    // Rows are owned by the failed-year enrollment so SF10 keeps them.
    const prevEnrollment = await prisma.enrollment.findFirst({
      where: { studentId, schoolYear: prevSY },
      select: { id: true, promotionStatus: true, section: { select: { gradeLevel: true } } },
    });

    if (!prevEnrollment) {
      result.needsAttention.push({
        lrn: item.lrn,
        reason: `No ${prevSY} enrollment in SMART — cannot stamp a remedial cycle`,
      });
      continue;
    }

    // Never resurrect a cycle SMART already resolved for the failed year.
    const resolvedCycle = await prisma.remedialClass.findFirst({
      where: {
        enrollment: { studentId },
        schoolYear: prevSY,
        status: REMEDIAL_STATUS.COMPLETED,
      },
      select: { id: true },
    });
    if (resolvedCycle) {
      result.resolvedInSmart++;
      result.skippedResolved++;
      continue;
    }

    // 5. Compute failing subjects from previous year's finalized grades
    const prevGrades = await prisma.grade.findMany({
      where: {
        studentId,
        status: "FINALIZED",
        classAssignment: { schoolYear: prevSY },
      },
    });

    // Build subject term inputs (same logic as promotion.ts)
    const subjectMap = new Map<string, {
      subjectCode: string; subjectName: string; T1: number | null; T2: number | null; T3: number | null;
      isNonPromotional?: boolean; rotationTermGroupId?: string | null; rotationTermRank?: number | null; rotationOutputLabel?: string | null;
    }>();

    for (const ca of prevClassAssignments) {
      if (ca.subject.isNonPromotional) continue;
      if ((ca.subject.code ?? '').toUpperCase().startsWith('HG')) continue;
      const key = canonicalSubjectKey(ca.subject.code, ca.subject.name);
      if (!subjectMap.has(key)) {
        subjectMap.set(key, {
          subjectCode: ca.subject.code,
          subjectName: ca.subject.name,
          T1: null, T2: null, T3: null,
          rotationTermGroupId: ca.subject.rotationTermGroupId,
          rotationTermRank: ca.subject.rotationTermRank,
          rotationOutputLabel: ca.subject.rotationOutputLabel,
        });
      }
    }

    for (const grade of prevGrades) {
      const ca = caById.get(grade.classAssignmentId);
      if (!ca || ca.subject.isNonPromotional) continue;
      if ((ca.subject.code ?? '').toUpperCase().startsWith('HG')) continue;
      const key = canonicalSubjectKey(ca.subject.code, ca.subject.name);
      if (!subjectMap.has(key)) {
        subjectMap.set(key, {
          subjectCode: ca.subject.code,
          subjectName: ca.subject.name,
          T1: null, T2: null, T3: null,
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

    const subjectFinals = finalizeSubjectRows(Array.from(subjectMap.values()));
    const failingSubjects = subjectFinals.filter(
      (r) => r.finalRating !== null && r.finalRating < PASSING_GRADE,
    );

    if (failingSubjects.length === 0) {
      logger.debug(`[RemedialSync] ${item.lrn}: no failing subjects found in ${prevSY}`);
      continue;
    }

    // 3+ failing subjects = RETAINED, not conditionally promoted
    if (failingSubjects.length >= 3) {
      await prisma.enrollment.update({
        where: { id: prevEnrollment.id },
        data: { promotionStatus: "RETAINED" },
      });
      // Only untouched rows are removed; anything with remedial data is kept.
      await prisma.remedialClass.deleteMany({
        where: {
          enrollmentId: prevEnrollment.id,
          status: REMEDIAL_STATUS.PENDING,
          remedialMark: null,
          conductedFrom: null,
          conductedTo: null,
        },
      });
      result.enrollmentsUpdated++;
      continue;
    }

    const remedialGradeLevel = prevEnrollment.section?.gradeLevel ?? currentEnrollment.section.gradeLevel;

    // Historical decision on the failed-year enrollment (drives SF5/SF9).
    if (prevEnrollment.promotionStatus !== "CONDITIONALLY_PROMOTED") {
      await prisma.enrollment.update({
        where: { id: prevEnrollment.id },
        data: { promotionStatus: "CONDITIONALLY_PROMOTED", promotedToGradeLevel: currentEnrollment.section.gradeLevel },
      });
      result.enrollmentsUpdated++;
    }

    // 6. Upsert RemedialClass rows for each failing subject, on the failed-year
    //    enrollment, carried (DEFERRED) because the learner is enrolled here.
    for (const subj of failingSubjects) {
      try {
        const existingRow = await prisma.remedialClass.findUnique({
          where: {
            enrollmentId_subjectCode: {
              enrollmentId: prevEnrollment.id,
              subjectCode: subj.subjectCode,
            },
          },
        });

        if (existingRow && existingRow.status === REMEDIAL_STATUS.COMPLETED) {
          result.remedialSkipped++;
          continue;
        }

        if (existingRow) {
          // Never downgrade a cycle the registrar already started working on.
          await prisma.remedialClass.update({
            where: { id: existingRow.id },
            data: {
              subjectName: computeRemedialSubjectName(subj.subjectCode, subj.subjectName, remedialGradeLevel),
              originalGrade: subj.finalRating!,
              ...(existingRow.status === REMEDIAL_STATUS.PENDING ? { status: REMEDIAL_STATUS.DEFERRED } : {}),
            },
          });
        } else {
          await prisma.remedialClass.create({
            data: {
              enrollmentId: prevEnrollment.id,
              schoolYear: prevSY,
              gradeLevel: remedialGradeLevel,
              subjectCode: subj.subjectCode,
              subjectName: computeRemedialSubjectName(subj.subjectCode, subj.subjectName, remedialGradeLevel),
              originalGrade: subj.finalRating!,
              status: REMEDIAL_STATUS.DEFERRED,
            },
          });
          result.remedialCreated++;
        }
        result.carried++;
      } catch (err: any) {
        result.remedialSkipped++;
        result.needsAttention.push({ lrn: item.lrn, reason: `Row upsert failed: ${err.message}` });
      }
    }
  }

  await createAuditLog(
    AuditAction.UPDATE,
    actor,
    "Remedial Sync: EnrollPro back-subjects",
    "RemedialClass",
    `Synced ${result.fetched} learners, ${result.enrollmentsUpdated} enrollments updated, ${result.remedialCreated} remedial records created, ` +
    `${result.carried} carried, ${result.resolvedInSmart} already resolved in SMART. SY: ${schoolYear}`,
    undefined,
    AuditSeverity.WARNING,
    undefined,
    result,
  );

  logger.info(
    `[RemedialSync] Complete: fetched=${result.fetched}, matched=${result.matched}, ` +
    `enrollmentsUpdated=${result.enrollmentsUpdated}, remedialCreated=${result.remedialCreated}, ` +
    `carried=${result.carried}, resolvedInSmart=${result.resolvedInSmart}`
  );

  return result;
}

// ---------------------------------------------------------------------------
// Carry-forward: when a learner re-enrolls in a later school year, the open
// cycle from the failed year moves with them. PENDING → DEFERRED so the failed
// year can be archived, and the cycle becomes visible on the tracker under the
// year the learner is now enrolled in.
// ---------------------------------------------------------------------------

export interface CarryForwardResult {
  studentId: string;
  fromSchoolYears: string[];
  rowsCarried: number;
}

/**
 * Bulk variant used by the enrollment syncs. One UPDATE for the whole batch,
 * idempotent (only untouched PENDING rows are touched).
 */
export async function carryForwardRemedialCyclesForStudents(opts: {
  studentIds: string[];
  newSchoolYear: string;
}): Promise<number> {
  if (opts.studentIds.length === 0) return 0;

  const { count } = await prisma.remedialClass.updateMany({
    where: {
      enrollment: {
        studentId: { in: opts.studentIds },
        // Only carry when the learner is actually enrolled in the new year.
        student: { enrollments: { some: { schoolYear: opts.newSchoolYear, status: "ENROLLED" } } },
      },
      status: REMEDIAL_STATUS.PENDING,
      schoolYear: { lt: opts.newSchoolYear },
      remedialMark: null,
      conductedFrom: null,
      conductedTo: null,
    },
    data: { status: REMEDIAL_STATUS.DEFERRED },
  });

  if (count > 0) {
    logger.info(
      `[RemedialCarry] Carried ${count} row(s) to DEFERRED for ${opts.studentIds.length} learner(s) enrolling in SY ${opts.newSchoolYear}`,
    );
  }

  return count;
}

export async function carryForwardRemedialCycles(opts: {
  studentId: string;
  newSchoolYear: string;
}): Promise<CarryForwardResult> {
  const openRows = await prisma.remedialClass.findMany({
    where: {
      enrollment: { studentId: opts.studentId },
      status: REMEDIAL_STATUS.PENDING,
      schoolYear: { lt: opts.newSchoolYear },
      // Never touch a row the registrar already started.
      remedialMark: null,
      conductedFrom: null,
      conductedTo: null,
    },
    select: { id: true, schoolYear: true },
  });

  if (openRows.length === 0) {
    return { studentId: opts.studentId, fromSchoolYears: [], rowsCarried: 0 };
  }

  await prisma.remedialClass.updateMany({
    where: { id: { in: openRows.map((r) => r.id) } },
    data: { status: REMEDIAL_STATUS.DEFERRED },
  });

  return {
    studentId: opts.studentId,
    fromSchoolYears: [...new Set(openRows.map((r) => r.schoolYear))],
    rowsCarried: openRows.length,
  };
}

// ---------------------------------------------------------------------------
// Explicit deferral (escape hatch for learners who will never re-enroll).
// Keeps the rollover guard honest: the registrar consciously releases the year.
// ---------------------------------------------------------------------------

export interface DeferRemedialResult {
  schoolYear: string;
  studentsDeferred: number;
  rowsDeferred: number;
  deferred: Array<{ lrn: string; name: string; subjects: string[] }>;
}

export async function deferRemedialCycles(opts: {
  schoolYear: string;
  actor: { id: string; name: string; role: string };
  studentIds?: string[];
}): Promise<DeferRemedialResult> {
  const enrollments = await prisma.enrollment.findMany({
    where: {
      schoolYear: opts.schoolYear,
      ...(opts.studentIds ? { studentId: { in: opts.studentIds } } : {}),
      remedialClasses: { some: { status: REMEDIAL_STATUS.PENDING } },
    },
    include: {
      student: { select: { lrn: true, firstName: true, lastName: true } },
      remedialClasses: {
        where: { status: REMEDIAL_STATUS.PENDING },
        select: { id: true, subjectName: true },
      },
    },
  });

  const result: DeferRemedialResult = {
    schoolYear: opts.schoolYear,
    studentsDeferred: 0,
    rowsDeferred: 0,
    deferred: [],
  };

  for (const enrollment of enrollments) {
    await prisma.remedialClass.updateMany({
      where: { id: { in: enrollment.remedialClasses.map((rc) => rc.id) } },
      data: { status: REMEDIAL_STATUS.DEFERRED },
    });
    result.studentsDeferred++;
    result.rowsDeferred += enrollment.remedialClasses.length;
    result.deferred.push({
      lrn: enrollment.student.lrn,
      name: `${enrollment.student.lastName}, ${enrollment.student.firstName}`,
      subjects: enrollment.remedialClasses.map((rc) => rc.subjectName),
    });
  }

  if (result.studentsDeferred > 0) {
    await createAuditLog(
      AuditAction.UPDATE,
      opts.actor,
      "Remedial: cycles deferred",
      "RemedialClass",
      `Deferred ${result.rowsDeferred} remedial row(s) for ${result.studentsDeferred} learner(s) in SY ${opts.schoolYear}. ` +
      `Rollover is no longer blocked by these cycles; they remain open on the learner's next enrollment.`,
      undefined,
      AuditSeverity.WARNING,
      undefined,
      result,
    );
  }

  return result;
}

// ---------------------------------------------------------------------------
// Backfill: create missing remedial rows for CONDITIONALLY_PROMOTED enrollments
// that have zero RemedialClass records (orphaned by sync gaps or manual errors).
// ---------------------------------------------------------------------------

export interface BackfillResult {
  enrollmentsScanned: number;
  enrollmentsFixed: number;
  rowsCreated: number;
}

export async function backfillMissingRemedialRows(): Promise<BackfillResult> {
  const result: BackfillResult = { enrollmentsScanned: 0, enrollmentsFixed: 0, rowsCreated: 0 };

  const orphans = await prisma.enrollment.findMany({
    where: { promotionStatus: "CONDITIONALLY_PROMOTED" },
    include: {
      section: true,
      remedialClasses: { select: { id: true } },
    },
  });

  const needsBackfill = orphans.filter((e) => e.remedialClasses.length === 0);
  result.enrollmentsScanned = orphans.length;

  if (needsBackfill.length === 0) return result;

  for (const enrollment of needsBackfill) {
    const grades = await prisma.grade.findMany({
      where: {
        studentId: enrollment.studentId,
        status: "FINALIZED",
        classAssignment: { schoolYear: enrollment.schoolYear },
      },
      include: { classAssignment: { include: { subject: true } } },
    });

    // Rotation metadata MUST be carried here so finalizeSubjectRows() merges
    // Science/TLE branches into one learning-area row. Without it, a failing
    // branch could create a remedial row even when the merged subject passed.
    const subjectMap = new Map<string, {
      subjectCode: string;
      subjectName: string;
      T1: number | null;
      T2: number | null;
      T3: number | null;
      rotationTermGroupId?: string | null;
      rotationTermRank?: number | null;
      rotationOutputLabel?: string | null;
    }>();
    for (const g of grades) {
      const ca = g.classAssignment;
      if (ca.subject.isNonPromotional) continue;
      if ((ca.subject.code ?? '').toUpperCase().startsWith('HG')) continue;
      const key = canonicalSubjectKey(ca.subject.code, ca.subject.name);
      if (!subjectMap.has(key)) {
        subjectMap.set(key, {
          subjectCode: ca.subject.code,
          subjectName: ca.subject.name,
          T1: null,
          T2: null,
          T3: null,
          rotationTermGroupId: ca.subject.rotationTermGroupId,
          rotationTermRank: ca.subject.rotationTermRank,
          rotationOutputLabel: ca.subject.rotationOutputLabel,
        });
      }
      const row = subjectMap.get(key)!;
      const termKey = g.term as "T1" | "T2" | "T3";
      if (g.quarterlyGrade !== null && row[termKey] === null) {
        row[termKey] = g.quarterlyGrade;
      }
    }

    const subjectFinals = finalizeSubjectRows(Array.from(subjectMap.values()));
    const failing = subjectFinals.filter((r) => r.finalRating !== null && r.finalRating < PASSING_GRADE);

    if (failing.length === 0) continue;

    // 3+ failing subjects = RETAINED, not conditionally promoted
    if (failing.length >= 3) {
      await prisma.enrollment.update({
        where: { id: enrollment.id },
        data: { promotionStatus: "RETAINED" },
      });
      continue;
    }

    const gradeLevel = enrollment.section.gradeLevel;

    await prisma.remedialClass.createMany({
      data: failing.map((s) => ({
        enrollmentId: enrollment.id,
        schoolYear: enrollment.schoolYear,
        gradeLevel,
        subjectCode: s.subjectCode,
        subjectName: computeRemedialSubjectName(s.subjectCode, s.subjectName, gradeLevel),
        originalGrade: s.finalRating!,
        status: "PENDING" as const,
      })),
    });

    result.enrollmentsFixed++;
    result.rowsCreated += failing.length;
  }

  logger.info(`[BackfillRemedial] Scanned ${result.enrollmentsScanned} orphans, fixed ${result.enrollmentsFixed}, created ${result.rowsCreated} rows`);
  return result;
}

// ---------------------------------------------------------------------------
// Normalize: rewrite legacy remedial subject names to the canonical
// grade-qualified convention ("Science 7", "TLE 8", "Mathematics 7").
//
// Only untouched default names are rewritten (bare DepEd area name from the
// old computeDisplayName path, or the raw internal subject name from the old
// backfill path). Manually entered names are preserved.
// ---------------------------------------------------------------------------

export interface RemedialNameNormalizationResult {
  scanned: number;
  updated: number;
  dryRun: boolean;
  changes: Array<{ id: string; subjectCode: string; from: string; to: string }>;
}

export async function normalizeRemedialSubjectNames(opts?: {
  schoolYear?: string;
  dryRun?: boolean;
}): Promise<RemedialNameNormalizationResult> {
  const rows = await prisma.remedialClass.findMany({
    where: opts?.schoolYear ? { schoolYear: opts.schoolYear } : {},
    select: { id: true, subjectCode: true, subjectName: true, gradeLevel: true },
    orderBy: [{ schoolYear: "asc" }, { subjectName: "asc" }],
  });

  const changes: RemedialNameNormalizationResult["changes"] = [];
  for (const rc of rows) {
    const next = computeRemedialSubjectName(rc.subjectCode, rc.subjectName, rc.gradeLevel);
    if (next === rc.subjectName) continue;

    const isDefaultName =
      (isDepedAreaCode(rc.subjectCode) &&
        rc.subjectName === computeDisplayName(rc.subjectCode, rc.subjectName)) ||
      rc.subjectName === resolveSubjectName(rc.subjectCode, rc.gradeLevel);
    if (!isDefaultName) continue;

    changes.push({ id: rc.id, subjectCode: rc.subjectCode, from: rc.subjectName, to: next });
  }

  const dryRun = opts?.dryRun ?? false;
  if (!dryRun && changes.length > 0) {
    await prisma.$transaction(
      changes.map((c) =>
        prisma.remedialClass.update({ where: { id: c.id }, data: { subjectName: c.to } }),
      ),
    );
  }

  logger.info(
    `[RemedialNormalize] ${opts?.schoolYear ? `SY ${opts.schoolYear}` : "all years"}: ` +
    `scanned=${rows.length}, updated=${changes.length}${dryRun ? " (dry run)" : ""}`,
  );

  return { scanned: rows.length, updated: changes.length, dryRun, changes };
}

// ---------------------------------------------------------------------------
// Backfill: upgrade stale CONDITIONALLY_PROMOTED → PROMOTED when all remedial
// rows are COMPLETED and all passed.
// ---------------------------------------------------------------------------

export interface StalePromotionBackfillResult {
  scanned: number;
  upgraded: number;
}

export async function backfillStaleConditionalPromotions(): Promise<StalePromotionBackfillResult> {
  const result: StalePromotionBackfillResult = { scanned: 0, upgraded: 0 };

  const conditionals = await prisma.enrollment.findMany({
    where: { promotionStatus: "CONDITIONALLY_PROMOTED" },
    include: { section: true, remedialClasses: { select: { status: true, outcome: true } } },
  });

  result.scanned = conditionals.length;

  for (const enrollment of conditionals) {
    if (enrollment.remedialClasses.length === 0) continue;
    const allCompleted = enrollment.remedialClasses.every((rc) => rc.status === "COMPLETED");
    if (!allCompleted) continue;
    const allPassed = enrollment.remedialClasses.every((rc) => rc.outcome === "PASSED");
    if (!allPassed) continue;

    const gradeLevel = enrollment.section.gradeLevel;
    await prisma.enrollment.update({
      where: { id: enrollment.id },
      data: {
        promotionStatus: "PROMOTED",
        promotedToGradeLevel: NEXT_GRADE_LEVEL[gradeLevel] ?? gradeLevel,
      },
    });
    result.upgraded++;
  }

  logger.info(`[BackfillPromotions] Scanned ${result.scanned} CONDITIONALLY_PROMOTED, upgraded ${result.upgraded} to PROMOTED`);
  return result;
}

// ---------------------------------------------------------------------------
// Rollover guard (ENROLLPRO_REMEDIAL_CONTRACT.md §Guardrail 1)
// A school year must not roll over while any learner in it is still
// CONDITIONALLY_PROMOTED with at least one PENDING remedial row.
// Exposed to EnrollPro via GET /registrar/remedial/rollover-block and enforced
// inside SMART's own archive path (lib/rollover.ts).
// ---------------------------------------------------------------------------

export interface RolloverBlockStudent {
  lrn: string;
  name: string;
  grade: string;
  section: string;
  pendingSubjects: string[];
}

export interface RolloverBlockResult {
  blocked: boolean;
  count: number;
  students: RolloverBlockStudent[];
  /** Cycles carried to a later school year — reported, never blocking. */
  deferredCount: number;
  deferredStudents: RolloverBlockStudent[];
}

export async function getRemedialRolloverBlock(schoolYear?: string): Promise<RolloverBlockResult> {
  let effectiveSY = schoolYear;
  if (!effectiveSY) {
    const { getActiveSchoolYearLabel } = await import("./schoolYearResolver");
    effectiveSY = await getActiveSchoolYearLabel();
  }

  const load = async (status: "PENDING" | "DEFERRED"): Promise<RolloverBlockStudent[]> => {
    const enrollments = await prisma.enrollment.findMany({
      where: {
        schoolYear: effectiveSY,
        remedialClasses: { some: { status } },
      },
      include: {
        student: { select: { lrn: true, firstName: true, lastName: true, middleName: true } },
        section: { select: { gradeLevel: true, name: true } },
        remedialClasses: { where: { status }, select: { subjectName: true }, orderBy: { subjectName: "asc" } },
      },
      orderBy: { student: { lastName: "asc" } },
    });

    return enrollments.map((e) => ({
      lrn: e.student.lrn,
      name: `${e.student.lastName}, ${e.student.firstName}${e.student.middleName ? ` ${e.student.middleName}` : ""}`,
      grade: e.section.gradeLevel,
      section: e.section.name,
      pendingSubjects: e.remedialClasses.map((rc) => rc.subjectName),
    }));
  };

  const [students, deferredStudents] = await Promise.all([
    load(REMEDIAL_STATUS.PENDING),
    load(REMEDIAL_STATUS.DEFERRED),
  ]);

  return {
    blocked: students.length > 0,
    count: students.length,
    students,
    deferredCount: deferredStudents.length,
    deferredStudents,
  };
}

// ---------------------------------------------------------------------------
// Reconcile: remove orphaned PENDING remedial rows.
//
// Invariant: a never-conducted PENDING row may only be acted on while its
// enrollment is the live, CONDITIONALLY_PROMOTED one. Two orphan classes:
//  - enrollment is not CONDITIONALLY_PROMOTED (completeRemedial rejects it)
//  - enrollment is archived (year rolled over; the Pending tracker is
//    year-scoped, so the row can never be completed through the UI)
//
// Rows WITH remedial data entered are never auto-deleted; they are reported as
// needing registrar attention. COMPLETED rows are historical records and are
// never touched.
// ---------------------------------------------------------------------------

export interface ReconcileRemedialResult {
  schoolYear: string;
  enrollmentsScanned: number;
  rowsDeleted: number;
  /** Carry-forward rows retained because the learner re-enrolled later. */
  deferredRetained: number;
  needsAttention: Array<{ enrollmentId: string; lrn: string; reason: string }>;
}

export async function reconcileRemedialRows(opts?: {
  schoolYear?: string;
  actor?: { id: string; name: string; role: string };
}): Promise<ReconcileRemedialResult> {
  const schoolYear = opts?.schoolYear;

  const enrollments = await prisma.enrollment.findMany({
    where: {
      ...(schoolYear ? { schoolYear } : {}),
      remedialClasses: { some: { status: { in: [...OPEN_REMEDIAL_STATUSES] } } },
    },
    include: {
      student: {
        select: {
          lrn: true,
          // A learner who re-enrolled later owns a live carried cycle.
          enrollments: { select: { schoolYear: true }, orderBy: { schoolYear: "desc" }, take: 1 },
        },
      },
      remedialClasses: {
        where: { status: { in: [...OPEN_REMEDIAL_STATUSES] } },
        select: {
          id: true,
          subjectName: true,
          status: true,
          remedialMark: true,
          conductedFrom: true,
          conductedTo: true,
        },
      },
    },
    orderBy: [{ schoolYear: "asc" }, { student: { lastName: "asc" } }],
  });

  const result: ReconcileRemedialResult = {
    schoolYear: schoolYear ?? "ALL",
    enrollmentsScanned: enrollments.length,
    rowsDeleted: 0,
    deferredRetained: 0,
    needsAttention: [],
  };

  for (const enrollment of enrollments) {
    const latestYear = enrollment.student.enrollments[0]?.schoolYear ?? enrollment.schoolYear;
    const hasLaterEnrollment = latestYear > enrollment.schoolYear;

    const deferred = enrollment.remedialClasses.filter((rc) => rc.status === REMEDIAL_STATUS.DEFERRED);
    if (deferred.length > 0) {
      if (hasLaterEnrollment) {
        // Live carried cycle — the tracker owns it. Never touch it here.
        result.deferredRetained += deferred.length;
        continue;
      }
      result.needsAttention.push({
        enrollmentId: enrollment.id,
        lrn: enrollment.student.lrn,
        reason: `${deferred.length} carried (DEFERRED) row(s) with no later enrollment — registrar must complete or release: ${deferred.map((rc) => rc.subjectName).join(", ")}`,
      });
      continue;
    }

    const isActionable = !enrollment.isArchived && enrollment.promotionStatus === "CONDITIONALLY_PROMOTED";
    if (isActionable) continue;

    const pending = enrollment.remedialClasses.filter((rc) => rc.status === REMEDIAL_STATUS.PENDING);
    const untouched = pending.filter(
      (rc) => rc.remedialMark === null && rc.conductedFrom === null && rc.conductedTo === null,
    );
    const conducted = pending.filter(
      (rc) => rc.remedialMark !== null || rc.conductedFrom !== null || rc.conductedTo !== null,
    );

    if (conducted.length > 0) {
      result.needsAttention.push({
        enrollmentId: enrollment.id,
        lrn: enrollment.student.lrn,
        reason: `${conducted.length} PENDING row(s) with remedial data on a ${enrollment.promotionStatus ?? "status-less"} enrollment: ${conducted.map((rc) => rc.subjectName).join(", ")}`,
      });
    }

    if (untouched.length > 0) {
      const deleted = await prisma.remedialClass.deleteMany({
        where: { id: { in: untouched.map((rc) => rc.id) } },
      });
      result.rowsDeleted += deleted.count;
    }
  }

  const scopeLabel = schoolYear ? `SY ${schoolYear}` : "all school years";

  if (result.rowsDeleted > 0 || result.needsAttention.length > 0) {
    await createAuditLog(
      AuditAction.UPDATE,
      opts?.actor ?? { id: "system", name: "Remedial Reconcile", role: "SYSTEM" },
      "Remedial Reconcile",
      "RemedialClass",
      `Reconciled remedial rows for ${scopeLabel}: ${result.rowsDeleted} orphaned PENDING row(s) removed, ` +
      `${result.deferredRetained} carried row(s) retained, ${result.needsAttention.length} enrollment(s) need registrar attention.`,
      undefined,
      AuditSeverity.WARNING,
      undefined,
      result,
    );
  }

  logger.info(
    `[RemedialReconcile] ${scopeLabel}: scanned=${result.enrollmentsScanned}, deleted=${result.rowsDeleted}, attention=${result.needsAttention.length}`,
  );
  return result;
}
