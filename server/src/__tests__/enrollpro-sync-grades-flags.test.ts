/**
 * enrollpro-sync-grades-flags.test.ts — route-level lock for the EnrollPro
 * `sync-grades` classification fields.
 *
 * Unit rules live in enrollpro-subject-flags.test.ts. This test proves the
 * actual HTTP payload carries `isCore` / `isProgramCore` on GRADED, PARTIAL,
 * and NG rows, resolved against the section program.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import integrationRouter from "../routes/integration";
import { prisma } from "../lib/prisma";

const YEAR = `FLAGS-${Date.now()}`;
const SUFFIX = Date.now();
const API_KEY = "flags-test-key";
const ORIGINAL_KEY = process.env.ENROLLPRO_API_KEY;

const app = express();
app.use(express.json());
app.use("/api/integration", integrationRouter);

const subjectIds: string[] = [];
let sectionId = "";
let studentId = "";
let teacherId = "";
let teacherUserId = "";

async function cleanup() {
  await prisma.grade.deleteMany({ where: { classAssignment: { schoolYear: YEAR } } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.enrollment.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: teacherUserId } }).catch(() => {});
}

beforeAll(async () => {
  process.env.ENROLLPRO_API_KEY = API_KEY;
  await cleanup();

  const teacherUser = await prisma.user.create({
    data: {
      username: `flags-teacher-${SUFFIX}`,
      password: "hashed",
      role: "TEACHER",
      status: "ACTIVE",
      firstName: "Flag",
      lastName: "Teacher",
    },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-FLAGS-${SUFFIX}` },
  });
  teacherId = teacher.id;

  const section = await prisma.section.create({
    data: {
      name: `FLAGS-${SUFFIX}`,
      schoolYear: YEAR,
      gradeLevel: "GRADE_9",
      program: "STE",
      status: "ACTIVE",
    },
  });
  sectionId = section.id;

  const student = await prisma.student.create({
    data: { lrn: `LRN-FLAGS-${SUFFIX}`, firstName: "Flag", lastName: "Learner" },
  });
  studentId = student.id;
  await prisma.enrollment.create({
    data: { studentId, sectionId, schoolYear: YEAR, status: "ENROLLED" },
  });

  async function addSubject(params: {
    code: string;
    name: string;
    isCoreCurriculum: boolean;
    programCodes: string[];
    terms: Array<"T1" | "T2" | "T3">;
  }) {
    const subjectRow = await prisma.subject.create({
      data: {
        code: params.code,
        name: params.name,
        isCoreCurriculum: params.isCoreCurriculum,
        programCodes: params.programCodes,
      },
    });
    subjectIds.push(subjectRow.id);

    const assignment = await prisma.classAssignment.create({
      data: {
        teacherId,
        subjectId: subjectRow.id,
        sectionId,
        schoolYear: YEAR,
        isActive: true,
      },
    });

    for (const term of params.terms) {
      await prisma.grade.create({
        data: {
          studentId,
          classAssignmentId: assignment.id,
          term,
          quarterlyGrade: 88,
          status: "FINALIZED",
          finalizedAt: new Date("2026-10-01T00:00:00Z"),
        },
      });
    }
  }

  await addSubject({
    code: `FLAGSCI${SUFFIX}`,
    name: "Flag Science",
    isCoreCurriculum: true,
    programCodes: ["STE"],
    terms: ["T1", "T2", "T3"],
  });
  await addSubject({
    code: `FLAGRES${SUFFIX}`,
    name: "Flag Research",
    isCoreCurriculum: false,
    programCodes: ["STE"],
    terms: ["T1"],
  });
  await addSubject({
    code: `FLAGMAPEH${SUFFIX}`,
    name: "Flag MAPEH",
    isCoreCurriculum: true,
    programCodes: [],
    terms: [],
  });
});

afterAll(async () => {
  await cleanup();
  if (ORIGINAL_KEY === undefined) delete process.env.ENROLLPRO_API_KEY;
  else process.env.ENROLLPRO_API_KEY = ORIGINAL_KEY;
});

describe("POST /api/integration/sections/:sectionId/sync-grades", () => {
  it("carries isCore and isProgramCore on GRADED, PARTIAL, and NG rows", async () => {
    const res = await request(app)
      .post(`/api/integration/sections/${sectionId}/sync-grades?schoolYear=${YEAR}`)
      .set("x-enrollpro-api-key", API_KEY)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.program).toBe("STE");

    const student = res.body.outcomes[0];
    const byCode = new Map<string, Record<string, unknown>>(
      student.subjectGrades.map((row: Record<string, unknown>) => [String(row.subjectCode), row]),
    );

    expect(byCode.get(`FLAGSCI${SUFFIX}`)).toMatchObject({
      status: "GRADED",
      isCore: true,
      isProgramCore: true,
    });
    expect(byCode.get(`FLAGRES${SUFFIX}`)).toMatchObject({
      status: "PARTIAL",
      isCore: false,
      isProgramCore: true,
    });
    expect(byCode.get(`FLAGMAPEH${SUFFIX}`)).toMatchObject({
      status: "NG",
      isCore: true,
      isProgramCore: false,
    });
  });
});
