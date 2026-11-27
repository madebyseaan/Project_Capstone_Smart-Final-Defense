import { describe, it, expect, beforeAll, afterAll } from "vitest";
import ExcelJS from "exceljs";
import { prisma } from "../lib/prisma";
import { buildWeightCells, exportEcrWorkbook } from "../lib/ecrExport";

const RUN = Date.now();
const YEAR = `2097-2098-${RUN}`;

let yearId = "";
let sectionId = "";
let mapehSubjectId = "";
let coreSubjectId = "";
let teacherId = "";
let userId = "";
let studentId = "";
let mapehAssignmentId = "";
let coreAssignmentId = "";

async function loadWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as never);
  return workbook;
}

function expectWeights(
  workbook: ExcelJS.Workbook,
  sheetName: string,
  expected: { ww: number; pt: number; qa: number },
): void {
  const sheet = workbook.getWorksheet(sheetName);
  expect(sheet).toBeTruthy();
  expect(sheet!.getCell("M15").value).toBe(expected.ww);
  expect(sheet!.getCell("S15").value).toBe(expected.pt);
  expect(sheet!.getCell("AA15").value).toBe(expected.qa);
}

async function readMapehConfig() {
  return prisma.gradingConfig.findUnique({ where: { subjectType: "MAPEH" } });
}

async function setMapehSubjectOverride(weights: { ww: number; pt: number; qa: number } | null) {
  await prisma.subject.update({
    where: { id: mapehSubjectId },
    data: {
      writtenWorkWeight: weights?.ww ?? null,
      perfTaskWeight: weights?.pt ?? null,
      quarterlyAssessWeight: weights?.qa ?? null,
    },
  });
}

async function restoreMapehConfig(
  previous: Awaited<ReturnType<typeof readMapehConfig>>,
): Promise<void> {
  if (previous) {
    await prisma.gradingConfig.upsert({
      where: { subjectType: "MAPEH" },
      update: {
        writtenWorkWeight: previous.writtenWorkWeight,
        performanceTaskWeight: previous.performanceTaskWeight,
        quarterlyAssessWeight: previous.quarterlyAssessWeight,
        isDepEdDefault: previous.isDepEdDefault,
      },
      create: {
        subjectType: "MAPEH",
        writtenWorkWeight: previous.writtenWorkWeight,
        performanceTaskWeight: previous.performanceTaskWeight,
        quarterlyAssessWeight: previous.quarterlyAssessWeight,
        isDepEdDefault: previous.isDepEdDefault,
      },
    });
    return;
  }
  await prisma.gradingConfig.deleteMany({ where: { subjectType: "MAPEH" } });
}

async function seed(): Promise<void> {
  const year = await prisma.schoolYear.create({
    data: { label: YEAR, status: "ACTIVE", gradingMode: "TRANSMUTED" },
  });
  yearId = year.id;

  const section = await prisma.section.create({
    data: { name: `ECR Weight Section ${RUN}`, schoolYear: YEAR, gradeLevel: "GRADE_7", status: "COMPLETED" },
  });
  sectionId = section.id;

  const mapeh = await prisma.subject.create({
    data: {
      code: `ECR-W-MAPEH-${RUN}`,
      name: "MAPEH Weight Test",
      type: "MAPEH",
      writtenWorkWeight: 20,
      perfTaskWeight: 40,
      quarterlyAssessWeight: 40,
    },
  });
  mapehSubjectId = mapeh.id;

  const core = await prisma.subject.create({
    data: {
      code: `ECR-W-CORE-${RUN}`,
      name: "Core Weight Test",
      type: "CORE",
      writtenWorkWeight: 30,
      perfTaskWeight: 40,
      quarterlyAssessWeight: 30,
    },
  });
  coreSubjectId = core.id;

  const user = await prisma.user.create({
    data: {
      username: `ecr-weights-${RUN}`,
      password: "hashed",
      role: "TEACHER",
      firstName: "Weight",
      lastName: "Tester",
    },
  });
  userId = user.id;

  const teacher = await prisma.teacher.create({
    data: { userId: user.id, employeeId: `ECR-W-${RUN}` },
  });
  teacherId = teacher.id;

  const student = await prisma.student.create({
    data: { lrn: `ECR-W-LRN-${RUN}`, firstName: "Weight", lastName: "Learner", gender: "Male" },
  });
  studentId = student.id;

  await prisma.enrollment.create({
    data: { studentId, sectionId, schoolYear: YEAR, status: "ENROLLED" },
  });

  const mapehAssignment = await prisma.classAssignment.create({
    data: { sectionId, schoolYear: YEAR, subjectId: mapehSubjectId, teacherId, isActive: true },
  });
  mapehAssignmentId = mapehAssignment.id;

  const coreAssignment = await prisma.classAssignment.create({
    data: { sectionId, schoolYear: YEAR, subjectId: coreSubjectId, teacherId, isActive: true },
  });
  coreAssignmentId = coreAssignment.id;

  const grades = [
    { term: "T1" as const, ww: 8, pt: 18, st1: 9, st2: 9, te: 27 },
    { term: "T2" as const, ww: 9, pt: 16, st1: 8, st2: 8, te: 24 },
    { term: "T3" as const, ww: 7, pt: 20, st1: 10, st2: 10, te: 30 },
  ];
  for (const grade of grades) {
    await prisma.grade.create({
      data: {
        studentId,
        classAssignmentId: mapehAssignmentId,
        term: grade.term,
        writtenWorkScores: [{ name: "WW1", score: grade.ww, maxScore: 10 }],
        perfTaskScores: [{ name: "PT1", score: grade.pt, maxScore: 20 }],
        examScores: [
          { name: "ST1", score: grade.st1, maxScore: 10 },
          { name: "ST2", score: grade.st2, maxScore: 10 },
          { name: "TE", score: grade.te, maxScore: 30 },
        ],
        quarterlyAssessScore: 45,
        quarterlyAssessMax: 50,
        initialGrade: 90,
        quarterlyGrade: 90,
        status: "FINALIZED",
      },
    });
  }
}

