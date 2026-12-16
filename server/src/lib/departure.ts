/**
 * departure.ts — explicit teacher departure (resignation / other departure).
 *
 * No inference: a teacher is only departed when an explicit event says so —
 * an ATLAS `departures[]` entry or an admin recording it here. A teacher simply
 * missing from a feed is "missing from feed", never "resigned".
 *
 * Archiving keeps grades untouched; the successor inherits them through the
 * existing inherited-grades path. Advisory transfer is supported but only runs
 * when the teacher actually advises a section.
 *
 * SCHEDULED means "store the date"; ACTIVE (or a due date) means "apply now".
 * A scheduled departure must not suspend the account before its date.
 */

import { prisma } from "./prisma";
import { logger } from "./logger";
import { createAuditLog } from "./audit";
import { AuditAction, AuditSeverity, Prisma } from "@prisma/client";
import { getActiveSchoolYearLabel } from "./schoolYearResolver";
import { syncAdvisoryWorkloadEntry } from "./workload";
import { adviserDisplayName } from "./adviserInheritance";
import {
  shouldApplyDeparture,
  shouldEnrichDepartureReason,
  type DepartureReason,
  type DepartureSource,
  type DepartureState,
} from "./atlasDepartures";

export type { DepartureReason, DepartureSource, DepartureState } from "./atlasDepartures";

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

/** Human label for a stored departure reason. Unknown values fall back to "Departed". */
export function reasonLabel(reason: DepartureReason | string | null | undefined): string {
  const value = String(reason ?? "").toUpperCase();
  if (value === "RETIRED") return "Retired";
  if (value === "RETIRED_OR_RESIGNED") return "Retired / Resigned";
  if (value === "RESIGNED") return "Resigned";
  if (value === "DECEASED") return "Deceased";
  if (value === "TRANSFERRED") return "Transferred";
  if (value === "LEFT") return "Left";
  if (value === "OTHER") return "Other";
  return "Departed";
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
  reason: DepartureReason;
  /** ATLAS sends ACTIVE/SCHEDULED; admin leaves it unset and the date decides. */
  state?: DepartureState;
  source?: DepartureSource;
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

interface ApplyInput {
  teacherId: string;
  teacherUserId: string;
  schoolYear: string;
  effectiveAt: Date;
  term: DepartureTerm;
  reason: DepartureReason | string | null;
  successorByAssignment: Map<string, string | null>;
  actorId: string;
}

interface ApplyResult {
  archived: number;
  assigned: number;
  needsTeacher: number;
}

/**
 * Archive the teaching load, hand the classes over, close cover periods, move
 * the advisory and suspend the account. Runs inside the caller's transaction so
 * a half-applied departure is impossible.
 */
async function applyConsequences(tx: Prisma.TransactionClient, input: ApplyInput): Promise<ApplyResult> {
  const classes = await tx.classAssignment.findMany({
    where: { teacherId: input.teacherId, schoolYear: input.schoolYear, isActive: true },
    select: { id: true, subjectId: true, sectionId: true, aimsCourseId: true },
  });

  let archived = 0;
  let assigned = 0;

  for (const row of classes) {
    const successorTeacherId = input.successorByAssignment.get(row.id) ?? null;
    await tx.classAssignment.update({
      where: { id: row.id },
      data: {
        isActive: false,
        archivedAt: new Date(),
        archivedReason: DEPARTURE_ARCHIVE_REASON,
        successorTeacherId,
        departureEffectiveAt: input.effectiveAt,
        departureTerm: input.term,
        // The AIMS course follows the class, not the teacher. Move the link to
        // the successor below and clear it here so the sync does not double-pull.
        // If there is no successor yet, keep the link on this archived row so it
        // can be recovered when a teacher is assigned.
        ...(successorTeacherId ? { aimsCourseId: null } : {}),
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
            schoolYear: input.schoolYear,
          },
        },
        update: {
          isActive: true,
          archivedAt: null,
          archivedReason: null,
          successorTeacherId: null,
          ...(row.aimsCourseId ? { aimsCourseId: row.aimsCourseId } : {}),
        },
        create: {
          teacherId: successorTeacherId,
          subjectId: row.subjectId,
          sectionId: row.sectionId,
          schoolYear: input.schoolYear,
          isActive: true,
          aimsCourseId: row.aimsCourseId,
        },
      });
      assigned++;
    }
  }

  await tx.classCoverPeriod.updateMany({
    where: { classAssignmentId: { in: classes.map((row) => row.id) }, closedAt: null },
    data: { closedAt: new Date() },
  });

  // A departed teacher has no timetable. Their rows must not linger into later
  // terms while ATLAS catches up.
  await tx.scheduleEntry.deleteMany({
    where: { teacherId: input.teacherId, schoolYear: input.schoolYear },
  });

  // Advisory: move to the first chosen successor, else clear it (audited).
  // Record the hand-over so the new adviser's page can say who it came from.
  const advisorySections = await tx.section.findMany({
    where: { adviserId: input.teacherId, schoolYear: input.schoolYear },
    select: { id: true },
  });

  if (advisorySections.length > 0) {
    const firstSuccessor =
      [...input.successorByAssignment.values()].find((value): value is string => Boolean(value)) ?? null;
    const departingTeacher = await tx.teacher.findUnique({
      where: { id: input.teacherId },
      select: {
        employeeId: true,
        user: { select: { firstName: true, lastName: true } },
      },
    });
    const inheritedFromName = departingTeacher
      ? adviserDisplayName({
          employeeId: departingTeacher.employeeId,
          firstName: departingTeacher.user.firstName,
          lastName: departingTeacher.user.lastName,
        })
      : null;
    const inheritedFromEmployeeId = departingTeacher?.employeeId ?? null;

    await tx.section.updateMany({
      where: { adviserId: input.teacherId, schoolYear: input.schoolYear },
      data: {
        adviserId: firstSuccessor,
        adviserInheritedFromName: inheritedFromName,
        adviserInheritedFromEmployeeId: inheritedFromEmployeeId,
        adviserInheritedAt: firstSuccessor ? input.effectiveAt : null,
      },
    });

    for (const section of advisorySections) {
      await syncAdvisoryWorkloadEntry({
        teacherId: firstSuccessor,
        sectionId: section.id,
        schoolYear: input.schoolYear,
        tx,
      });
    }
  }

  await tx.user.update({
    where: { id: input.teacherUserId },
    data: {
      status: "SUSPENDED",
      suspendedAt: new Date(),
      suspendedBy: input.actorId,
      suspensionReason: `${reasonLabel(input.reason)} effective ${input.effectiveAt.toISOString().slice(0, 10)}`,
      departureState: "ACTIVE",
    },
  });

  return {
    archived,
    assigned,
    needsTeacher: classes.filter((row) => !input.successorByAssignment.get(row.id)).length,
  };
}

