/**
 * subject-grade-levels-sync.test.ts — C2b.
 *
 * Grade-level expansion/retirement: one row per listed grade, no base-code
 * row, retirement keeps history, returned grades reactivate, version gating,
 * and rotating Science remains core. Runs only on the *_test DB.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { GradeLevel, SubjectType } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { syncSubjectGradeLevels } from "../lib/subjectGradeLevelsSync";
import { applyAtlasSubjectClassification } from "../lib/subjectClassificationSync";
import { finalizeSubjectRows } from "../lib/promotion";
import { resolveSubjectName } from "../lib/atlasUtils";
import { computeDisplayName } from "../lib/subjectDisplay";

const YEAR = "2105-2106";
const SUFFIX = Date.now();
const CATALOG_VERSION = "2026.1";
const PROFILE_KEYS = ["CORE_2026", "MAPEH_2026", "TLE_2026"];
const PREFIX = `GLFLOW${SUFFIX}`;
const PARENT_PREFIX = `GLPARENT${SUFFIX}`;
const HG_PREFIX = `HGFLOW${SUFFIX}`;

const subjectIds = new Set<string>();
const assignmentIds: string[] = [];
const sectionIds: string[] = [];
let userId = "";
let teacherUserId = "";
let teacherId = "";
let studentId = "";
let gradeId = "";
let testStartedAt = new Date();

async function trackSubjectsWithPrefixes(...prefixes: string[]): Promise<void> {
  const rows = await prisma.subject.findMany({
    where: { OR: prefixes.map((prefix) => ({ code: { startsWith: prefix } })) },
    select: { id: true },
  });
  for (const row of rows) subjectIds.add(row.id);
}

beforeAll(async () => {
  testStartedAt = new Date();

  const admin = await prisma.user.create({
    data: { username: `gl-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  userId = admin.id;
  const teacherUser = await prisma.user.create({
    data: { username: `gl-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-GL-${SUFFIX}` },
  });
  teacherId = teacher.id;

  await prisma.gradingProfile.createMany({
    data: [
      { key: "CORE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE", source: "SYSTEM" },
      { key: "MAPEH_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
      { key: "TLE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
    ],
  });
});

afterAll(async () => {
  await prisma.grade.deleteMany({ where: { id: gradeId } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: [...subjectIds] } } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({
    where: { schoolYear: YEAR, key: { in: PROFILE_KEYS } },
  }).catch(() => {});
  await prisma.auditLog.deleteMany({
    where: { target: "Subject", targetType: "SubjectClassification", createdAt: { gte: testStartedAt } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [userId, teacherUserId] } } }).catch(() => {});
});

function envelope(version: string | undefined, subjects: unknown[]) {
  return {
    ...(version === undefined ? {} : { subjectCatalogVersion: version }),
    subjects,
  };
}

function gradeSubject(code: string, gradeLevels: number[], extra: Record<string, unknown> = {}) {
  return {
    id: 1,
    code,
    name: "ATLAS NAME IGNORED",
    isActive: true,
    gradingProfile: "CORE_2026",
    programCodes: [],
    isCoreCurriculum: true,
    learningArea: { code: "CORE", label: "Core" },
    effectiveFrom: "2026-2027",
    gradeLevels,
    ...extra,
  };
}

function expand(payload: unknown) {
  return syncSubjectGradeLevels(prisma, payload, { schoolYear: YEAR });
}

describe("C2b grade-level expansion", () => {
  it("creates one row per listed grade and no base row", async () => {
    await trackSubjectsWithPrefixes(PREFIX);
    const result = await expand(
      envelope(CATALOG_VERSION, [gradeSubject(PREFIX, [7, 8, 9, 10])]),
    );

    expect(result).toMatchObject({ version: CATALOG_VERSION, applied: true, created: 4, retired: 0 });

    const rows = await prisma.subject.findMany({
      where: { code: { in: [PREFIX, `${PREFIX}7`, `${PREFIX}8`, `${PREFIX}9`, `${PREFIX}10`] } },
      orderBy: { code: "asc" },
    });
    expect(rows.map((row) => row.code).sort()).toEqual(
      [`${PREFIX}10`, `${PREFIX}7`, `${PREFIX}8`, `${PREFIX}9`].sort(),
    );
    expect(rows.some((row) => row.code === PREFIX)).toBe(false);

    for (const row of rows) {
      const grade = Number(row.code.slice(PREFIX.length));
      const expectedName = resolveSubjectName(row.code, `GRADE_${grade}` as GradeLevel);
      expect(row.name).toBe(expectedName);
      expect(row.displayName).toBe(computeDisplayName(row.code, expectedName));
      expect(row.type).toBe("CORE");
      expect(row.gradingProfileKey).toBe("CORE_2026");
      expect(row.classificationSource).toBe("ATLAS");
      expect(row.programCodes).toEqual([]);
      expect(row.isCoreCurriculum).toBe(true);
      expect(row.retiredAt).toBeNull();
    }

    // The C2a pass sees the new rows already classified.
    const classified = await applyAtlasSubjectClassification(
      prisma,
      envelope(CATALOG_VERSION, [gradeSubject(PREFIX, [7, 8, 9, 10])]),
      { schoolYear: YEAR },
    );
    expect(classified.updated).toBe(0);
    await trackSubjectsWithPrefixes(PREFIX);
  });

  it("retires dropped grades, keeps history, and reactivates a returned grade", async () => {
    const section = await prisma.section.create({
      data: { name: `GL-${SUFFIX}`, gradeLevel: "GRADE_8", schoolYear: YEAR, status: "ACTIVE" },
    });
    sectionIds.push(section.id);
    const assignment = await prisma.classAssignment.create({
      data: {
        teacherId,
        subjectId: (await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}8` } })).id,
        sectionId: section.id,
        schoolYear: YEAR,
        isActive: true,
      },
    });
    assignmentIds.push(assignment.id);
    const student = await prisma.student.create({
      data: { lrn: `LRN-GL-${SUFFIX}`, firstName: "Grade", lastName: "Levels" },
    });
    studentId = student.id;
    const grade = await prisma.grade.create({
      data: {
        studentId: student.id,
        classAssignmentId: assignment.id,
        term: "T1",
        writtenWorkPS: 70,
        perfTaskPS: 80,
        quarterlyAssessPS: 90,
        initialGrade: 81,
        quarterlyGrade: 84,
        status: "DRAFT",
      },
    });
    gradeId = grade.id;

    const retired = await expand(
      envelope(CATALOG_VERSION, [gradeSubject(PREFIX, [7, 9])]),
    );
    expect(retired).toMatchObject({ created: 0, retired: 2, reactivated: 0 });

    const grade8 = await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}8` } });
    const grade10 = await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}10` } });
    expect(grade8.retiredAt).toBeTruthy();
    expect(grade8.retiredReason).toBe("ATLAS_GRADE_REMOVED");
    expect(grade10.retiredAt).toBeTruthy();

    // History survives retirement.
    expect(await prisma.subject.count({ where: { id: grade8.id } })).toBe(1);
    expect(await prisma.grade.count({ where: { id: gradeId } })).toBe(1);
    const assignmentAfter = await prisma.classAssignment.findUniqueOrThrow({
      where: { id: assignment.id },
    });
    expect(assignmentAfter.isActive).toBe(true);

    const reactivated = await expand(
      envelope(CATALOG_VERSION, [gradeSubject(PREFIX, [7, 8, 9])]),
    );
    expect(reactivated).toMatchObject({ created: 0, retired: 0, reactivated: 1 });

    const grade8After = await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}8` } });
    expect(grade8After.retiredAt).toBeNull();
    expect(grade8After.retiredReason).toBeNull();
    const grade10After = await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}10` } });
    expect(grade10After.retiredAt).toBeTruthy();

    const audits = await prisma.auditLog.findMany({
      where: {
        target: "Subject",
        targetType: "SubjectClassification",
        targetId: { in: [grade8.id, grade10.id] },
      },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.some((row) => row.details.includes("retired"))).toBe(true);
    expect(audits.some((row) => row.details.includes("retirement cleared"))).toBe(true);
    expect(audits.every((row) => row.action === "CONFIG")).toBe(true);
  });

  it("is idempotent on an identical expansion pass", async () => {
    const result = await expand(
      envelope(CATALOG_VERSION, [gradeSubject(PREFIX, [7, 8, 9])]),
    );
    expect(result).toMatchObject({ created: 0, retired: 0, reactivated: 0 });
  });

  it("does nothing for missing or unknown catalog versions", async () => {
    const missing = await expand(envelope(undefined, [gradeSubject(PREFIX, [7])]));
    expect(missing).toMatchObject({ applied: false, created: 0, retired: 0, reactivated: 0 });

    const unknown = await expand(envelope("2025.9", [gradeSubject(PREFIX, [7])]));
    expect(unknown).toMatchObject({ version: "2025.9", applied: false, created: 0, retired: 0, reactivated: 0 });

    const grade9 = await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}9` } });
    const grade10 = await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}10` } });
    expect(grade9.retiredAt).toBeNull();
    expect(grade10.retiredAt).toBeTruthy();
  });

  it("keeps names/codes stable and does not recompute grades", async () => {
    const grade9 = await prisma.subject.findUniqueOrThrow({ where: { code: `${PREFIX}9` } });
    expect(grade9.name).toBe(resolveSubjectName(grade9.code, "GRADE_9"));
    expect(grade9.code).toBe(`${PREFIX}9`);

    const grade = await prisma.grade.findUniqueOrThrow({ where: { id: gradeId } });
    expect(grade).toMatchObject({ initialGrade: 81, quarterlyGrade: 84 });
  });
});

describe("C2b base rows and rotating Science", () => {
  it("uses an existing base subject's type and leaves the base row untouched", async () => {
    const parent = await prisma.subject.create({
      data: {
        code: PARENT_PREFIX,
        name: "Custom Parent Name",
        displayName: "Custom Parent Display",
        type: "MAPEH" as SubjectType,
        isNonPromotional: true,
        writtenWorkWeight: 40,
        perfTaskWeight: 40,
        quarterlyAssessWeight: 20,
      },
    });
    subjectIds.add(parent.id);

    const result = await expand(
      envelope(CATALOG_VERSION, [
        gradeSubject(PARENT_PREFIX, [7], { gradingProfile: "MAPEH_2026" }),
      ]),
    );
    expect(result.created).toBe(1);

    const child = await prisma.subject.findUniqueOrThrow({ where: { code: `${PARENT_PREFIX}7` } });
    expect(child.type).toBe("MAPEH");
    expect(child.gradingProfileKey).toBe("MAPEH_2026");
    expect(child.isNonPromotional).toBe(true);
    expect(child.writtenWorkWeight).toBe(40);
    expect(child.perfTaskWeight).toBe(40);
    expect(child.quarterlyAssessWeight).toBe(20);

    const parentAfter = await prisma.subject.findUniqueOrThrow({ where: { id: parent.id } });
    expect(parentAfter.name).toBe("Custom Parent Name");
    expect(parentAfter.displayName).toBe("Custom Parent Display");
    expect(parentAfter.gradingProfileKey).toBeNull();
    expect(parentAfter.retiredAt).toBeNull();
    await trackSubjectsWithPrefixes(PARENT_PREFIX);
  });

  it("marks HG expansion rows non-promotional and promotion excludes them", async () => {
    const result = await expand(
      envelope(CATALOG_VERSION, [gradeSubject(HG_PREFIX, [7, 8])]),
    );
    expect(result.created).toBe(2);
    await trackSubjectsWithPrefixes(HG_PREFIX);

    const rows = await prisma.subject.findMany({
      where: { code: { in: [`${HG_PREFIX}7`, `${HG_PREFIX}8`] } },
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.isNonPromotional).toBe(true);
    }
    expect(await prisma.subject.findFirst({ where: { code: HG_PREFIX } })).toBeNull();

    const finals = finalizeSubjectRows([
      {
        subjectCode: `${HG_PREFIX}7`,
        subjectName: "Homeroom Guidance",
        T1: 95,
        T2: 95,
        T3: 95,
        isNonPromotional: true,
      },
      { subjectCode: "MATH7", subjectName: "Mathematics", T1: 90, T2: 90, T3: 90 },
    ]);
    expect(finals.map((row) => row.subjectCode)).toEqual(["MATH7"]);
  });

  it("keeps rotating Science core even when the payload disagrees", async () => {
    const existing = await prisma.subject.findFirst({ where: { code: "SCI_BIO9" } });
    if (existing) subjectIds.add(existing.id);

    const result = await expand(
      envelope(CATALOG_VERSION, [
        gradeSubject("SCI_BIO", [9], {
          gradingProfile: "MAPEH_2026",
          programCodes: ["STE"],
          isCoreCurriculum: false,
        }),
      ]),
    );
    expect(result.created).toBeGreaterThanOrEqual(0);
    if (!existing) await trackSubjectsWithPrefixes("SCI_BIO9");

    const row = await prisma.subject.findUniqueOrThrow({ where: { code: "SCI_BIO9" } });
    expect(row).toMatchObject({
      gradingProfileKey: "CORE_2026",
      programCodes: [],
      isCoreCurriculum: true,
      retiredAt: null,
    });

    const base = await prisma.subject.findFirst({ where: { code: "SCI_BIO" } });
    expect(base).toBeNull();
  });
});
