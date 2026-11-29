/**
 * subject-classification-audit.test.ts â€” A6 read-only audit.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { auditSubjectClassification } from "../lib/subjectClassificationAudit";

const YEAR = "2111-2112";
const OTHER_YEAR = "2110-2111";
const SUFFIX = Date.now();
const subjectIds: string[] = [];
const sectionIds: string[] = [];
const assignmentIds: string[] = [];
let userId = "";
let teacherUserId = "";
let teacherId = "";

async function makeSubject(
  code: string,
  type: "CORE" | "MAPEH",
  data: {
    gradingProfileKey?: string | null;
    programCodes?: string[];
    needsReview?: boolean;
    needsReviewReason?: string | null;
    retiredAt?: Date | null;
  } = {},
) {
  const subject = await prisma.subject.create({
    data: {
      code,
      name: `Audit ${code}`,
      type,
      gradingProfileKey: data.gradingProfileKey ?? null,
      programCodes: data.programCodes ?? [],
      needsReview: data.needsReview ?? false,
      needsReviewReason: data.needsReviewReason ?? null,
      retiredAt: data.retiredAt ?? null,
    },
  });
  subjectIds.push(subject.id);
  return subject;
}

async function makeSection(name: string, program: string, schoolYear: string) {
  const section = await prisma.section.create({
    data: { name: `AUD-${name}-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear, program, status: "ACTIVE" },
  });
  sectionIds.push(section.id);
  return section;
}

async function assign(subjectId: string, sectionId: string, schoolYear: string) {
  const assignment = await prisma.classAssignment.create({
    data: { teacherId, subjectId, sectionId, schoolYear, isActive: true },
  });
  assignmentIds.push(assignment.id);
  return assignment;
}

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: { username: `audit-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  userId = admin.id;
  const teacherUser = await prisma.user.create({
    data: { username: `audit-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-AUD-${SUFFIX}` },
  });
  teacherId = teacher.id;

  const regularSection = await makeSection("REGULAR", "REGULAR", YEAR);
  const spaSection = await makeSection("SPA", "SPA", YEAR);
  const otherSection = await makeSection("OTHER", "REGULAR", OTHER_YEAR);

  const regular = await makeSubject(`AUD-REG-${SUFFIX}`, "CORE", {
    gradingProfileKey: "CORE_2026",
    programCodes: [],
  });
  await assign(regular.id, regularSection.id, YEAR);

  const spa = await makeSubject(`AUD-SPA-${SUFFIX}`, "MAPEH", {
    gradingProfileKey: "MAPEH_2026",
    programCodes: ["SPA"],
    needsReview: true,
    needsReviewReason: "PROGRAM_MISMATCH",
  });
  await assign(spa.id, regularSection.id, YEAR);

  const missing = await makeSubject(`AUD-MISSING-${SUFFIX}`, "CORE", {
    needsReview: true,
    needsReviewReason: "UNKNOWN_PROFILE",
  });
  await assign(missing.id, spaSection.id, YEAR);

  const retired = await makeSubject(`AUD-RETIRED-${SUFFIX}`, "CORE", {
    retiredAt: new Date(),
  });
  await assign(retired.id, spaSection.id, YEAR);

  await makeSubject(`SPFL_AUD_${SUFFIX}`, "CORE", {
    needsReview: true,
    needsReviewReason: "MISSING_CLASSIFICATION",
  });

  const historical = await makeSubject(`AUD-HIST-${SUFFIX}`, "CORE", {
    gradingProfileKey: "CORE_2026",
  });
  await assign(historical.id, otherSection.id, OTHER_YEAR);
});

afterAll(async () => {
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [userId, teacherUserId] } } }).catch(() => {});
});

describe("A6 subject classification audit", () => {
  it("reports counts, coverage, missing profiles, mismatches, and special codes", async () => {
    const assignmentBefore = await prisma.classAssignment.findFirstOrThrow({
      where: { id: { in: assignmentIds } },
      orderBy: { id: "asc" },
    });

    const report = await auditSubjectClassification(prisma, { schoolYear: YEAR });

    expect(report.schoolYear).toBe(YEAR);
    expect(report.subjects).toBeGreaterThanOrEqual(6);
    expect(report.activeYearSubjectCount).toBe(4);
    expect(report.activeYearSubjectCodes).toEqual(
      [
        `AUD-MISSING-${SUFFIX}`,
        `AUD-REG-${SUFFIX}`,
        `AUD-RETIRED-${SUFFIX}`,
        `AUD-SPA-${SUFFIX}`,
      ].sort(),
    );

    expect(report.counts.byType.CORE).toBeGreaterThanOrEqual(5);
    expect(report.counts.byType.MAPEH).toBeGreaterThanOrEqual(1);
    expect(report.counts.byProfile.CORE_2026).toBeGreaterThanOrEqual(2);
    expect(report.counts.byProfile.MAPEH_2026).toBeGreaterThanOrEqual(1);
    expect(report.counts.byProfile.null).toBeGreaterThanOrEqual(3);
    expect(report.counts.bySource.INFERRED).toBeGreaterThanOrEqual(6);
    expect(report.counts.byReviewReason.null).toBeGreaterThanOrEqual(3);
    expect(report.counts.byReviewReason.PROGRAM_MISMATCH).toBeGreaterThanOrEqual(1);
    expect(report.counts.byReviewReason.UNKNOWN_PROFILE).toBeGreaterThanOrEqual(1);
    expect(report.counts.byReviewReason.MISSING_CLASSIFICATION).toBeGreaterThanOrEqual(1);
    expect(report.counts.retired).toBeGreaterThanOrEqual(1);

    expect(report.activeSubjectsWithoutProfile.map((row) => row.code)).toEqual([
      `AUD-MISSING-${SUFFIX}`,
    ]);
    expect(report.programMismatches.map((row) => row.code)).toEqual([`AUD-SPA-${SUFFIX}`]);
    expect(report.programMismatches[0]).toMatchObject({
      programCodes: ["SPA"],
      sectionPrograms: ["REGULAR"],
    });

    expect(report.specialCodesWithoutProfile.map((row) => row.code)).toContain(
      `SPFL_AUD_${SUFFIX}`,
    );
    const special = report.specialCodesWithoutProfile.find(
      (row) => row.code === `SPFL_AUD_${SUFFIX}`,
    );
    expect(special?.activeThisYear).toBe(false);

    const assignmentAfter = await prisma.classAssignment.findUniqueOrThrow({
      where: { id: assignmentBefore.id },
    });
    expect(assignmentAfter.updatedAt.getTime()).toBe(assignmentBefore.updatedAt.getTime());
  });
});