export async function recordDeparture(input: RecordDepartureInput): Promise<RecordDepartureResult> {
  const schoolYear = await getActiveSchoolYearLabel();
  const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
  const term = deriveDepartureTerm(input.effectiveDate, settings ?? {});
  const effectiveAt = atMidnight(input.effectiveDate);
  const applyNow = shouldApplyDeparture(input.state, effectiveAt, new Date());
  const source: DepartureSource = input.source ?? "ADMIN";

  const teacher = await prisma.teacher.findUnique({
    where: { id: input.teacherId },
    include: { user: true },
  });
  if (!teacher) throw new Error("TEACHER_NOT_FOUND");
  if (teacher.user.departureEffectiveAt) throw new Error("DEPARTURE_ALREADY_RECORDED");

  const successorByAssignment = new Map(
    (input.successors ?? []).map((row) => [row.classAssignmentId, row.successorTeacherId]),
  );
  const successorsJson = [...successorByAssignment.entries()].map(([classAssignmentId, successorTeacherId]) => ({
    classAssignmentId,
    successorTeacherId,
  }));

  let counts: ApplyResult = { archived: 0, assigned: 0, needsTeacher: 0 };

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: teacher.userId },
      data: {
        departureEffectiveAt: effectiveAt,
        departureReason: input.reason,
        departureRecordedBy: input.actor.id,
        departureRecordedAt: new Date(),
        departureState: applyNow ? "ACTIVE" : "SCHEDULED",
        departureSource: source,
        departureSuccessors: successorsJson,
      },
    });

    if (!applyNow) return;

    counts = await applyConsequences(tx, {
      teacherId: teacher.id,
      teacherUserId: teacher.userId,
      schoolYear,
      effectiveAt,
      term,
      reason: input.reason,
      successorByAssignment,
      actorId: input.actor.id,
    });
  });

  await createAuditLog(
    AuditAction.UPDATE,
    { id: input.actor.id, firstName: input.actor.name, role: "ADMIN" },
    `Teacher departure recorded: ${teacher.employeeId} (${input.reason}, ${source})`,
    "User",
    `Effective ${effectiveAt.toISOString().slice(0, 10)} (${term}). ` +
      `${applyNow ? `Archived ${counts.archived} class(es), assigned ${counts.assigned} successor(s).` : "Scheduled for the effective date."}` +
      `${counts.needsTeacher > 0 ? ` ${counts.needsTeacher} class(es) need a teacher.` : ""}`,
    undefined,
    counts.needsTeacher > 0 ? AuditSeverity.WARNING : AuditSeverity.INFO,
    teacher.userId,
    { term, source, state: applyNow ? "ACTIVE" : "SCHEDULED", ...counts, applyNow },
  );

  return {
    mode: applyNow ? "applied" : "scheduled",
    term,
    archived: counts.archived,
    assigned: counts.assigned,
    needsTeacher: counts.needsTeacher,
    suspended: applyNow,
  };
}

