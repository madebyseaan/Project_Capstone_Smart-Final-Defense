/**
 * grade-recalc-scope.test.ts — A2 guard.
 *
 * Weight/transmutation edits must realign the ACTIVE school year only.
 * Historical grades (DEC-0: pre-2026-2027 frozen) may only be rewritten by the
 * explicit, audited all-years action.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import { GradingMode, Term } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { invalidateSchoolYearCache } from "../lib/schoolYearResolver";
import { invalidateGradingModeCache } from "../lib/gradingMode";
import { invalidateTransmutationCache } from "../lib/transmutationCache";
import {
  assertRecomputeScope,
  describeRecomputeScope,
  recomputeStoredGrades,
  type RecomputeScope,
} from "../lib/gradeRecalc";
import adminRoutes from "../routes/admin";

const ACTIVE_YEAR = "2093-2094";
const HISTORICAL_YEAR = "2092-2093";

const app = express();
app.use(express.json());
app.use("/api/admin", adminRoutes);

let adminUserId = "";
let teacherUserId = "";
let teacherId = "";
let activeYearId = "";
let historicalYearId = "";
let sectionActiveId = "";
let sectionHistoricalId = "";
let subjectId = "";
let caActiveId = "";
let caHistoricalId = "";
let studentActiveId = "";
let studentHistoricalId = "";
let gradeActiveId = "";
let gradeHistoricalId = "";
let adminToken = "";
let testStartedAt = new Date();

let originalSettings: {
  schoolYearId: string | null;
  currentSchoolYear: string;
  currentTerm: Term;
} | null = null;

let originalCoreConfig: {
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  isDepEdDefault: boolean;
} | null = null;

let originalTransmutation: Array<{
  minGrade: number;
  maxGrade: number;
  transmutedGrade: number;
  isDefault: boolean;
}> = [];

const TABLE = [
  { minGrade: 0, maxGrade: 69.99, transmutedGrade: 74 },
  { minGrade: 70, maxGrade: 79.99, transmutedGrade: 75 },
  { minGrade: 80, maxGrade: 81.79, transmutedGrade: 84 },
  { minGrade: 81.8, maxGrade: 100, transmutedGrade: 85 },
];

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

beforeAll(async () => {
  const suffix = Date.now();

  const admin = await prisma.user.create({
    data: { username: `admin-recalc-${suffix}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = admin.id;
  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });

  const teacherUser = await prisma.user.create({
    data: { username: `teacher-recalc-${suffix}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-RECALC-${suffix}` },
  });
  teacherId = teacher.id;

  const activeYear = await prisma.schoolYear.create({
    data: { label: ACTIVE_YEAR, status: "ACTIVE", externalId: 996001, gradingMode: GradingMode.TRANSMUTED },
  });
  const historicalYear = await prisma.schoolYear.create({
    data: { label: HISTORICAL_YEAR, status: "ARCHIVED", externalId: 996002, gradingMode: GradingMode.TRANSMUTED },
  });
  activeYearId = activeYear.id;
  historicalYearId = historicalYear.id;

  const subject = await prisma.subject.create({
    data: { code: `RECALC-${suffix}`, name: "Recalc Subject", type: "CORE" },
  });
  subjectId = subject.id;

  const sectionActive = await prisma.section.create({
    data: { name: `RECALC-A-${suffix}`, gradeLevel: "GRADE_7", schoolYear: ACTIVE_YEAR, status: "ACTIVE" },
  });
  const sectionHistorical = await prisma.section.create({
    data: { name: `RECALC-H-${suffix}`, gradeLevel: "GRADE_7", schoolYear: HISTORICAL_YEAR, status: "ARCHIVED" },
  });
  sectionActiveId = sectionActive.id;
  sectionHistoricalId = sectionHistorical.id;

  const caActive = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId,
      sectionId: sectionActive.id,
      schoolYear: ACTIVE_YEAR,
      isActive: true,
    },
  });
  const caHistorical = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId,
      sectionId: sectionHistorical.id,
      schoolYear: HISTORICAL_YEAR,
      isActive: false,
    },
  });
  caActiveId = caActive.id;
  caHistoricalId = caHistorical.id;

  const studentActive = await prisma.student.create({
    data: { lrn: `LRN-RECALC-A-${suffix}`, firstName: "Active", lastName: "Recalc" },
  });
  const studentHistorical = await prisma.student.create({
    data: { lrn: `LRN-RECALC-H-${suffix}`, firstName: "Historical", lastName: "Recalc" },
  });
  studentActiveId = studentActive.id;
  studentHistoricalId = studentHistorical.id;

  await prisma.enrollment.create({
    data: { studentId: studentActive.id, sectionId: sectionActive.id, schoolYear: ACTIVE_YEAR, status: "ENROLLED" },
  });
  await prisma.enrollment.create({
    data: {
      studentId: studentHistorical.id,
      sectionId: sectionHistorical.id,
      schoolYear: HISTORICAL_YEAR,
      status: "ENROLLED",
    },
  });

  const commonGrade = {
    writtenWorkScores: [{ name: "WW1", score: 70, maxScore: 100 }],
    perfTaskScores: [{ name: "PT1", score: 80, maxScore: 100 }],
    quarterlyAssessScore: 90,
    quarterlyAssessMax: 100,
    writtenWorkPS: 70,
    perfTaskPS: 80,
    quarterlyAssessPS: 90,
    initialGrade: 81,
    quarterlyGrade: 84,
    status: "DRAFT" as const,
  };

  const gradeActive = await prisma.grade.create({
    data: { studentId: studentActive.id, classAssignmentId: caActive.id, term: "T1", ...commonGrade },
  });
  const gradeHistorical = await prisma.grade.create({
    data: { studentId: studentHistorical.id, classAssignmentId: caHistorical.id, term: "T1", ...commonGrade },
  });
  gradeActiveId = gradeActive.id;
  gradeHistoricalId = gradeHistorical.id;

  const settings = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { schoolYearId: true, currentSchoolYear: true, currentTerm: true },
  });
  originalSettings = {
    schoolYearId: settings?.schoolYearId ?? null,
    currentSchoolYear: settings?.currentSchoolYear ?? "",
    currentTerm: settings?.currentTerm ?? Term.T1,
  };
  await prisma.systemSettings.upsert({
    where: { id: "main" },
    update: { schoolYearId: activeYear.id, currentSchoolYear: ACTIVE_YEAR, currentTerm: "T1" },
    create: { id: "main", schoolYearId: activeYear.id, currentSchoolYear: ACTIVE_YEAR, currentTerm: "T1" },
  });

  // Snapshot and pin the DepEd default CORE weights for a deterministic test.
  const core = await prisma.gradingConfig.findUnique({ where: { subjectType: "CORE" } });
  originalCoreConfig = core
    ? {
        writtenWorkWeight: core.writtenWorkWeight,
        performanceTaskWeight: core.performanceTaskWeight,
        quarterlyAssessWeight: core.quarterlyAssessWeight,
        isDepEdDefault: core.isDepEdDefault,
      }
    : null;
  await prisma.gradingConfig.upsert({
    where: { subjectType: "CORE" },
    update: { writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, isDepEdDefault: true },
    create: { subjectType: "CORE", writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, isDepEdDefault: true },
  });

  // Snapshot and replace the transmutation table with a known 4-row table.
  originalTransmutation = await prisma.transmutationEntry.findMany({
    select: { minGrade: true, maxGrade: true, transmutedGrade: true, isDefault: true },
  });
  await prisma.transmutationEntry.deleteMany({});
  await prisma.transmutationEntry.createMany({
    data: TABLE.map((row) => ({ ...row, isDefault: true })),
  });

  testStartedAt = new Date();
  invalidateSchoolYearCache();
  invalidateGradingModeCache();
  invalidateTransmutationCache();
});

afterAll(async () => {
  await prisma.grade.deleteMany({ where: { id: { in: [gradeActiveId, gradeHistoricalId] } } }).catch(() => {});
  await prisma.enrollment.deleteMany({ where: { schoolYear: { in: [ACTIVE_YEAR, HISTORICAL_YEAR] } } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { id: { in: [caActiveId, caHistoricalId] } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: [sectionActiveId, sectionHistoricalId] } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: { in: [studentActiveId, studentHistoricalId] } } }).catch(() => {});
  await prisma.auditLog.deleteMany({
    where: { target: "Grading Weights", createdAt: { gte: testStartedAt } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [adminUserId, teacherUserId] } } }).catch(() => {});

  // Restore CORE weights to whatever the test DB had before this file.
  await prisma.gradingConfig.deleteMany({ where: { subjectType: "CORE" } }).catch(() => {});
  if (originalCoreConfig) {
    await prisma.gradingConfig.create({
      data: { subjectType: "CORE", ...originalCoreConfig },
    }).catch(() => {});
  }

  // Restore the transmutation table.
  await prisma.transmutationEntry.deleteMany({}).catch(() => {});
  if (originalTransmutation.length > 0) {
    await prisma.transmutationEntry.createMany({ data: originalTransmutation }).catch(() => {});
  }

  if (originalSettings) {
    await prisma.systemSettings.update({
      where: { id: "main" },
      data: {
        schoolYearId: originalSettings.schoolYearId,
        currentSchoolYear: originalSettings.currentSchoolYear,
        currentTerm: originalSettings.currentTerm,
      },
    }).catch(() => {});
  }

  await prisma.schoolYear.deleteMany({ where: { id: { in: [activeYearId, historicalYearId] } } }).catch(() => {});

  invalidateSchoolYearCache();
  invalidateGradingModeCache();
  invalidateTransmutationCache();
});

describe("recompute scope guards", () => {
  it("refuses an empty scope", () => {
    expect(() => assertRecomputeScope({} as unknown as RecomputeScope)).toThrow(
      /Recompute scope required/,
    );
  });

  it("refuses ambiguous or blank scopes", () => {
    expect(() =>
      assertRecomputeScope({ schoolYear: "2026-2027", allYears: true } as unknown as RecomputeScope),
    ).toThrow(/exactly one/);
    expect(() => assertRecomputeScope({ schoolYear: "   " } as unknown as RecomputeScope)).toThrow(
      /Recompute scope required/,
    );
  });

  it("accepts each explicit scope", () => {
    expect(() => assertRecomputeScope({ schoolYear: "2026-2027" })).not.toThrow();
    expect(() => assertRecomputeScope({ schoolYears: ["2025-2026", "2026-2027"] })).not.toThrow();
    expect(() => assertRecomputeScope({ allYears: true })).not.toThrow();
  });

  it("describes the scope for logs", () => {
    expect(describeRecomputeScope({ schoolYear: "2026-2027" })).toBe("SY 2026-2027");
    expect(describeRecomputeScope({ schoolYears: ["2025-2026", "2026-2027"] })).toBe(
      "SYs 2025-2026, 2026-2027",
    );
    expect(describeRecomputeScope({ allYears: true })).toBe("ALL school years");
  });

  it("rejects an unscoped call to recomputeStoredGrades", () => {
    expect(() => recomputeStoredGrades({} as unknown as RecomputeScope)).toThrow(
      /Recompute scope required/,
    );
  });
});

describe("active-year scoping", () => {
  it("recomputes only the active year when weights change", async () => {
    const res = await request(app)
      .put("/api/admin/grading-config/CORE")
      .set(auth(adminToken))
      .send({ writtenWorkWeight: 10, performanceTaskWeight: 60, quarterlyAssessWeight: 30 });

    expect(res.status).toBe(200);

    const activeGrade = await prisma.grade.findUnique({ where: { id: gradeActiveId } });
    // 70 * 0.10 + 80 * 0.60 + 90 * 0.30 = 82 → transmuted 85
    expect(activeGrade?.initialGrade).toBe(82);
    expect(activeGrade?.quarterlyGrade).toBe(85);

    const historicalGrade = await prisma.grade.findUnique({ where: { id: gradeHistoricalId } });
    // Frozen: still the 20/50/30 result, untouched by the active-year change.
    expect(historicalGrade?.initialGrade).toBe(81);
    expect(historicalGrade?.quarterlyGrade).toBe(84);
  });

  it("requires typed confirmation before touching all years", async () => {
    const res = await request(app)
      .post("/api/admin/grading-config/recompute-all-years")
      .set(auth(adminToken))
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("CONFIRMATION_REQUIRED");

    const historicalGrade = await prisma.grade.findUnique({ where: { id: gradeHistoricalId } });
    expect(historicalGrade?.initialGrade).toBe(81);
  });

  it("recomputes all years only on explicit request and writes a CRITICAL audit entry", async () => {
    const res = await request(app)
      .post("/api/admin/grading-config/recompute-all-years")
      .set(auth(adminToken))
      .send({ confirm: "RECOMPUTE_ALL_YEARS" });

    expect(res.status).toBe(200);
    expect(res.body.scope).toBe("ALL_YEARS");

    const historicalGrade = await prisma.grade.findUnique({ where: { id: gradeHistoricalId } });
    expect(historicalGrade?.initialGrade).toBe(82);
    expect(historicalGrade?.quarterlyGrade).toBe(85);

    const audit = await prisma.auditLog.findFirst({
      where: { target: "Grading Weights", createdAt: { gte: testStartedAt } },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).toBeTruthy();
    expect(audit?.severity).toBe("CRITICAL");
    expect(audit?.details).toContain("ALL school years");
  });
});
