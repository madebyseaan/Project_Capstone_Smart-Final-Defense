/**
 * grading-profiles-admin.test.ts — D3 profile configuration.
 * Mocks recomputeStoredGrades to assert active-SY recompute calls.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import { GradingMode, type Term } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { invalidateSchoolYearCache } from "../lib/schoolYearResolver";
import { invalidateGradingModeCache } from "../lib/gradingMode";

const { recomputeMock } = vi.hoisted(() => ({ recomputeMock: vi.fn() }));

vi.mock("../lib/gradeRecalc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/gradeRecalc")>();
  return { ...actual, recomputeStoredGrades: recomputeMock };
});

import {
  GradingProfileAdminError,
  createGradingProfile,
  listGradingProfiles,
  resetGradingProfiles,
  updateGradingProfile,
} from "../lib/gradingProfilesAdmin";
import adminRoutes from "../routes/admin";

const ACTIVE_YEAR = "2109-2110";
const ARCHIVED_YEAR = "2108-2109";
const RESET_YEAR = "2026-2027";
const SUFFIX = Date.now();

const app = express();
app.use(express.json());
app.use("/api/admin", adminRoutes);

const actor = { id: "grading-admin", username: "grading-admin", role: "ADMIN" };
const profileIds: string[] = [];
const subjectIds: string[] = [];
const assignmentIds: string[] = [];
const sectionIds: string[] = [];
let adminUserId = "";
let teacherUserId = "";
let registrarUserId = "";
let teacherId = "";
let activeYearId = "";
let archivedYearId = "";
let resetYearId = "";
let adminToken = "";
let teacherToken = "";
let testStartedAt = new Date();
let originalSettings:
  | { schoolYearId: string | null; currentSchoolYear: string; currentTerm: Term }
  | null = null;

async function makeProfile(data: {
  key: string;
  schoolYear: string;
  ww: number;
  pt: number;
  qa: number;
  templateGroup?: string;
  isDepEdDefault?: boolean;
  source?: string;
}) {
  const profile = await prisma.gradingProfile.create({
    data: {
      key: data.key,
      schoolYear: data.schoolYear,
      writtenWorkWeight: data.ww,
      performanceTaskWeight: data.pt,
      quarterlyAssessWeight: data.qa,
      templateGroup: data.templateGroup ?? "CORE",
      isDepEdDefault: data.isDepEdDefault ?? true,
      source: data.source ?? "SYSTEM",
    },
  });
  profileIds.push(profile.id);
  return profile;
}

beforeAll(async () => {
  testStartedAt = new Date();
  const admin = await prisma.user.create({
    data: { username: `gp-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = admin.id;
  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });
  const teacherUser = await prisma.user.create({
    data: { username: `gp-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  teacherToken = signAccessToken({ id: teacherUser.id, username: teacherUser.username, role: "TEACHER" });
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-GP-${SUFFIX}` },
  });
  teacherId = teacher.id;
  const registrar = await prisma.user.create({
    data: { username: `gp-reg-${SUFFIX}`, password: "hashed", role: "REGISTRAR", status: "ACTIVE" },
  });
  registrarUserId = registrar.id;

  const activeYear = await prisma.schoolYear.create({
    data: { label: ACTIVE_YEAR, externalId: 999001, status: "ACTIVE", gradingMode: "ZERO_BASED" },
  });
  activeYearId = activeYear.id;
  const archivedYear = await prisma.schoolYear.create({
    data: { label: ARCHIVED_YEAR, externalId: 999002, status: "ARCHIVED", gradingMode: "ZERO_BASED", archivedAt: new Date() },
  });
  archivedYearId = archivedYear.id;
  const resetYear = await prisma.schoolYear.create({
    data: { label: RESET_YEAR, externalId: 999003, status: "ACTIVE", gradingMode: "TRANSMUTED" },
  });
  resetYearId = resetYear.id;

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
    update: { schoolYearId: activeYear.id, currentSchoolYear: ACTIVE_YEAR, currentTerm: "T1" },
    create: { id: "main", schoolYearId: activeYear.id, currentSchoolYear: ACTIVE_YEAR, currentTerm: "T1" },
  });

  await makeProfile({ key: "CORE_2026", schoolYear: ACTIVE_YEAR, ww: 20, pt: 50, qa: 30 });
  await makeProfile({ key: "CUSTOM_PROFILE", schoolYear: ACTIVE_YEAR, ww: 30, pt: 40, qa: 30, isDepEdDefault: false, source: "ADMIN" });
  await makeProfile({ key: "ARCHIVED_PROFILE", schoolYear: ARCHIVED_YEAR, ww: 20, pt: 50, qa: 30 });
  await makeProfile({ key: "CORE_2026", schoolYear: RESET_YEAR, ww: 10, pt: 10, qa: 80 });
  await makeProfile({ key: "MAPEH_2026", schoolYear: RESET_YEAR, ww: 20, pt: 60, qa: 20, templateGroup: "PERFORMANCE" });
  await makeProfile({ key: "TLE_2026", schoolYear: RESET_YEAR, ww: 20, pt: 60, qa: 20, templateGroup: "PERFORMANCE" });
  await makeProfile({ key: "CUSTOM_2026", schoolYear: RESET_YEAR, ww: 25, pt: 50, qa: 25, isDepEdDefault: false, source: "ADMIN" });

  const subject = await prisma.subject.create({
    data: {
      code: `GP-SUBJECT-${SUFFIX}`,
      name: "Profile Usage Subject",
      type: "CORE",
      gradingProfileKey: "CORE_2026",
    },
  });
  subjectIds.push(subject.id);
  const section = await prisma.section.create({
    data: { name: `GP-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: ACTIVE_YEAR, status: "ACTIVE" },
  });
  sectionIds.push(section.id);
  const assignment = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId: subject.id,
      sectionId: section.id,
      schoolYear: ACTIVE_YEAR,
      isActive: true,
      gradingProfileKey: "CORE_2026",
    },
  });
  assignmentIds.push(assignment.id);

  invalidateSchoolYearCache();
  invalidateGradingModeCache();
});

beforeEach(() => {
  recomputeMock.mockReset();
  recomputeMock.mockResolvedValue({
    scanned: 1,
    updated: 1,
    unrecomputable: 0,
    durationMs: 1,
    byMode: { [GradingMode.TRANSMUTED]: 0, [GradingMode.ZERO_BASED]: 1 },
  });
});

afterAll(async () => {
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({ where: { id: { in: profileIds } } }).catch(() => {});
  await prisma.auditLog.deleteMany({
    where: { targetType: "GradingProfile", createdAt: { gte: testStartedAt } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({
    where: { id: { in: [adminUserId, teacherUserId, registrarUserId] } },
  }).catch(() => {});
  await prisma.schoolYear.deleteMany({
    where: { id: { in: [activeYearId, archivedYearId, resetYearId] } },
  }).catch(() => {});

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
  invalidateGradingModeCache();
});

function profileByKey(rows: Array<{ key: string }>, key: string): { key: string } | undefined {
  return rows.find((row) => row.key === key);
}

describe("D3 grading profile configuration", () => {
  it("lists profiles with usage counts and admin-only access", async () => {
    const list = await listGradingProfiles(ACTIVE_YEAR);
    expect(list.schoolYear).toEqual({ label: ACTIVE_YEAR, status: "ACTIVE", archived: false });
    const core = list.profiles.find((row) => row.key === "CORE_2026");
    expect(core?.usageCount).toBe(1);

    const adminRes = await request(app)
      .get(`/api/admin/grading-profiles?schoolYear=${ACTIVE_YEAR}`)
      .set({ Authorization: `Bearer ${adminToken}` });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.profiles.some((row: { key: string }) => row.key === "CORE_2026")).toBe(true);

    const teacherRes = await request(app)
      .get(`/api/admin/grading-profiles?schoolYear=${ACTIVE_YEAR}`)
      .set({ Authorization: `Bearer ${teacherToken}` });
    expect(teacherRes.status).toBe(403);
  });

  it("updates weights, marks the profile ADMIN, recomputes once, and audits", async () => {
    const core = await prisma.gradingProfile.findUniqueOrThrow({
      where: { key_schoolYear: { key: "CORE_2026", schoolYear: ACTIVE_YEAR } },
    });

    const result = await updateGradingProfile(
      core.id,
      { writtenWorkWeight: 30, performanceTaskWeight: 40, quarterlyAssessWeight: 30, templateGroup: "CORE" },
      actor,
    );

    expect(result.profile).toMatchObject({
      key: "CORE_2026",
      writtenWorkWeight: 30,
      performanceTaskWeight: 40,
      quarterlyAssessWeight: 30,
      isDepEdDefault: false,
      source: "ADMIN",
      usageCount: 1,
    });
    expect(recomputeMock).toHaveBeenCalledTimes(1);
    expect(recomputeMock).toHaveBeenCalledWith({ schoolYear: ACTIVE_YEAR });
    expect(result.recompute).not.toBeNull();

    const audit = await prisma.auditLog.findFirst({
      where: { targetType: "GradingProfile", targetId: core.id },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.action).toBe("CONFIG");
    expect(audit?.severity).toBe("CRITICAL");
  });

  it("rejects archived years, invalid weights, invalid keys, and duplicates", async () => {
    const archived = await prisma.gradingProfile.findUniqueOrThrow({
      where: { key_schoolYear: { key: "ARCHIVED_PROFILE", schoolYear: ARCHIVED_YEAR } },
    });

    await expect(
      updateGradingProfile(
        archived.id,
        { writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE" },
        actor,
      ),
    ).rejects.toMatchObject({ status: 409, code: "READ_ONLY" });

    await expect(
      updateGradingProfile(
        archived.id,
        { writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 20, templateGroup: "CORE" },
        actor,
      ),
    ).rejects.toMatchObject({ status: 400, code: "INVALID_WEIGHTS" });

    await expect(
      createGradingProfile(
        { key: "bad key", schoolYear: ACTIVE_YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE" },
        actor,
      ),
    ).rejects.toBeInstanceOf(GradingProfileAdminError);

    await expect(
      createGradingProfile(
        { key: "CORE_2026", schoolYear: ACTIVE_YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE" },
        actor,
      ),
    ).rejects.toMatchObject({ status: 409, code: "DUPLICATE_PROFILE" });
  });

  it("creates a custom profile", async () => {
    const created = await createGradingProfile(
      {
        key: "NEW_PROFILE_2026",
        schoolYear: ACTIVE_YEAR,
        writtenWorkWeight: 25,
        performanceTaskWeight: 55,
        quarterlyAssessWeight: 20,
        templateGroup: "PERFORMANCE",
      },
      actor,
    );
    profileIds.push(created.id);
    expect(created).toMatchObject({
      key: "NEW_PROFILE_2026",
      isDepEdDefault: false,
      source: "ADMIN",
      usageCount: 0,
    });
  });

  it("returns 409 NO_BUILT_IN_DEFAULTS when the active year has no built-in defaults", async () => {
    await expect(resetGradingProfiles(actor)).rejects.toMatchObject({
      status: 409,
      code: "NO_BUILT_IN_DEFAULTS",
    });
  });

  it("resets only the active year's DepEd defaults and leaves custom keys alone", async () => {
    const previousSettings = await prisma.systemSettings.findUnique({
      where: { id: "main" },
      select: { schoolYearId: true, currentSchoolYear: true },
    });

    try {
      await prisma.systemSettings.update({
        where: { id: "main" },
        data: { schoolYearId: resetYearId, currentSchoolYear: RESET_YEAR },
      });
      invalidateSchoolYearCache();

      const result = await resetGradingProfiles(actor);
      expect(result.schoolYear).toBe(RESET_YEAR);

      const core = result.profiles.find((row) => row.key === "CORE_2026");
      expect(core).toMatchObject({
        writtenWorkWeight: 20,
        performanceTaskWeight: 50,
        quarterlyAssessWeight: 30,
        isDepEdDefault: true,
        source: "SYSTEM",
      });
      const custom = result.profiles.find((row) => row.key === "CUSTOM_2026");
      expect(custom).toMatchObject({
        writtenWorkWeight: 25,
        performanceTaskWeight: 50,
        quarterlyAssessWeight: 25,
        isDepEdDefault: false,
        source: "ADMIN",
      });

      const audit = await prisma.auditLog.findFirst({
        where: { targetType: "GradingProfile", details: { contains: `Reset ${RESET_YEAR}` } },
        orderBy: { createdAt: "desc" },
      });
      expect(audit?.severity).toBe("CRITICAL");
      expect(profileByKey(result.profiles, "CORE_2026")).toBeTruthy();
    } finally {
      if (previousSettings) {
        await prisma.systemSettings.update({
          where: { id: "main" },
          data: {
            schoolYearId: previousSettings.schoolYearId,
            currentSchoolYear: previousSettings.currentSchoolYear,
          },
        });
      }
      invalidateSchoolYearCache();
    }
  });
});