export interface EnrichRecordedDepartureInput {
  userId: string;
  reason: DepartureReason;
  employeeId?: string | null;
}

export interface EnrichRecordedDepartureResult {
  enriched: boolean;
  previousReason: string | null;
}

/**
 * FIX-07a2: enrich an already-recorded ATLAS departure reason without touching
 * dates, status, suspension, classes, successors or login state. Writes one
 * WARNING audit row per actual change and nothing when the stored reason is
 * already as specific or more specific.
 */
export async function enrichRecordedDepartureReason(
  input: EnrichRecordedDepartureInput,
): Promise<EnrichRecordedDepartureResult> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      departureReason: true,
      departureEffectiveAt: true,
      teacher: { select: { employeeId: true } },
    },
  });
  if (!user || !user.departureEffectiveAt) {
    return { enriched: false, previousReason: user?.departureReason ?? null };
  }

  const previousReason = user.departureReason;
  if (!shouldEnrichDepartureReason(previousReason, input.reason)) {
    return { enriched: false, previousReason };
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      departureReason: input.reason,
      departureSource: "ATLAS",
    },
  });

  const employeeId = input.employeeId ?? user.teacher?.employeeId ?? user.id;
  const previousLabel = previousReason && previousReason.trim() ? previousReason : "none";
  await createAuditLog(
    AuditAction.UPDATE,
    { id: "atlas-sync", name: "ATLAS", role: "SYSTEM" },
    `Teacher departure reason enriched by ATLAS: ${employeeId} (${previousLabel} → ${input.reason})`,
    "User",
    `Updated departureReason ${previousLabel} → ${input.reason}; dates, state, classes and login unchanged.`,
    undefined,
    AuditSeverity.WARNING,
    user.id,
    {
      previousReason,
      newReason: input.reason,
      source: "ATLAS",
    },
  );

  logger.info(
    `[Departure] Enriched recorded departure reason for ${employeeId}: ${previousLabel} → ${input.reason}`,
  );

  return { enriched: true, previousReason };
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
      departureState: null,
      departureSource: null,
      departureSuccessors: Prisma.DbNull,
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

/**
 * Reactivate a teacher who returned with the same employeeId (rehire).
 *
 * D4 (2026-12-06): a rehire keeps the same employeeId, so SMART keeps the same
 * Teacher row and must clear the prior departure. Only a recorded departure is
 * cleared — a manual suspension without departure metadata is left alone.
 * Classes stay archived until ownership is explicitly restored.
 */
