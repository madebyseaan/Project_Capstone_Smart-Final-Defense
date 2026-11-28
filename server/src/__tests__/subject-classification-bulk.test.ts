/**
 * subject-classification-bulk.test.ts — D1.2 bulk-approve recompute batching.
 * Mocks recomputeStoredGrades so the call count is observable.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import type { Term } from "@prisma/client";
import { GradingMode } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { invalidateSchoolYearCache } from "../lib/schoolYearResolver";
import { invalidateGradingModeCache } from "../lib/gradingMode";

const { recomputeMock } = vi.hoisted(() => ({ recomputeMock: vi.fn() }));

vi.mock("../lib/gradeRecalc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/gradeRecalc")>();
  return { ...actual, recomputeStoredGrades: recomputeMock };
});

import { bulkApproveSubjectClassifications } from "../lib/subjectClassificationReview";

const YEAR = "2108-2109";
const SUFFIX = Date.now();
const ORIGINAL_MODE = process.env.SUBJECT_CLASSIFICATION_MODE;

const subjectIds: string[] = [];
const assignmentIds: string[] = [];
const sectionIds: string[] = [];
let userId = "";
let teacherUserId = "";
let teacherId = "";
let studentId = "";
let activeYearId = "";
let originalSettings:
  | { schoolYearId: string | null; currentSchoolYear: string; currentTerm: Term }
  | null = null;
const gradedIds: string[] = [];
const ungradedIds: string[] = [];

beforeAll(async () => {
  process.env.SUBJECT_CLASSIFICATION_MODE = "ATLAS";

  const user = await prisma.user.create({
    data: { username: `bulk-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  userId = user.id;
  const teacherUser = await prisma.user.create({
    data: { username: `bulk-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-BULK-${SUFFIX}` },
  });
  teacherId = teacher.id;

  const activeYear = await prisma.schoolYear.create({
    data: { label: YEAR, externalId: 998001, status: "ACTIVE", gradingMode: "ZERO_BASED" },
  });
  activeYearId = activeYear.id;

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
    update: { schoolYearId: activeYear.id, currentSchoolYear: YEAR, currentTerm: "T1" },
    create: { id: "main", schoolYearId: activeYear.id, currentSchoolYear: YEAR, currentTerm: "T1" },
  });

  await prisma.gradingProfile.createMany({
    data: [
      { key: "CORE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE", source: "SYSTEM" },
      { key: "MAPEH_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
    ],
  });

  const section = await prisma.section.create({
    data: { name: `BULK-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionIds.push(section.id);

  const student = await prisma.student.create({
    data: { lrn: `LRN-BULK-${SUFFIX}`, firstName: "Bulk", lastName: "Test" },
  });
  studentId = student.id;

  for (let i = 1; i <= 3; i += 1) {
    const subject = await prisma.subject.create({
      data: {
        code: `BULK-GRADED-${i}-${SUFFIX}`,
        name: `Bulk Graded ${i}`,
        type: "CORE",
        gradingProfileKey: "MAPEH_2026",
        declaredGradingProfileKey: "CORE_2026",
        classificationSource: "INFERRED",
        needsReview: true,
        needsReviewReason: "RECLASSIFICATION_PENDING",
      },
    });
    subjectIds.push(subject.id);
    gradedIds.push(subject.id);
    const assignment = await prisma.classAssignment.create({
      data: {
        teacherId,
        subjectId: subject.id,
        sectionId: section.id,
        schoolYear: YEAR,
        isActive: true,
        gradingProfileKey: "MAPEH_2026",
      },
    });
    assignmentIds.push(assignment.id);
    await prisma.grade.create({
      data: {
        studentId: student.id,
        classAssignmentId: assignment.id,
        term: "T1",
        writtenWorkPS: 70,
        perfTaskPS: 80,
        quarterlyAssessPS: 90,
        initialGrade: 80,
        quarterlyGrade: 80,
        status: "DRAFT",
      },
    });
  }

  for (let i = 1; i <= 2; i += 1) {
    const subject = await prisma.subject.create({
      data: {
        code: `BULK-UNGRADED-${i}-${SUFFIX}`,
        name: `Bulk Ungraded ${i}`,
        type: "CORE",
        declaredGradingProfileKey: "CORE_2026",
        classificationSource: "INFERRED",
        needsReview: true,
        needsReviewReason: "RECLASSIFICATION_PENDING",
      },
    });
    subjectIds.push(subject.id);
    ungradedIds.push(subject.id);
  }

  invalidateSchoolYearCache();
  invalidateGradingModeCache();
});

beforeEach(() => {
  recomputeMock.mockReset();
  recomputeMock.mockResolvedValue({
    scanned: 3,
    updated: 3,
    unrecomputable: 0,
    durationMs: 1,
    byMode: { [GradingMode.TRANSMUTED]: 0, [GradingMode.ZERO_BASED]: 3 },
  });
});

afterAll(async () => {
  process.env.SUBJECT_CLASSIFICATION_MODE = ORIGINAL_MODE;
  if (ORIGINAL_MODE === undefined) delete process.env.SUBJECT_CLASSIFICATION_MODE;

  await prisma.grade.deleteMany({ where: { classAssignmentId: { in: assignmentIds } } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.auditLog.deleteMany({
    where: { targetType: "SubjectClassification", targetId: { in: subjectIds } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [userId, teacherUserId] } } }).catch(() => {});
  await prisma.schoolYear.deleteMany({ where: { id: activeYearId } }).catch(() => {});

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

const actor = { id: "test-admin", username: "test-admin", role: "ADMIN" };

describe("D1.2 bulk approve recompute", () => {
  it("recomputes once for a batch with graded subjects", async () => {
    const result = await bulkApproveSubjectClassifications(gradedIds, actor);

    expect(result.counts).toEqual({ approved: 3, skipped: 0, failed: 0 });
    expect(recomputeMock).toHaveBeenCalledTimes(1);
    expect(recomputeMock).toHaveBeenCalledWith({ schoolYear: YEAR });
    expect(result.recompute).toMatchObject({ scanned: 3, updated: 3 });
  });

  it("does not recompute when no approved subject has active-year grades", async () => {
    const result = await bulkApproveSubjectClassifications(ungradedIds, actor);

    expect(result.counts).toEqual({ approved: 2, skipped: 0, failed: 0 });
    expect(recomputeMock).not.toHaveBeenCalled();
    expect(result.recompute).toBeNull();
  });
});