afterAll(async () => {
  if (mapehAssignmentId || coreAssignmentId) {
    await prisma.grade.deleteMany({
      where: { classAssignmentId: { in: [mapehAssignmentId, coreAssignmentId].filter(Boolean) } },
    });
    await prisma.classAssignment.deleteMany({
      where: { id: { in: [mapehAssignmentId, coreAssignmentId].filter(Boolean) } },
    });
  }
  if (studentId) await prisma.student.deleteMany({ where: { id: studentId } });
  if (sectionId) await prisma.section.deleteMany({ where: { id: sectionId } });
  if (mapehSubjectId || coreSubjectId) {
    await prisma.subject.deleteMany({
      where: { id: { in: [mapehSubjectId, coreSubjectId].filter(Boolean) } },
    });
  }
  if (teacherId) await prisma.teacher.deleteMany({ where: { id: teacherId } });
  if (userId) {
    await prisma.auditLog.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  }
  if (yearId) await prisma.schoolYear.deleteMany({ where: { id: yearId } });
});

describe("ECR export grading weights", () => {
  beforeAll(async () => {
    await seed();
  });

  it("converts percentage weights into the template's decimal fraction cells", () => {
    expect(buildWeightCells({ ww: 20, pt: 40, qa: 40 })).toEqual({
      M15: 0.2,
      S15: 0.4,
      AA15: 0.4,
    });
    expect(buildWeightCells({ ww: 33, pt: 33, qa: 34 })).toEqual({
      M15: 0.33,
      S15: 0.33,
      AA15: 0.34,
    });
  });

  it("writes subject-override weights into every TERM sheet", async () => {
    const { buffer } = await exportEcrWorkbook({
      classAssignmentId: mapehAssignmentId,
      terms: ["T1", "T2", "T3"],
    });
    const workbook = await loadWorkbook(buffer);

    for (const sheetName of ["TERM 1", "TERM 2", "TERM 3"]) {
      expectWeights(workbook, sheetName, { ww: 0.2, pt: 0.4, qa: 0.4 });
    }
  });

  it("applies the same weights on single-term downloads", async () => {
    const { buffer } = await exportEcrWorkbook({
      classAssignmentId: mapehAssignmentId,
      term: "T2",
    });
    const workbook = await loadWorkbook(buffer);

    expectWeights(workbook, "TERM 2", { ww: 0.2, pt: 0.4, qa: 0.4 });
    expect(Number(workbook.getWorksheet("TERM 1")!.getCell("F18").value)).toBe(8);
  });

  it("pre-fills earlier TERM sheets when a later term is downloaded", async () => {
    const { buffer } = await exportEcrWorkbook({
      classAssignmentId: mapehAssignmentId,
      term: "T3",
    });
    const workbook = await loadWorkbook(buffer);

    expect(Number(workbook.getWorksheet("TERM 1")!.getCell("F18").value)).toBe(8);
    expect(Number(workbook.getWorksheet("TERM 2")!.getCell("F18").value)).toBe(9);
    expect(Number(workbook.getWorksheet("TERM 3")!.getCell("F18").value)).toBe(7);
    expect(Number(workbook.getWorksheet("TERM 1")!.getCell("N18").value)).toBe(18);
    expect(Number(workbook.getWorksheet("TERM 2")!.getCell("N18").value)).toBe(16);
    expect(Number(workbook.getWorksheet("TERM 3")!.getCell("N18").value)).toBe(20);
  });

  it("leaves future TERM sheets blank when an earlier term is downloaded", async () => {
    const { buffer } = await exportEcrWorkbook({
      classAssignmentId: mapehAssignmentId,
      term: "T1",
    });
    const workbook = await loadWorkbook(buffer);

    expect(workbook.getWorksheet("TERM 2")!.getCell("F18").value ?? null).toBeNull();
    expect(workbook.getWorksheet("TERM 3")!.getCell("F18").value ?? null).toBeNull();
    expect(Number(workbook.getWorksheet("TERM 1")!.getCell("F18").value)).toBe(8);
  });

  it("rewrites weights without disturbing pre-filled scores or HPS", async () => {
    const { buffer } = await exportEcrWorkbook({
      classAssignmentId: mapehAssignmentId,
      term: "T1",
    });
    const workbook = await loadWorkbook(buffer);
    const sheet = workbook.getWorksheet("TERM 1");

    expect(sheet).toBeTruthy();
    expect(sheet!.getCell("F15").value).toBe(10);
    expect(sheet!.getCell("N15").value).toBe(20);
    expect(sheet!.getCell("T15").value).toBe(10);
    expect(sheet!.getCell("U15").value).toBe(10);
    expect(sheet!.getCell("V15").value).toBe(30);
    expect(Number(sheet!.getCell("F18").value)).toBe(8);
    expect(Number(sheet!.getCell("N18").value)).toBe(18);
    expect(Number(sheet!.getCell("T18").value)).toBe(9);
    expect(Number(sheet!.getCell("U18").value)).toBe(9);
    expect(Number(sheet!.getCell("V18").value)).toBe(27);
    expectWeights(workbook, "TERM 1", { ww: 0.2, pt: 0.4, qa: 0.4 });
  });

  it("rewrites weights for CORE subjects using the CORE template", async () => {
    const { buffer } = await exportEcrWorkbook({
      classAssignmentId: coreAssignmentId,
      term: "T1",
    });
    const workbook = await loadWorkbook(buffer);

    expectWeights(workbook, "TERM 1", { ww: 0.3, pt: 0.4, qa: 0.3 });
  });

  it("falls back to the subject-type GradingConfig when no subject override exists", async () => {
    const previous = await readMapehConfig();
    try {
      await setMapehSubjectOverride(null);
      await prisma.gradingConfig.upsert({
        where: { subjectType: "MAPEH" },
        update: {
          writtenWorkWeight: 25,
          performanceTaskWeight: 45,
          quarterlyAssessWeight: 30,
          isDepEdDefault: false,
        },
        create: {
          subjectType: "MAPEH",
          writtenWorkWeight: 25,
          performanceTaskWeight: 45,
          quarterlyAssessWeight: 30,
          isDepEdDefault: false,
        },
      });

      const { buffer } = await exportEcrWorkbook({
        classAssignmentId: mapehAssignmentId,
        term: "T1",
      });
      const workbook = await loadWorkbook(buffer);
      expectWeights(workbook, "TERM 1", { ww: 0.25, pt: 0.45, qa: 0.3 });
    } finally {
      await restoreMapehConfig(previous);
      await setMapehSubjectOverride({ ww: 20, pt: 40, qa: 40 });
    }
  });

  it("falls back to the canonical 20/50/30 weights when nothing is configured", async () => {
    const previous = await readMapehConfig();
    try {
      await setMapehSubjectOverride(null);
      await prisma.gradingConfig.deleteMany({ where: { subjectType: "MAPEH" } });

      const { buffer } = await exportEcrWorkbook({
        classAssignmentId: mapehAssignmentId,
        term: "T1",
      });
      const workbook = await loadWorkbook(buffer);
      expectWeights(workbook, "TERM 1", { ww: 0.2, pt: 0.5, qa: 0.3 });
    } finally {
      await restoreMapehConfig(previous);
      await setMapehSubjectOverride({ ww: 20, pt: 40, qa: 40 });
    }
  });
});
