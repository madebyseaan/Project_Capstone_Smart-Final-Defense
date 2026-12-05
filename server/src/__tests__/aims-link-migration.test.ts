/**
 * aims-link-migration.test.ts — the AIMS course follows the class.
 *
 * A teacher reassignment must hand `aimsCourseId` from the archived assignment
 * to the active successor, otherwise score import stops for the new teacher.
 * Uses an isolated school-year string so it never scans real data.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { migrateAimsCourseLinksForReassignedClasses } from "../lib/aimsLinkMigration";

const SUFFIX = Date.now();
const TEST_SY = `TEST-AIMS-LINK-${SUFFIX}`;
const COURSE_ID = `course-${SUFFIX}`;

let subjectId = "";
let sectionId = "";
let oldAssignmentId = "";
let newAssignmentId = "";
let teacherIds: string[] = [];
let userIds: string[] = [];

beforeAll(async () => {
  const oldUser = await prisma.user.create({
    data: { username: `aims-old-${SUFFIX}`, password: "x", role: "TEACHER" },
  });
  const newUser = await prisma.user.create({
    data: { username: `aims-new-${SUFFIX}`, password: "x", role: "TEACHER" },
  });
  userIds = [oldUser.id, newUser.id];

  const oldTeacher = await prisma.teacher.create({
    data: { userId: oldUser.id, employeeId: `AIMS-OLD-${SUFFIX}` },
  });
  const newTeacher = await prisma.teacher.create({
    data: { userId: newUser.id, employeeId: `AIMS-NEW-${SUFFIX}` },
  });
  teacherIds = [oldTeacher.id, newTeacher.id];

  const subject = await prisma.subject.create({
    data: { code: `AIMS-LINK-${SUFFIX}`, name: "AIMS Link Test", type: "CORE" },
  });
  subjectId = subject.id;

  const section = await prisma.section.create({
    data: {
      name: `AIMS-LINK-SEC-${SUFFIX}`,
      gradeLevel: "GRADE_7",
      schoolYear: TEST_SY,
      status: "ACTIVE",
    },
  });
  sectionId = section.id;

  const oldAssignment = await prisma.classAssignment.create({
    data: {
      teacherId: oldTeacher.id,
      subjectId,
      sectionId,
      schoolYear: TEST_SY,
      isActive: false,
      aimsCourseId: COURSE_ID,
      archivedAt: new Date(),
      archivedReason: "TEACHER_DEPARTED",
    },
  });
  oldAssignmentId = oldAssignment.id;

  const newAssignment = await prisma.classAssignment.create({
    data: {
      teacherId: newTeacher.id,
      subjectId,
      sectionId,
      schoolYear: TEST_SY,
      isActive: true,
    },
  });
  newAssignmentId = newAssignment.id;
});

afterAll(async () => {
  await prisma.classAssignment
    .deleteMany({ where: { id: { in: [oldAssignmentId, newAssignmentId] } } })
    .catch(() => {});
  await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: { in: teacherIds } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
});

describe("AIMS link migration", () => {
  it("moves the course link from the archived assignment to the active successor", async () => {
    const moved = await migrateAimsCourseLinksForReassignedClasses(TEST_SY);
    expect(moved).toBe(1);

    const [oldRow, newRow] = await Promise.all([
      prisma.classAssignment.findUniqueOrThrow({ where: { id: oldAssignmentId } }),
      prisma.classAssignment.findUniqueOrThrow({ where: { id: newAssignmentId } }),
    ]);
    expect(oldRow.aimsCourseId).toBeNull();
    expect(newRow.aimsCourseId).toBe(COURSE_ID);
  });

  it("is idempotent", async () => {
    const moved = await migrateAimsCourseLinksForReassignedClasses(TEST_SY);
    expect(moved).toBe(0);

    const [oldRow, newRow] = await Promise.all([
      prisma.classAssignment.findUniqueOrThrow({ where: { id: oldAssignmentId } }),
      prisma.classAssignment.findUniqueOrThrow({ where: { id: newAssignmentId } }),
    ]);
    expect(oldRow.aimsCourseId).toBeNull();
    expect(newRow.aimsCourseId).toBe(COURSE_ID);
  });

  it("keeps both links and reports a conflict when the successor is already linked elsewhere", async () => {
    const subject = await prisma.subject.create({
      data: { code: `AIMS-CONFLICT-${SUFFIX}`, name: "AIMS Conflict Test", type: "CORE" },
    });
    const section = await prisma.section.create({
      data: {
        name: `AIMS-CONFLICT-SEC-${SUFFIX}`,
        gradeLevel: "GRADE_7",
        schoolYear: TEST_SY,
        status: "ACTIVE",
      },
    });
    const oldRow = await prisma.classAssignment.create({
      data: {
        teacherId: teacherIds[0],
        subjectId: subject.id,
        sectionId: section.id,
        schoolYear: TEST_SY,
        isActive: false,
        aimsCourseId: `old-course-${SUFFIX}`,
        archivedAt: new Date(),
        archivedReason: "TEACHER_DEPARTED",
      },
    });
    const newRow = await prisma.classAssignment.create({
      data: {
        teacherId: teacherIds[1],
        subjectId: subject.id,
        sectionId: section.id,
        schoolYear: TEST_SY,
        isActive: true,
        aimsCourseId: `new-course-${SUFFIX}`,
      },
    });

    try {
      const moved = await migrateAimsCourseLinksForReassignedClasses(TEST_SY);
      expect(moved).toBe(0);

      const [oldAfter, newAfter] = await Promise.all([
        prisma.classAssignment.findUniqueOrThrow({ where: { id: oldRow.id } }),
        prisma.classAssignment.findUniqueOrThrow({ where: { id: newRow.id } }),
      ]);
      expect(oldAfter.aimsCourseId).toBe(`old-course-${SUFFIX}`);
      expect(newAfter.aimsCourseId).toBe(`new-course-${SUFFIX}`);
    } finally {
      await prisma.classAssignment.deleteMany({ where: { id: { in: [oldRow.id, newRow.id] } } });
      await prisma.section.deleteMany({ where: { id: section.id } });
      await prisma.subject.deleteMany({ where: { id: subject.id } });
    }
  });

  it("clears the archived pointer when the successor already has the same course", async () => {
    const subject = await prisma.subject.create({
      data: { code: `AIMS-SAME-${SUFFIX}`, name: "AIMS Same Course", type: "CORE" },
    });
    const section = await prisma.section.create({
      data: {
        name: `AIMS-SAME-SEC-${SUFFIX}`,
        gradeLevel: "GRADE_7",
        schoolYear: TEST_SY,
        status: "ACTIVE",
      },
    });
    const sharedCourse = `shared-course-${SUFFIX}`;
    const oldRow = await prisma.classAssignment.create({
      data: {
        teacherId: teacherIds[0],
        subjectId: subject.id,
        sectionId: section.id,
        schoolYear: TEST_SY,
        isActive: false,
        aimsCourseId: sharedCourse,
        archivedAt: new Date(),
        archivedReason: "TEACHER_DEPARTED",
      },
    });
    const newRow = await prisma.classAssignment.create({
      data: {
        teacherId: teacherIds[1],
        subjectId: subject.id,
        sectionId: section.id,
        schoolYear: TEST_SY,
        isActive: true,
        aimsCourseId: sharedCourse,
      },
    });

    try {
      const moved = await migrateAimsCourseLinksForReassignedClasses(TEST_SY);
      expect(moved).toBe(1);

      const [oldAfter, newAfter] = await Promise.all([
        prisma.classAssignment.findUniqueOrThrow({ where: { id: oldRow.id } }),
        prisma.classAssignment.findUniqueOrThrow({ where: { id: newRow.id } }),
      ]);
      expect(oldAfter.aimsCourseId).toBeNull();
      expect(newAfter.aimsCourseId).toBe(sharedCourse);
    } finally {
      await prisma.classAssignment.deleteMany({ where: { id: { in: [oldRow.id, newRow.id] } } });
      await prisma.section.deleteMany({ where: { id: section.id } });
      await prisma.subject.deleteMany({ where: { id: subject.id } });
    }
  });
});
