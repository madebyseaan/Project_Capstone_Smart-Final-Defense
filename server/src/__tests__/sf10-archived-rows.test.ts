/**
 * sf10-archived-rows.test.ts
 * SF10 must not print blank rows for class assignments that were archived by a
 * later sync. Archived assignments stay on the form when the learner actually
 * has grades in them, and fully archived school years render unchanged.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { buildSf10Records } from "../lib/sf10";

const SUFFIX = Date.now();
const OPEN_YEAR = "2198-2199";
const ARCHIVED_YEAR = "2197-2198";
const LRN = "SF10ARCHIVED001";

const OPEN_ACTIVE = "ACTIVE7";
const OPEN_GHOST = "GHOST7";
const OPEN_ARCHIVED_GRADED = "OLDGRADED7";
const ARCHIVED_A = "ARCHIVEA7";
const ARCHIVED_B = "ARCHIVEB7";
const CODES = [OPEN_ACTIVE, OPEN_GHOST, OPEN_ARCHIVED_GRADED, ARCHIVED_A, ARCHIVED_B];

describe("buildSf10Records archived assignments", () => {
  let userId = "";
  let teacherId = "";
  let studentId = "";
  let openSectionId = "";
  let archivedSectionId = "";
  const subjectIds: string[] = [];
  const assignmentIds: string[] = [];
  const enrollmentIds: string[] = [];

  async function addSubject(
    code: string,
    name: string,
    sectionId: string,
    schoolYear: string,
    options: { isActive: boolean; graded: boolean },
  ) {
    const subject = await prisma.subject.create({
      data: { code, name, type: "CORE" },
    });
    subjectIds.push(subject.id);

    const assignment = await prisma.classAssignment.create({
      data: {
        teacherId,
        subjectId: subject.id,
        sectionId,
        schoolYear,
        isActive: options.isActive,
      },
    });
    assignmentIds.push(assignment.id);

    if (options.graded) {
      for (const term of ["T1", "T2", "T3"] as const) {
        await prisma.grade.create({
          data: { studentId, classAssignmentId: assignment.id, term, quarterlyGrade: 90 },
        });
      }
    }
  }

  beforeAll(async () => {
    const staleStudents = await prisma.student.findMany({ where: { lrn: LRN }, select: { id: true } });
    const staleStudentIds = staleStudents.map((row) => row.id);
    if (staleStudentIds.length > 0) {
      await prisma.grade.deleteMany({ where: { studentId: { in: staleStudentIds } } });
      await prisma.enrollment.deleteMany({ where: { studentId: { in: staleStudentIds } } });
      await prisma.student.deleteMany({ where: { id: { in: staleStudentIds } } });
    }
    const staleSubjects = await prisma.subject.findMany({ where: { code: { in: CODES } }, select: { id: true } });
    const staleSubjectIds = staleSubjects.map((row) => row.id);
    if (staleSubjectIds.length > 0) {
      const staleAssignments = await prisma.classAssignment.findMany({
        where: { subjectId: { in: staleSubjectIds } },
        select: { id: true },
      });
      const staleAssignmentIds = staleAssignments.map((row) => row.id);
      if (staleAssignmentIds.length > 0) {
        await prisma.grade.deleteMany({ where: { classAssignmentId: { in: staleAssignmentIds } } });
        await prisma.classAssignment.deleteMany({ where: { id: { in: staleAssignmentIds } } });
      }
      await prisma.subject.deleteMany({ where: { id: { in: staleSubjectIds } } });
    }

    const user = await prisma.user.create({
      data: { username: `sf10-archived-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
    });
    userId = user.id;
    const teacher = await prisma.teacher.create({
      data: { userId: user.id, employeeId: `EMP-SF10-ARC-${SUFFIX}` },
    });
    teacherId = teacher.id;

    const openSection = await prisma.section.create({
      data: { name: `SF10-OPEN-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: OPEN_YEAR, status: "ACTIVE" },
    });
    openSectionId = openSection.id;

    const archivedSection = await prisma.section.create({
      data: { name: `SF10-ARCH-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: ARCHIVED_YEAR, status: "ARCHIVED" },
    });
    archivedSectionId = archivedSection.id;

    const student = await prisma.student.create({
      data: { lrn: LRN, firstName: "Archived", lastName: "Tester" },
    });
    studentId = student.id;

    const archivedEnrollment = await prisma.enrollment.create({
      data: { studentId, sectionId: archivedSectionId, schoolYear: ARCHIVED_YEAR, status: "ENROLLED" },
    });
    const openEnrollment = await prisma.enrollment.create({
      data: { studentId, sectionId: openSectionId, schoolYear: OPEN_YEAR, status: "ENROLLED" },
    });
    enrollmentIds.push(archivedEnrollment.id, openEnrollment.id);

    // Open year: one live subject, one graded archived subject, one ghost.
    await addSubject(OPEN_ACTIVE, "Active Subject 7", openSectionId, OPEN_YEAR, { isActive: true, graded: true });
    await addSubject(OPEN_ARCHIVED_GRADED, "Old Graded Subject 7", openSectionId, OPEN_YEAR, { isActive: false, graded: true });
    await addSubject(OPEN_GHOST, "Ghost Subject 7", openSectionId, OPEN_YEAR, { isActive: false, graded: false });

    // Fully archived year: every assignment is archived, all of them must stay.
    await addSubject(ARCHIVED_A, "Archived A 7", archivedSectionId, ARCHIVED_YEAR, { isActive: false, graded: true });
    await addSubject(ARCHIVED_B, "Archived B 7", archivedSectionId, ARCHIVED_YEAR, { isActive: false, graded: true });
  });

  afterAll(async () => {
    await prisma.grade.deleteMany({ where: { studentId } }).catch(() => {});
    await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
    await prisma.enrollment.deleteMany({ where: { id: { in: enrollmentIds } } }).catch(() => {});
    await prisma.section.deleteMany({ where: { id: { in: [openSectionId, archivedSectionId] } } }).catch(() => {});
    await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
    await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
    await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  });

  it("drops archived assignments that never carried grades for the learner", async () => {
    const data = await buildSf10Records(studentId);
    const record = data?.schoolRecords.find((row: any) => row.schoolYear === OPEN_YEAR) as any;

    expect(record).toBeTruthy();

    const codes = record.subjectGrades.map((row: any) => row.subjectCode);
    expect(codes.some((code: string) => code.startsWith(OPEN_ACTIVE))).toBe(true);
    expect(codes.some((code: string) => code.startsWith(OPEN_ARCHIVED_GRADED))).toBe(true);
    expect(codes.some((code: string) => code.startsWith(OPEN_GHOST))).toBe(false);

    const activeRow = record.subjectGrades.find((row: any) => row.subjectCode.startsWith(OPEN_ACTIVE));
    expect(activeRow).toMatchObject({ T1: 90, T2: 90, T3: 90 });

    const archivedGradedRow = record.subjectGrades.find((row: any) =>
      row.subjectCode.startsWith(OPEN_ARCHIVED_GRADED),
    );
    expect(archivedGradedRow).toMatchObject({ T1: 90, T2: 90, T3: 90 });
  });

  it("keeps every assignment in a fully archived school year", async () => {
    const data = await buildSf10Records(studentId);
    const record = data?.schoolRecords.find((row: any) => row.schoolYear === ARCHIVED_YEAR) as any;

    expect(record).toBeTruthy();

    const codes = record.subjectGrades.map((row: any) => row.subjectCode);
    expect(codes.some((code: string) => code.startsWith(ARCHIVED_A))).toBe(true);
    expect(codes.some((code: string) => code.startsWith(ARCHIVED_B))).toBe(true);
  });
});
