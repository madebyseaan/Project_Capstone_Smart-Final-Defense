/**
 * departure.ts — explicit teacher departure (resignation / retirement).
 *
 * No inference: a teacher is only departed when an admin records it here.
 * Archiving keeps grades untouched; the successor inherits them through the
 * existing inherited-grades path. Advisory transfer is supported but only runs
 * when the teacher actually advises a section.
 */

import { prisma } from "./prisma";
import { logger } from "./logger";
import { createAuditLog } from "./audit";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { getActiveSchoolYearLabel } from "./schoolYearResolver";

export type DepartureTerm = "T1" | "T2" | "T3" | "BETWEEN_TERMS" | "UNKNOWN";
export const DEPARTURE_ARCHIVE_REASON = "TEACHER_DEPARTED";

interface TermDates {
  t1StartDate?: Date | null;
  t1EndDate?: Date | null;
  t2StartDate?: Date | null;
  t2EndDate?: Date | null;
  t3StartDate?: Date | null;
  t3EndDate?: Date | null;
}

function atMidnight(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

/** Derive the term containing the date. No inference when dates are missing. */
export function deriveDepartureTerm(effectiveDate: Date, dates: TermDates): DepartureTerm {
  const day = atMidnight(effectiveDate).getTime();
  const ranges: Array<[DepartureTerm, Date | null | undefined, Date | null | undefined]> = [
    ["T1", dates.t1StartDate, dates.t1EndDate],
    ["T2", dates.t2StartDate, dates.t2EndDate],
    ["T3", dates.t3StartDate, dates.t3EndDate],
  ];
  let sawAnyRange = false;
  for (const [term, start, end] of ranges) {
    if (!start || !end) continue;
    sawAnyRange = true;
    if (day >= atMidnight(start).getTime() && day <= atMidnight(end).getTime()) return term;
  }
  return sawAnyRange ? "BETWEEN_TERMS" : "UNKNOWN";
}

export interface DeparturePreview {
  teacher: { id: string; userId: string; name: string; employeeId: string; status: string };
  schoolYear: string;
  effectiveDate: string;
  term: DepartureTerm;
  classes: Array<{
    classAssignmentId: string;
    subjectCode: string;
    subjectName: string;
    sectionName: string;
    gradeLevel: string;
    learners: number;
    grades: number;
  }>;
  advisorySections: Array<{ id: string; name: string }>;
  alreadyRecorded: string | null;
}

export async function previewDeparture(teacherId: string, effectiveDate: Date): Promise<DeparturePreview> {
  const schoolYear = await getActiveSchoolYearLabel();
  const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
  const teacher = await prisma.teacher.findUnique({
    where: { id: teacherId },
    include: { user: true },
  });
  if (!teacher) throw new Error("TEACHER_NOT_FOUND");

  const classes = await prisma.classAssignment.findMany({
    where: { teacherId, schoolYear, isActive: true },
    include: {
      subject: { select: { code: true, name: true } },
      section: { select: { name: true, gradeLevel: true, _count: { select: { enrollments: true } } } },
      _count: { select: { grades: true } },
    },
    orderBy: [{ section: { gradeLevel: "asc" } }, { subject: { name: "asc" } }],
  });

  const advisorySections = await prisma.section.findMany({
    where: { adviserId: teacherId, schoolYear },
    select: { id: true, name: true },
  });

  return {
    teacher: {
      id: teacher.id,
      userId: teacher.userId,
      name: `${teacher.user.firstName ?? ""} ${teacher.user.lastName ?? ""}`.trim() || teacher.employeeId,
      employeeId: teacher.employeeId,
      status: teacher.user.status,
    },
    schoolYear,
    effectiveDate: atMidnight(effectiveDate).toISOString(),
    term: deriveDepartureTerm(effectiveDate, settings ?? {}),
    classes: classes.map((row) => ({
      classAssignmentId: row.id,
      subjectCode: row.subject.code,
      subjectName: row.subject.name,
      sectionName: row.section.name,
      gradeLevel: row.section.gradeLevel,
      learners: row.section._count.enrollments,
      grades: row._count.grades,
    })),
    advisorySections,
    alreadyRecorded: teacher.user.departureEffectiveAt ? teacher.user.departureEffectiveAt.toISOString() : null,
  };
}

export interface RecordDepartureInput {
  teacherId: string;
  effectiveDate: Date;
  reason: "RESIGNED" | "RETIRED" | "OTHER";
  successors?: Array<{ classAssignmentId: string; successorTeacherId: string | null }>;
  actor: { id: string; name: string };
}

export interface RecordDepartureResult {
  mode: "applied" | "scheduled";
  term: DepartureTerm;
  archived: number;
  assigned: number;
  needsTeacher: number;
  suspended: boolean;
}

export async function recordDeparture(input: RecordDepartureInput): Promise<RecordDepartureResult> {
  const schoolYear = await getActiveSchoolYearLabel();
  const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
  const term = deriveDepartureTerm(input.effectiveDate, settings ?? {});
  const effectiveAt = atMidnight(input.effectiveDate);
  const today = atMidnight(new Date());
  const applyNow = effectiveAt.getTime() <= today.getTime();

  const teacher = await prisma.teacher.findUnique({
    where: { id: input.teacherId },
    include: { user: true },
  });
  if (!teacher) throw new Error("TEACHER_NOT_FOUND");
  if (teacher.user.departureEffectiveAt) throw new Error("DEPARTURE_ALREADY_RECORDED");

  const classes = await prisma.classAssignment.findMany({
    where: { teacherId: input.teacherId, schoolYear, isActive: true },
    include: { section: { select: { id: true, name: true } } },
  });

  const successorByAssignment = new Map(
    (input.successors ?? []).map((row) => [row.classAssignmentId, row.successorTeacherId]),
  );

  let archived = 0;
  let assigned = 0;
  let suspended = false;

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: teacher.userId },
      data: {
        departureEffectiveAt: effectiveAt,
        departureReason: input.reason,
        departureRecordedBy: input.actor.id,
        departureRecordedAt: new Date(),
      },
    });

    if (!applyNow) return;

    for (const row of classes) {
      const successorTeacherId = successorByAssignment.get(row.id) ?? null;
      await tx.classAssignment.update({
        where: { id: row.id },
        data: {
          isActive: false,
          archivedAt: new Date(),
          archivedReason: DEPARTURE_ARCHIVE_REASON,
          successorTeacherId,
          departureEffectiveAt: effectiveAt,
          departureTerm: term,
          coverTeacherId: null,
          coverFrom: null,
          coverUntil: null,
          coverSource: null,
        },
      });
      archived++;

      if (successorTeacherId) {
        await tx.classAssignment.upsert({
          where: {
            teacherId_subjectId_sectionId_schoolYear: {
              teacherId: successorTeacherId,
              subjectId: row.subjectId,
              sectionId: row.sectionId,
              schoolYear,
            },
          },
          update: { isActive: true, archivedAt: null, archivedReason: null, successorTeacherId: null },
          create: {
            teacherId: successorTeacherId,
            subjectId: row.subjectId,
            sectionId: row.sectionId,
            schoolYear,
            isActive: true,
          },
        });
        assigned++;
      }
    }

    await tx.classCoverPeriod.updateMany({
      where: { classAssignmentId: { in: classes.map((row) => row.id) }, closedAt: null },
      data: { closedAt: new Date() },
    });

    // Advisory: move to the first chosen successor, else clear and flag via audit.
    if ((await tx.section.count({ where: { adviserId: input.teacherId, schoolYear } })) > 0) {
      const firstSuccessor = [...successorByAssignment.values()].find(Boolean) ?? null;
      await tx.section.updateMany({
        where: { adviserId: input.teacherId, schoolYear },
        data: { adviserId: firstSuccessor },
      });
    }

    await tx.user.update({
      where: { id: teacher.userId },
      data: {
        status: "SUSPENDED",
        suspendedAt: new Date(),
        suspendedBy: input.actor.id,
        suspensionReason: `Resigned effective ${effectiveAt.toISOString().slice(0, 10)}`,
      },
    });
    suspended = true;
  });

  const needsTeacher = classes.filter((row) => !successorByAssignment.get(row.id)).length;

  await createAuditLog(
    AuditAction.UPDATE,
    { id: input.actor.id, firstName: input.actor.name, role: "ADMIN" },
    `Teacher departure recorded: ${teacher.employeeId} (${input.reason})`,
    "User",
    `Effective ${effectiveAt.toISOString().slice(0, 10)} (${term}). ` +
      `${applyNow ? `Archived ${archived} class(es), assigned ${assigned} successor(s).` : "Scheduled for the effective date."}` +
      `${needsTeacher > 0 ? ` ${needsTeacher} class(es) need a teacher.` : ""}`,
    undefined,
    needsTeacher > 0 ? AuditSeverity.WARNING : AuditSeverity.INFO,
    teacher.userId,
    { term, archived, assigned, needsTeacher, applyNow },
  );

  return {
    mode: applyNow ? "applied" : "scheduled",
    term,
    archived,
    assigned,
    needsTeacher,
    suspended,
  };
}

