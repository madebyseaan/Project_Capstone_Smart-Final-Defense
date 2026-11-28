/**
 * grading-weights-loader.test.ts — B4 mode-aware runtime loader.
 *
 * LEGACY must not read profiles; DUAL returns legacy and logs one mismatch;
 * ATLAS prefers the assignment snapshot, then the subject key, then legacy.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import {
  resetWeightMismatchWarningsForTests,
  resolveEffectiveWeightsForClassAssignment,
} from "../lib/gradingWeights";

const YEAR = "2099-2100";
const SUBJECT_PROFILE = "RESOLVER_SUBJECT_2099";
const ASSIGNMENT_PROFILE = "RESOLVER_ASSIGNMENT_2099";
const ORIGINAL_MODE = process.env.SUBJECT_CLASSIFICATION_MODE;

let adminUserId = "";
let teacherUserId = "";
let teacherId = "";
let subjectId = "";
let sectionId = "";
let classAssignmentId = "";
let originalCoreConfig: {
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  isDepEdDefault: boolean;
} | null = null;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  const suffix = Date.now();

  const user = await prisma.user.create({
    data: { username: `resolver-admin-${suffix}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = user.id;

  const teacherUser = await prisma.user.create({
    data: { username: `resolver-teacher-${suffix}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-RESOLVER-${suffix}` },
  });
  teacherId = teacher.id;

  const subject = await prisma.subject.create({
    data: {
      code: `RESOLVER-${suffix}`,
      name: "Resolver Subject",
      type: "CORE",
      gradingProfileKey: SUBJECT_PROFILE,
    },
  });
  subjectId = subject.id;

  const section = await prisma.section.create({
    data: { name: `RESOLVER-${suffix}`, gradeLevel: "GRADE_7", schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionId = section.id;

  const assignment = await prisma.classAssignment.create({
    data: { teacherId, subjectId, sectionId, schoolYear: YEAR, isActive: true },
  });
  classAssignmentId = assignment.id;

  await prisma.gradingProfile.createMany({
    data: [
      {
        key: SUBJECT_PROFILE,
        schoolYear: YEAR,
        writtenWorkWeight: 10,
        performanceTaskWeight: 60,
        quarterlyAssessWeight: 30,
        templateGroup: "CORE",
        source: "SYSTEM",
      },
      {
        key: ASSIGNMENT_PROFILE,
        schoolYear: YEAR,
        writtenWorkWeight: 25,
        performanceTaskWeight: 55,
        quarterlyAssessWeight: 20,
        templateGroup: "CORE",
        source: "SYSTEM",
      },
    ],
  });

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
});

beforeEach(() => {
  warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
  resetWeightMismatchWarningsForTests();
});

afterEach(() => {
  warnSpy.mockRestore();
  if (ORIGINAL_MODE === undefined) delete process.env.SUBJECT_CLASSIFICATION_MODE;
  else process.env.SUBJECT_CLASSIFICATION_MODE = ORIGINAL_MODE;
});

afterAll(async () => {
  await prisma.classAssignment.deleteMany({ where: { id: classAssignmentId } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [adminUserId, teacherUserId] } } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({
    where: { key: { in: [SUBJECT_PROFILE, ASSIGNMENT_PROFILE] }, schoolYear: YEAR },
  }).catch(() => {});

  await prisma.gradingConfig.deleteMany({ where: { subjectType: "CORE" } }).catch(() => {});
  if (originalCoreConfig) {
    await prisma.gradingConfig.create({
      data: { subjectType: "CORE", ...originalCoreConfig },
    }).catch(() => {});
  }
});

describe("resolveEffectiveWeightsForClassAssignment", () => {
  it("LEGACY uses the subject-type config with no profile read", async () => {
    delete process.env.SUBJECT_CLASSIFICATION_MODE;

    const resolved = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: null });
    expect(resolved.mismatch).toBeUndefined();
  });

  it("DUAL returns legacy weights and logs the mismatch once", async () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "DUAL";

    const first = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
    expect(first).toMatchObject({
      ww: 20,
      pt: 50,
      qa: 30,
      source: "subject-type",
      profileKey: SUBJECT_PROFILE,
    });
    expect(first.mismatch).toEqual({
      legacy: { ww: 20, pt: 50, qa: 30 },
      profile: { ww: 10, pt: 60, qa: 30 },
    });

    await resolveEffectiveWeightsForClassAssignment(classAssignmentId);

    const mismatchWarnings = warnSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes("DUAL weight mismatch"),
    );
    expect(mismatchWarnings).toHaveLength(1);
  });

  it("ATLAS uses the subject profile", async () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "ATLAS";

    const resolved = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
    expect(resolved).toMatchObject({
      ww: 10,
      pt: 60,
      qa: 30,
      source: "grading-profile",
      profileKey: SUBJECT_PROFILE,
    });
  });

  it("ATLAS prefers the class-assignment snapshot", async () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "ATLAS";
    await prisma.classAssignment.update({
      where: { id: classAssignmentId },
      data: { gradingProfileKey: ASSIGNMENT_PROFILE },
    });

    const resolved = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
    expect(resolved).toMatchObject({
      ww: 25,
      pt: 55,
      qa: 20,
      source: "grading-profile",
      profileKey: ASSIGNMENT_PROFILE,
    });

    await prisma.classAssignment.update({
      where: { id: classAssignmentId },
      data: { gradingProfileKey: null },
    });
  });

  it("ATLAS falls back to legacy for an unknown profile key", async () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "ATLAS";
    await prisma.subject.update({
      where: { id: subjectId },
      data: { gradingProfileKey: "MISSING_PROFILE_2099" },
    });

    const resolved = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: null });

    await prisma.subject.update({
      where: { id: subjectId },
      data: { gradingProfileKey: SUBJECT_PROFILE },
    });
  });

  it("ATLAS gives a subject override precedence", async () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "ATLAS";
    await prisma.subject.update({
      where: { id: subjectId },
      data: { writtenWorkWeight: 40, perfTaskWeight: 40, quarterlyAssessWeight: 20 },
    });

    const resolved = await resolveEffectiveWeightsForClassAssignment(classAssignmentId);
    expect(resolved).toMatchObject({ ww: 40, pt: 40, qa: 20, source: "subject-override", profileKey: null });

    await prisma.subject.update({
      where: { id: subjectId },
      data: { writtenWorkWeight: null, perfTaskWeight: null, quarterlyAssessWeight: null },
    });
  });

  it("returns the generic fallback for a missing assignment", async () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "ATLAS";

    const resolved = await resolveEffectiveWeightsForClassAssignment("missing-assignment-id");
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "generic-fallback", profileKey: null });
    expect(resolved.updatedAt).toBeNull();
  });
});
