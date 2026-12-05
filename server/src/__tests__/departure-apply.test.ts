/**
 * departure-apply.test.ts — SCHEDULED stores, due date applies.
 *
 * Runs on the *_test DB only. Proves the ATLAS contract end to end:
 * a future departure must not suspend anyone or touch the class, and the
 * scheduler applies the same event (with its stored successor) on the date.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { recordDeparture, applyDueDepartures } from "../lib/departure";
import { removeStaleTeacherSchedules } from "../lib/atlasScheduleSync";
import { getActiveSchoolYearLabel } from "../lib/schoolYearResolver";

const SUFFIX = Date.now();
const ACTOR = { id: "test-runner", name: "Test Runner" };

let schoolYear = "";
let departingUserId = "";
let departingTeacherId = "";
let successorUserId = "";
let successorTeacherId = "";
let subjectId = "";
let sectionId = "";
let assignmentId = "";

function dayFromNow(days: number): Date {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + days);
  return date;
}

beforeAll(async () => {
  schoolYear = await getActiveSchoolYearLabel();

  const departingUser = await prisma.user.create({
    data: { username: `dep-leaver-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  departingUserId = departingUser.id;
  const departingTeacher = await prisma.teacher.create({
    data: { userId: departingUser.id, employeeId: `EMP-DEP-${SUFFIX}` },
  });
  departingTeacherId = departingTeacher.id;

  const successorUser = await prisma.user.create({
    data: { username: `dep-receiver-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  successorUserId = successorUser.id;
  const successorTeacher = await prisma.teacher.create({
    data: { userId: successorUser.id, employeeId: `EMP-RCV-${SUFFIX}` },
  });
  successorTeacherId = successorTeacher.id;

  const subject = await prisma.subject.create({
    data: { code: `DEP-${SUFFIX}`, name: "Departure Test Subject", type: "CORE" },
  });
  subjectId = subject.id;

  const section = await prisma.section.create({
    data: {
      name: `DEP-SEC-${SUFFIX}`,
      gradeLevel: "GRADE_7",
      schoolYear,
      status: "ACTIVE",
      adviserId: departingTeacherId,
    },
  });
  sectionId = section.id;

  const assignment = await prisma.classAssignment.create({
    data: {
      teacherId: departingTeacherId,
      subjectId,
      sectionId,
      schoolYear,
      isActive: true,
      aimsCourseId: "aims-dep-test",
    },
  });
  assignmentId = assignment.id;
});

afterAll(async () => {
  await prisma.classAssignment
    .deleteMany({ where: { teacherId: { in: [departingTeacherId, successorTeacherId] } } })
    .catch(() => {});
  await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
  await prisma.auditLog
    .deleteMany({ where: { userId: { in: [departingUserId, successorUserId] } } })
    .catch(() => {});
  await prisma.teacher
    .deleteMany({ where: { id: { in: [departingTeacherId, successorTeacherId] } } })
    .catch(() => {});
  await prisma.user
    .deleteMany({ where: { id: { in: [departingUserId, successorUserId] } } })
    .catch(() => {});
});

describe("teacher departure lifecycle", () => {
  it("stores a SCHEDULED departure without touching the class or the account", async () => {
    const result = await recordDeparture({
      teacherId: departingTeacherId,
      effectiveDate: dayFromNow(14),
      reason: "RESIGNED",
      state: "SCHEDULED",
      source: "ATLAS",
      successors: [{ classAssignmentId: assignmentId, successorTeacherId }],
      actor: ACTOR,
    });

    expect(result.mode).toBe("scheduled");
    expect(result.archived).toBe(0);
    expect(result.suspended).toBe(false);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: departingUserId } });
    expect(user.status).toBe("ACTIVE");
    expect(user.departureState).toBe("SCHEDULED");
    expect(user.departureSource).toBe("ATLAS");
    expect(user.departureEffectiveAt?.toISOString().slice(0, 10)).toBe(dayFromNow(14).toISOString().slice(0, 10));
    expect(Array.isArray(user.departureSuccessors)).toBe(true);

    const assignment = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(assignment.isActive).toBe(true);
    expect(assignment.archivedReason).toBeNull();
  });

  it("rejects a second departure for the same teacher", async () => {
    await expect(
      recordDeparture({
        teacherId: departingTeacherId,
        effectiveDate: dayFromNow(20),
        reason: "LEFT",
        state: "ACTIVE",
        source: "ATLAS",
        actor: ACTOR,
      }),
    ).rejects.toThrow("DEPARTURE_ALREADY_RECORDED");
  });

  it("applies the stored departure once its date arrives", async () => {
    // Backdate the stored intent so the scheduler considers it due.
    await prisma.user.update({
      where: { id: departingUserId },
      data: { departureEffectiveAt: dayFromNow(-1) },
    });

    const applied = await applyDueDepartures();
    expect(applied).toBeGreaterThanOrEqual(1);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: departingUserId } });
    expect(user.status).toBe("SUSPENDED");
    expect(user.departureState).toBe("ACTIVE");

    const archived = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(archived.isActive).toBe(false);
    expect(archived.archivedReason).toBe("TEACHER_DEPARTED");
    expect(archived.successorTeacherId).toBe(successorTeacherId);
    expect(archived.departureTerm).not.toBeNull();
    expect(archived.aimsCourseId).toBeNull();

    const inherited = await prisma.classAssignment.findUnique({
      where: {
        teacherId_subjectId_sectionId_schoolYear: {
          teacherId: successorTeacherId,
          subjectId,
          sectionId,
          schoolYear,
        },
      },
    });
    expect(inherited?.isActive).toBe(true);
    expect(inherited?.aimsCourseId).toBe("aims-dep-test");

    // The advisory moves with the class, records who handed it over, and leaves
    // exactly one ADVISORY_ROLE row for the successor.
    const section = await prisma.section.findUniqueOrThrow({ where: { id: sectionId } });
    expect(section.adviserId).toBe(successorTeacherId);
    expect(section.adviserInheritedFromEmployeeId).toBe(`EMP-DEP-${SUFFIX}`);
    expect(section.adviserInheritedAt).not.toBeNull();

    const advisoryRows = await prisma.workloadEntry.findMany({
      where: { sectionId, schoolYear, type: "ADVISORY_ROLE" },
      select: { teacherId: true },
    });
    expect(advisoryRows).toHaveLength(1);
    expect(advisoryRows[0].teacherId).toBe(successorTeacherId);
  });

  it("removes a departed teacher's schedule but keeps a scheduled one", async () => {
    // The departed teacher (status ACTIVE, suspended) still had rows for later terms.
    await prisma.scheduleEntry.create({
      data: {
        teacherId: departingTeacherId,
        subjectId,
        sectionId,
        schoolYear,
        termIndex: 2,
        day: "MONDAY",
        startTime: "10:00",
        endTime: "10:45",
      },
    });

    // A future-dated departure is still teaching; their schedule must survive.
    const future = dayFromNow(21);
    await prisma.user.update({
      where: { id: successorUserId },
      data: {
        departureEffectiveAt: future,
        departureReason: "LEFT",
        departureState: "SCHEDULED",
        departureSource: "ATLAS",
      },
    });
    await prisma.scheduleEntry.create({
      data: {
        teacherId: successorTeacherId,
        subjectId,
        sectionId,
        schoolYear,
        termIndex: 3,
        day: "TUESDAY",
        startTime: "10:00",
        endTime: "10:45",
      },
    });

    await removeStaleTeacherSchedules(schoolYear);

    // A teacher who owns nothing (stale archive, reassignment) must not stay on the
    // timetable, even if ATLAS still publishes their rows.
    const noLoadUser = await prisma.user.create({
      data: { username: `dep-noload-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
    });
    const noLoadTeacher = await prisma.teacher.create({
      data: { userId: noLoadUser.id, employeeId: `EMP-NOLOAD-${SUFFIX}` },
    });
    try {
      await prisma.scheduleEntry.create({
        data: {
          teacherId: noLoadTeacher.id,
          subjectId,
          sectionId,
          schoolYear,
          termIndex: 1,
          day: "WEDNESDAY",
          startTime: "10:00",
          endTime: "10:45",
        },
      });

      await removeStaleTeacherSchedules(schoolYear);

      const departedRows = await prisma.scheduleEntry.count({
        where: { teacherId: departingTeacherId, schoolYear },
      });
      const scheduledRows = await prisma.scheduleEntry.count({
        where: { teacherId: successorTeacherId, schoolYear },
      });
      const noLoadRows = await prisma.scheduleEntry.count({
        where: { teacherId: noLoadTeacher.id, schoolYear },
      });

      expect(departedRows).toBe(0);
      expect(scheduledRows).toBe(1);
      expect(noLoadRows).toBe(0);
    } finally {
      await prisma.teacher.delete({ where: { id: noLoadTeacher.id } }).catch(() => {});
      await prisma.user.delete({ where: { id: noLoadUser.id } }).catch(() => {});
    }
  });
});