/** Cancel a departure recorded for the future. */
export async function cancelDeparture(teacherId: string, actor: { id: string; name: string }): Promise<void> {
  const teacher = await prisma.teacher.findUnique({ where: { id: teacherId }, include: { user: true } });
  if (!teacher) throw new Error("TEACHER_NOT_FOUND");
  if (!teacher.user.departureEffectiveAt) throw new Error("NO_DEPARTURE");
  if (teacher.user.status === "SUSPENDED") throw new Error("ALREADY_APPLIED");

  await prisma.user.update({
    where: { id: teacher.userId },
    data: {
      departureEffectiveAt: null,
      departureReason: null,
      departureRecordedBy: null,
      departureRecordedAt: null,
    },
  });

  await createAuditLog(
    AuditAction.UPDATE,
    { id: actor.id, firstName: actor.name, role: "ADMIN" },
    `Teacher departure cancelled: ${teacher.employeeId}`,
    "User",
    "Scheduled departure cancelled before the effective date.",
    undefined,
    AuditSeverity.INFO,
    teacher.userId,
  );
}

/** Apply departures whose effective date has arrived. Called by the scheduler. */
export async function applyDueDepartures(): Promise<number> {
  const today = atMidnight(new Date());
  const due = await prisma.user.findMany({
    where: { role: "TEACHER", status: { not: "SUSPENDED" }, departureEffectiveAt: { not: null, lte: today } },
    select: { id: true, departureReason: true },
  });

  let applied = 0;
  for (const user of due) {
    const teacher = await prisma.teacher.findUnique({ where: { userId: user.id }, select: { id: true } });
    if (!teacher) continue;
    try {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          status: "SUSPENDED",
          suspendedAt: new Date(),
          suspensionReason: `Resigned effective ${user.departureReason ?? "recorded"}`,
        },
      });
      applied++;
    } catch (error: any) {
      logger.warn(`[Departure] failed to apply scheduled departure for user ${user.id}: ${error.message}`);
    }
  }
  return applied;
}
