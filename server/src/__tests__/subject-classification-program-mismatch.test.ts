/**
 * subject-classification-program-mismatch.test.ts — C5.
 * Section program vs Subject.programCodes, with reason priority and no writes
 * to classes/grades.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { applyAtlasSubjectClassification } from "../lib/subjectClassificationSync";

const YEAR = "2110-2111";
const SUFFIX = Date.now();
const subjectIds: string[] = [];
const sectionIds: string[] = [];
const assignmentIds: string[] = [];
let userId = "";
let teacherUserId = "";
let teacherId = "";

async function makeSubject(
  code: string,
  programCodes: string[],
  extra: { retiredAt?: Date | null } = {},
) {
  const subject = await prisma.subject.create({
    data: {
      code,
      name: `Program Mismatch ${code}`,
      type: "CORE",
      programCodes,
      retiredAt: extra.retiredAt ?? null,
    },
  });
  subjectIds.push(subject.id);
  return subject;
}

async function makeSection(name: string, program: string) {
  const section = await prisma.section.create({
    data: {
      name: `PM-${name}-${SUFFIX}`,
      gradeLevel: "GRADE_7",
      schoolYear: YEAR,
      program,
      status: "ACTIVE",
    },
  });
  sectionIds.push(section.id);
  return section;
}

async function assign(subjectId: string, sectionId: string) {
  const assignment = await prisma.classAssignment.create({
    data: { teacherId, subjectId, sectionId, schoolYear: YEAR, isActive: true },
  });
  assignmentIds.push(assignment.id);
  return assignment;
}

function subjectPayload(code: string, extra: Record<string, unknown> = {}) {
  return {
    id: 1,
    code,
    name: `ATLAS ${code}`,
    isActive: true,
    gradingProfile: "CORE_2026",
    programCodes: [],
    isCoreCurriculum: true,
    ...extra,
  };
}

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: { username: `pm-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  userId = admin.id;
  const teacherUser = await prisma.user.create({
    data: { username: `pm-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-PM-${SUFFIX}` },
  });
  teacherId = teacher.id;

  await prisma.gradingProfile.createMany({
    data: [
      { key: "CORE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE", source: "SYSTEM" },
      { key: "MAPEH_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
    ],
  });

  const spaSection = await makeSection("SPA", "SPA");
  const regularSection = await makeSection("REGULAR", "REGULAR");

  const regularSubject = await makeSubject(`PM-REG-${SUFFIX}`, ["REGULAR"]);
  await assign(regularSubject.id, spaSection.id);

  const spaSubject = await makeSubject(`PM-SPA-${SUFFIX}`, ["SPA"]);
  await assign(spaSubject.id, regularSection.id);

  const allSubject = await makeSubject(`PM-ALL-${SUFFIX}`, []);
  await assign(allSubject.id, spaSection.id);

  const prioritySubject = await makeSubject(`PM-PRIORITY-${SUFFIX}`, ["REGULAR"]);
  await assign(prioritySubject.id, spaSection.id);

  const retiredSubject = await makeSubject(`PM-RETIRED-${SUFFIX}`, ["REGULAR"], {
    retiredAt: new Date(),
  });
  await assign(retiredSubject.id, spaSection.id);
});

afterAll(async () => {
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.auditLog.deleteMany({
    where: { targetType: "SubjectClassification", targetId: { in: subjectIds } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [userId, teacherUserId] } } }).catch(() => {});
});

describe("C5 program mismatch", () => {
  it("flags out-of-program assignments without blocking or archiving anything", async () => {
    const result = await applyAtlasSubjectClassification(
      prisma,
      {
        subjectCatalogVersion: "2026.1",
        subjects: [
          subjectPayload(`PM-REG-${SUFFIX}`, { programCodes: ["REGULAR"] }),
          subjectPayload(`PM-SPA-${SUFFIX}`, {
            gradingProfile: "MAPEH_2026",
            programCodes: ["SPA"],
            isCoreCurriculum: false,
          }),
          subjectPayload(`PM-ALL-${SUFFIX}`, { programCodes: [] }),
          subjectPayload(`PM-PRIORITY-${SUFFIX}`, {
            gradingProfile: "NOPE_2026",
            programCodes: ["REGULAR"],
          }),
          subjectPayload(`PM-RETIRED-${SUFFIX}`, { programCodes: ["REGULAR"] }),
        ],
      },
      { schoolYear: YEAR },
    );

    expect(result.programMismatch).toBe(2);

    const [regularSubject, spaSubject, allSubject, prioritySubject, retiredSubject] =
      await Promise.all([
        prisma.subject.findUniqueOrThrow({ where: { code: `PM-REG-${SUFFIX}` } }),
        prisma.subject.findUniqueOrThrow({ where: { code: `PM-SPA-${SUFFIX}` } }),
        prisma.subject.findUniqueOrThrow({ where: { code: `PM-ALL-${SUFFIX}` } }),
        prisma.subject.findUniqueOrThrow({ where: { code: `PM-PRIORITY-${SUFFIX}` } }),
        prisma.subject.findUniqueOrThrow({ where: { code: `PM-RETIRED-${SUFFIX}` } }),
      ]);

    expect(regularSubject).toMatchObject({
      needsReview: true,
      needsReviewReason: "PROGRAM_MISMATCH",
    });
    expect(spaSubject).toMatchObject({
      needsReview: true,
      needsReviewReason: "PROGRAM_MISMATCH",
    });
    expect(allSubject.needsReview).toBe(false);
    expect(allSubject.needsReviewReason).toBeNull();
    expect(prioritySubject).toMatchObject({
      needsReview: true,
      needsReviewReason: "UNKNOWN_PROFILE",
    });
    expect(retiredSubject.needsReview).toBe(false);
    expect(retiredSubject.needsReviewReason).toBeNull();

    const assignments = await prisma.classAssignment.findMany({
      where: { id: { in: assignmentIds } },
    });
    expect(assignments.every((assignment) => assignment.isActive)).toBe(true);
    expect(await prisma.grade.count({ where: { classAssignmentId: { in: assignmentIds } } })).toBe(0);
  });
});