export async function reactivateUserAfterRehire(input: {
  userId: string;
  source: Extract<DepartureSource, "ENROLLPRO" | "ATLAS">;
  actor: { id: string | null; name: string };
}): Promise<{ reactivated: boolean; hadDeparture: boolean }> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      status: true,
      departureEffectiveAt: true,
      teacher: { select: { id: true, employeeId: true } },
    },
  });

  if (!user?.departureEffectiveAt) return { reactivated: false, hadDeparture: false };

  await prisma.user.update({
    where: { id: user.id },
    data: {
      status: "ACTIVE",
      suspendedAt: null,
      suspendedBy: null,
      suspensionReason: null,
      departureEffectiveAt: null,
      departureReason: null,
      departureRecordedBy: null,
      departureRecordedAt: null,
      departureState: null,
      departureSource: null,
      departureSuccessors: Prisma.DbNull,
    },
  });

  await createAuditLog(
    AuditAction.UPDATE,
    { id: input.actor.id, firstName: input.actor.name, role: "SYSTEM" },
    "Teacher",
    "Teacher",
    `Teacher rehire reactivated: ${user.teacher?.employeeId ?? user.id}. ` +
      `Prior departure ${user.departureEffectiveAt.toISOString().slice(0, 10)} cleared; ` +
      `classes remain archived until reassigned.`,
    undefined,
    AuditSeverity.INFO,
    user.teacher?.id ?? user.id,
  );

  logger.info(
    `[Departure] Rehire reactivated userId=${user.id} source=${input.source} ` +
      `(prior departure ${user.departureEffectiveAt.toISOString().slice(0, 10)})`,
  );

  return { reactivated: true, hadDeparture: true };
}

/**
 * Apply departures whose effective date has arrived. Called by the scheduler.
 * Uses the successors stored when the departure was scheduled.
 */
export async function applyDueDepartures(): Promise<number> {
  const today = atMidnight(new Date());
  const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
  const schoolYear = await getActiveSchoolYearLabel();
  const due = await prisma.user.findMany({
    where: {
      role: "TEACHER",
      status: { not: "SUSPENDED" },
      departureEffectiveAt: { not: null, lte: today },
    },
    select: {
      id: true,
      departureReason: true,
      departureEffectiveAt: true,
      departureSuccessors: true,
      teacher: { select: { id: true, employeeId: true } },
    },
  });

  let applied = 0;
  for (const user of due) {
    if (!user.teacher || !user.departureEffectiveAt) continue;
    const stored = Array.isArray(user.departureSuccessors) ? user.departureSuccessors : [];
    const successorByAssignment = new Map<string, string | null>(
      stored
        .filter((row: any) => row && typeof row.classAssignmentId === "string")
        .map((row: any) => [row.classAssignmentId, row.successorTeacherId ?? null]),
    );
    const term = deriveDepartureTerm(user.departureEffectiveAt, settings ?? {});

    try {
      const counts = await prisma.$transaction((tx) =>
        applyConsequences(tx, {
          teacherId: user.teacher!.id,
          teacherUserId: user.id,
          schoolYear,
          effectiveAt: user.departureEffectiveAt!,
          term,
          reason: user.departureReason,
          successorByAssignment,
          actorId: "atlas-sync",
        }),
      );

      await createAuditLog(
        AuditAction.UPDATE,
        { id: null, role: "SYSTEM", firstName: "Scheduler", lastName: "Departure" },
        `Teacher departure applied: ${user.teacher.employeeId} (${user.departureReason ?? "OTHER"})`,
        "User",
        `Effective ${user.departureEffectiveAt.toISOString().slice(0, 10)} (${term}). ` +
          `Archived ${counts.archived} class(es), assigned ${counts.assigned} successor(s).` +
          `${counts.needsTeacher > 0 ? ` ${counts.needsTeacher} class(es) need a teacher.` : ""}`,
        undefined,
        counts.needsTeacher > 0 ? AuditSeverity.WARNING : AuditSeverity.INFO,
        user.id,
        { term, ...counts },
      );
      applied++;
    } catch (error: any) {
      logger.warn(`[Departure] failed to apply scheduled departure for user ${user.id}: ${error.message}`);
    }
  }
  return applied;
}
