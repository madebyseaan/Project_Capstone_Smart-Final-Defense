/**
 * rollover-remedial-guard.test.ts — G2 permanent regression test.
 *
 * Drives the real archive path (archiveSchoolYear → archiveYearInTx) and
 * asserts the remedial rollover guard from ENROLLPRO_REMEDIAL_CONTRACT.md:
 * a year cannot be archived while a CONDITIONALLY_PROMOTED learner still has a
 * PENDING remedial row. Removing the guard makes the first half of this test
 * fail (the archive would succeed).
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { archiveSchoolYear } from "../lib/rollover";

const YEAR = "2097-2098";
const SUFFIX = `${Date.now()}`;

const ids = {
  userIds: [] as string[],
  teacherId: "",
  studentId: "",
  sectionId: "",
  enrollmentId: "",
  remedialId: "",
  schoolYearId: "",
};

const START = new Date("2097-08-25T00:00:00.000Z");
const END = new Date("2098-06-20T00:00:00.000Z");

beforeAll(async () => {
  const year = await prisma.schoolYear.create({
    data: {
      label: YEAR,
      externalId: 909797,
      status: "ACTIVE",
      startDate: START,
      endDate: END,
    },
  });
  ids.schoolYearId = year.id;

  const teacherUser = await prisma.user.create({
    data: { username: `guard-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  ids.userIds.push(teacherUser.id);

  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-GUARD-${SUFFIX}` },
  });
  ids.teacherId = teacher.id;

  const student = await prisma.student.create({
    data: { lrn: `GUARD${SUFFIX}`.slice(0, 20), firstName: "Guard", lastName: "Learner" },
  });
  ids.studentId = student.id;

  const section = await prisma.section.create({
    data: { name: `GUARD-${SUFFIX}`, gradeLevel: "GRADE_8", schoolYear: YEAR, status: "ACTIVE" },
  });
  ids.sectionId = section.id;

  const enrollment = await prisma.enrollment.create({
    data: {
      studentId: student.id,
      sectionId: section.id,
      schoolYear: YEAR,
      status: "ENROLLED",
      promotionStatus: "CONDITIONALLY_PROMOTED",
    },
  });
  ids.enrollmentId = enrollment.id;

  const remedial = await prisma.remedialClass.create({
    data: {
      enrollmentId: enrollment.id,
      schoolYear: YEAR,
      gradeLevel: "GRADE_8",
      subjectCode: "GUARD-SUBJECT",
      subjectName: "Guard Subject",
      originalGrade: 70,
      status: "PENDING",
    },
  });
  ids.remedialId = remedial.id;
});

afterAll(async () => {
  await prisma.remedialClass.deleteMany({ where: { id: ids.remedialId } }).catch(() => {});
  await prisma.enrollment.deleteMany({ where: { id: ids.enrollmentId } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: ids.sectionId } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: ids.studentId } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: ids.teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: ids.userIds } } }).catch(() => {});
  // Cascades TeacherYearArchive / YearGradeLock / TermGradeLock.
  await prisma.schoolYear.deleteMany({ where: { id: ids.schoolYearId } }).catch(() => {});
});

describe("rollover remedial guard", () => {
  it("refuses to archive a year with a CP learner who has a PENDING remedial row", async () => {
    const result = await archiveSchoolYear({
      schoolYearId: ids.schoolYearId,
      yearLabel: YEAR,
      actor: { id: "test", name: "Rollover Test" },
      reason: "test archive",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/pending remedial/i);

    const year = await prisma.schoolYear.findUnique({ where: { id: ids.schoolYearId } });
    expect(year?.status).toBe("ACTIVE");

    const enrollment = await prisma.enrollment.findUnique({ where: { id: ids.enrollmentId } });
    expect(enrollment?.isArchived).toBe(false);

    const lock = await prisma.yearGradeLock.findUnique({ where: { schoolYearId: ids.schoolYearId } });
    expect(lock?.isLocked ?? false).toBe(false);
  });

  it("archives cleanly once the remedial row is no longer PENDING, preserving dates", async () => {
    await prisma.remedialClass.update({ where: { id: ids.remedialId }, data: { status: "COMPLETED" } });

    const result = await archiveSchoolYear({
      schoolYearId: ids.schoolYearId,
      yearLabel: YEAR,
      actor: { id: "test", name: "Rollover Test" },
      reason: "test archive",
    });

    expect(result.ok).toBe(true);

    const year = await prisma.schoolYear.findUnique({ where: { id: ids.schoolYearId } });
    expect(year?.status).toBe("ARCHIVED");
    expect(year?.startDate?.toISOString()).toBe(START.toISOString());
    expect(year?.endDate?.toISOString()).toBe(END.toISOString());

    const enrollment = await prisma.enrollment.findUnique({ where: { id: ids.enrollmentId } });
    expect(enrollment?.isArchived).toBe(true);

    const section = await prisma.section.findUnique({ where: { id: ids.sectionId } });
    expect(section?.status).toBe("COMPLETED");

    const lock = await prisma.yearGradeLock.findUnique({ where: { schoolYearId: ids.schoolYearId } });
    expect(lock?.isLocked).toBe(true);
  });
});
