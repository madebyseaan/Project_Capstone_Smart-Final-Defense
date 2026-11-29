/**
 * grading-config-usage.test.ts — additive usageCount on GET /admin/grading-config.
 * Read-only display hint; weights behavior is untouched.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import type { Term } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { invalidateSchoolYearCache } from "../lib/schoolYearResolver";
import adminRoutes from "../routes/admin";

const YEAR = "2112-2113";
const SUFFIX = Date.now();
const app = express();
app.use(express.json());
app.use("/api/admin", adminRoutes);

const subjectIds: string[] = [];
const sectionIds: string[] = [];
const assignmentIds: string[] = [];
let userId = "";
let teacherUserId = "";
let teacherId = "";
let yearId = "";
let token = "";
let originalSettings:
  | { schoolYearId: string | null; currentSchoolYear: string; currentTerm: Term }
  | null = null;

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: { username: `usage-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  userId = admin.id;
  token = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });
  const teacherUser = await prisma.user.create({
    data: { username: `usage-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-USAGE-${SUFFIX}` },
  });
  teacherId = teacher.id;

  const year = await prisma.schoolYear.create({
    data: { label: YEAR, externalId: 999101, status: "ACTIVE" },
  });
  yearId = year.id;
  const settings = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { schoolYearId: true, currentSchoolYear: true, currentTerm: true },
  });
  originalSettings = {
    schoolYearId: settings?.schoolYearId ?? null,
    currentSchoolYear: settings?.currentSchoolYear ?? "",
    currentTerm: settings?.currentTerm ?? "T1",
  };
  await prisma.systemSettings.upsert({
    where: { id: "main" },
    update: { schoolYearId: year.id, currentSchoolYear: YEAR, currentTerm: "T1" },
    create: { id: "main", schoolYearId: year.id, currentSchoolYear: YEAR, currentTerm: "T1" },
  });

  const section = await prisma.section.create({
    data: { name: `USAGE-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionIds.push(section.id);

  async function assign(type: "CORE" | "MATH_SCIENCE", suffix: string, withAssignment: boolean) {
    const subject = await prisma.subject.create({
      data: { code: `USAGE-${suffix}-${SUFFIX}`, name: `Usage ${suffix}`, type },
    });
    subjectIds.push(subject.id);
    if (withAssignment) {
      const assignment = await prisma.classAssignment.create({
        data: {
          teacherId,
          subjectId: subject.id,
          sectionId: section.id,
          schoolYear: YEAR,
          isActive: true,
        },
      });
      assignmentIds.push(assignment.id);
    }
  }

  await assign("CORE", "CORE-USED", true);
  await assign("CORE", "CORE-UNUSED", false);
  await assign("MATH_SCIENCE", "MATHSCI-USED", true);

  invalidateSchoolYearCache();
});

afterAll(async () => {
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [userId, teacherUserId] } } }).catch(() => {});
  await prisma.schoolYear.deleteMany({ where: { id: yearId } }).catch(() => {});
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
  invalidateSchoolYearCache();
});

describe("GET /admin/grading-config usageCount", () => {
  it("counts subjects with an active-year assignment per type", async () => {
    const response = await request(app)
      .get("/api/admin/grading-config")
      .set({ Authorization: `Bearer ${token}` });

    expect(response.status).toBe(200);
    const configs = response.body.configs as Array<{
      subjectType: string;
      usageCount: number;
      subjects: Array<{ code: string; name: string }>;
    }>;
    const byType = Object.fromEntries(configs.map((config) => [config.subjectType, config.usageCount]));

    // H1.1: every group is returned so the UI can always render Core, MAPEH,
    // and TLE, including groups with zero active-year subjects.
    expect(configs.map((config) => config.subjectType).sort()).toEqual([
      "CORE",
      "MAPEH",
      "MATH_SCIENCE",
      "TLE",
    ]);

    expect(byType.CORE).toBe(1);
    expect(byType.MATH_SCIENCE).toBe(1);
    expect(byType.MAPEH).toBe(0);
    expect(byType.TLE).toBe(0);

    const core = configs.find((config) => config.subjectType === "CORE");
    expect(core?.subjects.map((subject) => subject.name)).toEqual([
      "Usage CORE-USED",
    ]);
    const mathScience = configs.find((config) => config.subjectType === "MATH_SCIENCE");
    expect(mathScience?.subjects.map((subject) => subject.name)).toEqual([
      "Usage MATHSCI-USED",
    ]);
    const mapeh = configs.find((config) => config.subjectType === "MAPEH");
    expect(mapeh?.subjects).toEqual([]);
  });
});
