/**
 * sf10-learning-areas.test.ts — H4.
 * ATLAS learning-area metadata wins; the hardcoded DepEd tables stay as the
 * fallback and legacy rows must resolve exactly as before.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { buildSf10LearningAreas, resolveSf10Area } from "../lib/subjectDisplay";
import { buildSf10Records } from "../lib/sf10";

const SUFFIX = Date.now();
const YEAR = "2198-2199";
const CODES = ["SCI_META7", "MAPEH_MUSIC7", "MAPEH_ARTS7", "LEGACYSUB7"];
const LRN = "SF10AREATEST001";

describe("resolveSf10Area", () => {
  it("uses learningAreaLabel and displayOrder when ATLAS provides them", () => {
    const area = resolveSf10Area({
      subjectCode: "SCI_BIO7",
      subjectName: "Science - Biology 7",
      learningAreaCode: "SCIENCE",
      learningAreaLabel: "Science",
      componentOf: null,
      displayOrder: 4,
    });

    expect(area).toMatchObject({
      code: "SCIENCE",
      name: "Science",
      order: 4,
      source: "ATLAS",
    });
  });

  it("falls back to the DepEd name and order when learningAreaLabel is absent", () => {
    const area = resolveSf10Area({
      subjectCode: "SCI_BIO7",
      subjectName: "Science - Biology 7",
    });

    expect(area).toMatchObject({
      code: "SCI",
      name: "Science",
      order: 4,
      source: "FALLBACK",
    });
  });

  it("groups components under componentOf", () => {
    const areas = buildSf10LearningAreas([
      {
        subjectCode: "MUSIC7",
        subjectName: "Music 7",
        componentOf: "MAPEH",
        learningAreaLabel: "MAPEH",
        displayOrder: 8,
      },
      {
        subjectCode: "ARTS7",
        subjectName: "Arts 7",
        componentOf: "MAPEH",
        learningAreaLabel: "MAPEH",
        displayOrder: 9,
      },
    ]);

    expect(areas).toHaveLength(1);
    expect(areas[0]).toMatchObject({
      code: "MAPEH",
      name: "MAPEH",
      order: 8,
      subCodes: ["MUSIC", "ARTS"],
    });
  });

  it("orders rows by displayOrder", () => {
    const areas = buildSf10LearningAreas([
      { subjectCode: "ENG7", subjectName: "English 7", displayOrder: 2 },
      { subjectCode: "FIL7", subjectName: "Filipino 7", displayOrder: 9 },
      { subjectCode: "MATH7", subjectName: "Mathematics 7", displayOrder: 3 },
    ]);

    expect(areas.map((area) => area.code)).toEqual(["ENG", "MATH", "FIL"]);
    expect(areas.map((area) => area.order)).toEqual([2, 3, 9]);
  });

  it("renders a legacy row with no classification metadata exactly as before", () => {
    const area = resolveSf10Area({
      subjectCode: "LEGACYSUB9",
      subjectName: "Legacy Subject 9",
    });

    expect(area).toMatchObject({
      code: "LEGACYSUB",
      name: "Legacy Subject",
      order: 99,
      source: "FALLBACK",
    });
  });

  it("keeps grouping SCI branches into one Science row without metadata", () => {
    const areas = buildSf10LearningAreas([
      { subjectCode: "SCI_BIO7", subjectName: "Science - Biology 7" },
      { subjectCode: "SCI_CHEM8", subjectName: "Science - Chemistry 8" },
    ]);

    expect(areas).toHaveLength(1);
    expect(areas[0]).toMatchObject({ code: "SCI", name: "Science", order: 4 });
    expect(areas[0].subCodes).toEqual(["SCI_BIO", "SCI_CHEM"]);
  });
});

describe("buildSf10Records learningAreas", () => {
  let userId = "";
  let teacherId = "";
  let studentId = "";
  let sectionId = "";
  let enrollmentId = "";
  const subjectIds: string[] = [];
  const assignmentIds: string[] = [];

  beforeAll(async () => {
    // Fixed codes keep base codes stable across runs; clear leftovers first.
    const staleStudents = await prisma.student.findMany({ where: { lrn: LRN }, select: { id: true } });
    const staleStudentIds = staleStudents.map((row) => row.id);
    if (staleStudentIds.length > 0) {
      await prisma.grade.deleteMany({ where: { studentId: { in: staleStudentIds } } });
      await prisma.enrollment.deleteMany({ where: { studentId: { in: staleStudentIds } } });
      await prisma.externalSchoolRecord.deleteMany({ where: { studentId: { in: staleStudentIds } } }).catch(() => {});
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
      data: { username: `sf10-area-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
    });
    userId = user.id;
    const teacher = await prisma.teacher.create({
      data: { userId: user.id, employeeId: `EMP-SF10-${SUFFIX}` },
    });
    teacherId = teacher.id;

    const section = await prisma.section.create({
      data: { name: `SF10-AREA-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: YEAR, status: "ACTIVE" },
    });
    sectionId = section.id;

    const student = await prisma.student.create({
      data: { lrn: LRN, firstName: "Area", lastName: "Tester" },
    });
    studentId = student.id;

    const enrollment = await prisma.enrollment.create({
      data: { studentId, sectionId, schoolYear: YEAR, status: "ENROLLED" },
    });
    enrollmentId = enrollment.id;

    async function addSubject(
      code: string,
      name: string,
      metadata: {
        learningAreaCode?: string;
        learningAreaLabel?: string;
        componentOf?: string;
        displayOrder?: number;
      } = {},
    ) {
      const subject = await prisma.subject.create({
        data: { code, name, type: "CORE", ...metadata },
      });
      subjectIds.push(subject.id);
      const assignment = await prisma.classAssignment.create({
        data: { teacherId, subjectId: subject.id, sectionId, schoolYear: YEAR, isActive: true },
      });
      assignmentIds.push(assignment.id);
      for (const term of ["T1", "T2", "T3"] as const) {
        await prisma.grade.create({
          data: { studentId, classAssignmentId: assignment.id, term, quarterlyGrade: 88 },
        });
      }
      return subject;
    }

    await addSubject("SCI_META7", "Meta Science 7", {
      learningAreaCode: "SCIENCE_META",
      learningAreaLabel: "Integrated Science",
      displayOrder: 2,
    });
    await addSubject("MAPEH_MUSIC7", "Music 7", {
      componentOf: "MAPEH_META",
      learningAreaLabel: "MAPEH",
      displayOrder: 8,
    });
    await addSubject("MAPEH_ARTS7", "Arts 7", {
      componentOf: "MAPEH_META",
      learningAreaLabel: "MAPEH",
      displayOrder: 9,
    });
    await addSubject("LEGACYSUB7", "Legacy Subject 7");
  });

  afterAll(async () => {
    await prisma.grade.deleteMany({ where: { studentId } }).catch(() => {});
    await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
    await prisma.enrollment.deleteMany({ where: { id: enrollmentId } }).catch(() => {});
    await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
    await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
    await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
    await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: userId } }).catch(() => {});
  });

  it("emits ATLAS-resolved rows and leaves legacy rows on the fallback path", async () => {
    const data = await buildSf10Records(studentId);
    const record = data?.schoolRecords.find((row: any) => row.schoolYear === YEAR) as any;

    expect(record).toBeTruthy();
    expect(Array.isArray(record.learningAreas)).toBe(true);

    const byCode = new Map(record.learningAreas.map((area: any) => [area.code, area]));

    expect(byCode.get("SCIENCE_META")).toMatchObject({
      name: "Integrated Science",
      order: 2,
      source: "ATLAS",
    });
    expect(byCode.get("MAPEH_META")).toMatchObject({ name: "MAPEH", order: 8, source: "ATLAS" });
    const mapehSubCodes = (byCode.get("MAPEH_META") as any).subCodes as string[];
    expect(mapehSubCodes).toEqual(["MAPEH_ARTS", "MAPEH_MUSIC"]);

    expect(byCode.get("LEGACYSUB")).toMatchObject({
      name: "Legacy Subject",
      order: 99,
      source: "FALLBACK",
    });

    expect(record.learningAreas.map((area: any) => area.code)).toEqual([
      "SCIENCE_META",
      "MAPEH_META",
      "LEGACYSUB",
    ]);

    const legacyRow = record.subjectGrades.find((row: any) => row.subjectCode.startsWith("LEGACYSUB"));
    expect(legacyRow).toMatchObject({ sf10AreaCode: "LEGACYSUB", sf10AreaOrder: 99 });
    const metaRow = record.subjectGrades.find((row: any) => row.subjectCode.startsWith("SCI_META"));
    expect(metaRow).toMatchObject({ sf10AreaName: "Integrated Science", sf10AreaOrder: 2 });
  });
});
