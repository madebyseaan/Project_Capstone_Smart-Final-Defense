/**
 * dual-read-shadow.test.ts — G3 dual-read plumbing.
 *
 * Runs the real weight + grade path twice, in-process:
 *   (a) LEGACY  — official grades
 *   (b) DUAL    — same official grades, plus a shadow record
 *
 * Asserts:
 *   1. Official grade output is byte-identical between LEGACY and DUAL.
 *   2. DUAL records shadow weights and flags mismatches.
 *   3. A subject whose profile exists only for ANOTHER school year falls back
 *      to legacy, flags `missingProfile`, and never borrows the other year.
 *   4. DUAL writes nothing.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { GradingMode, type Grade, type GradeLevel } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { resolveEffectiveWeightsForClassAssignment } from "../lib/gradingWeights";
import { ensureGradingConfigs } from "../lib/gradingConfig";
import { calculateGrades } from "../routes/grades-sub/helpers";

const YEAR = "2026-2027";
const OTHER_YEAR = "2027-2028";
const SUFFIX = `${Date.now()}`;
const ORIGINAL_MODE = process.env.SUBJECT_CLASSIFICATION_MODE;

const CORE_KEY = "CORE_2026";
const MAPEH_KEY = "MAPEH_2026";
const TLE_KEY = "TLE_2026";
const DIFF_KEY = `REHEARSAL_DIFF_${SUFFIX}`;
const OTHER_YEAR_KEY = `REHEARSAL_CROSS_YEAR_${SUFFIX}`;

type ScoreItem = { name: string; score: number; maxScore: number };

const ids = {
  userIds: [] as string[],
  teacherId: "",
  studentId: "",
  sectionId: "",
  subjectIds: [] as string[],
  assignmentIds: [] as string[],
  gradeIds: [] as string[],
  profileIds: [] as string[],
};

interface AssignmentCase {
  code: string;
  type: "CORE" | "MAPEH" | "TLE";
  profileKey: string;
  assignmentId: string;
  grade: Grade;
}

const cases: AssignmentCase[] = [];

async function runPath(mode: "LEGACY" | "DUAL") {
  if (mode === "LEGACY") delete process.env.SUBJECT_CLASSIFICATION_MODE;
  else process.env.SUBJECT_CLASSIFICATION_MODE = mode;

  const results = [];
  for (const testCase of cases) {
    const effective = await resolveEffectiveWeightsForClassAssignment(testCase.assignmentId);
    const grade = testCase.grade;
    const computed = await calculateGrades(
      grade.writtenWorkScores as unknown as ScoreItem[] | null,
      grade.perfTaskScores as unknown as ScoreItem[] | null,
      grade.quarterlyAssessScore,
      grade.quarterlyAssessMax ?? 100,
      effective.ww,
      effective.pt,
      effective.qa,
      GradingMode.TRANSMUTED,
    );
    results.push({
      code: testCase.code,
      official: {
        ww: effective.ww,
        pt: effective.pt,
        qa: effective.qa,
        source: effective.source,
        profileKey: effective.profileKey,
      },
      computed,
      shadow: effective.shadow ?? null,
    });
  }
  return results;
}

beforeAll(async () => {
  // The full suite can run after a test that removes the default configs.
  // Restore the app's startup guarantee so this file is order-independent.
  await ensureGradingConfigs(prisma);
  const user = await prisma.user.create({
    data: { username: `dual-read-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  ids.userIds.push(user.id);
  const teacher = await prisma.teacher.create({
    data: { userId: user.id, employeeId: `EMP-DUAL-${SUFFIX}` },
  });
  ids.teacherId = teacher.id;

  const student = await prisma.student.create({
    data: { lrn: `DUAL${SUFFIX}`.slice(0, 20), firstName: "Dual", lastName: "Read" },
  });
  ids.studentId = student.id;

  const section = await prisma.section.create({
    data: {
      name: `DUAL-${SUFFIX}`,
      gradeLevel: "GRADE_10" as GradeLevel,
      schoolYear: YEAR,
      status: "ACTIVE",
    },
  });
  ids.sectionId = section.id;

  // Real 2026-2027 profiles (same weights as the shipped defaults).
  for (const [key, ww, pt, qa, group] of [
    [CORE_KEY, 20, 50, 30, "CORE"],
    [MAPEH_KEY, 20, 60, 20, "MAPEH"],
    [TLE_KEY, 20, 60, 20, "TLE"],
  ] as const) {
    const existing = await prisma.gradingProfile.findUnique({
      where: { key_schoolYear: { key, schoolYear: YEAR } },
    });
    if (!existing) {
      const row = await prisma.gradingProfile.create({
        data: {
          key,
          schoolYear: YEAR,
          writtenWorkWeight: ww,
          performanceTaskWeight: pt,
          quarterlyAssessWeight: qa,
          templateGroup: group,
          source: "SYSTEM",
        },
      });
      ids.profileIds.push(row.id);
    }
  }

  // A profile that deliberately differs from the CORE legacy config.
  const diff = await prisma.gradingProfile.create({
    data: {
      key: DIFF_KEY,
      schoolYear: YEAR,
      writtenWorkWeight: 10,
      performanceTaskWeight: 70,
      quarterlyAssessWeight: 20,
      templateGroup: "CORE",
      source: "ADMIN",
    },
  });
  ids.profileIds.push(diff.id);

  // A profile that exists ONLY for the next school year: must never be borrowed.
  const crossYear = await prisma.gradingProfile.create({
    data: {
      key: OTHER_YEAR_KEY,
      schoolYear: OTHER_YEAR,
      writtenWorkWeight: 20,
      performanceTaskWeight: 50,
      quarterlyAssessWeight: 30,
      templateGroup: "CORE",
      source: "ADMIN",
    },
  });
  ids.profileIds.push(crossYear.id);

  const specs: Array<{ code: string; type: "CORE" | "MAPEH" | "TLE"; key: string }> = [
    { code: `DUAL-CORE-${SUFFIX}`, type: "CORE", key: CORE_KEY },
    { code: `DUAL-MAPEH-${SUFFIX}`, type: "MAPEH", key: MAPEH_KEY },
    { code: `DUAL-TLE-${SUFFIX}`, type: "TLE", key: TLE_KEY },
    { code: `DUAL-DIFF-${SUFFIX}`, type: "CORE", key: DIFF_KEY },
    { code: `DUAL-CROSS-${SUFFIX}`, type: "CORE", key: OTHER_YEAR_KEY },
  ];

  for (const spec of specs) {
    const subject = await prisma.subject.create({
      data: {
        code: spec.code,
        name: `Dual Read ${spec.type}`,
        type: spec.type,
        gradingProfileKey: spec.key,
      },
    });
    ids.subjectIds.push(subject.id);

    const assignment = await prisma.classAssignment.create({
      data: {
        teacherId: teacher.id,
        subjectId: subject.id,
        sectionId: section.id,
        schoolYear: YEAR,
        isActive: true,
      },
    });
    ids.assignmentIds.push(assignment.id);

    const grade = await prisma.grade.create({
      data: {
        studentId: student.id,
        classAssignmentId: assignment.id,
        term: "T1",
        writtenWorkScores: [
          { name: "WW1", score: 18, maxScore: 20 },
          { name: "WW2", score: 27, maxScore: 30 },
        ],
        perfTaskScores: [{ name: "PT1", score: 42, maxScore: 50 }],
        quarterlyAssessScore: 24,
        quarterlyAssessMax: 30,
        status: "DRAFT",
      },
    });
    ids.gradeIds.push(grade.id);

    cases.push({ code: spec.code, type: spec.type, profileKey: spec.key, assignmentId: assignment.id, grade });
  }
});

afterEach(() => {
  if (ORIGINAL_MODE === undefined) delete process.env.SUBJECT_CLASSIFICATION_MODE;
  else process.env.SUBJECT_CLASSIFICATION_MODE = ORIGINAL_MODE;
});

afterAll(async () => {
  if (ORIGINAL_MODE === undefined) delete process.env.SUBJECT_CLASSIFICATION_MODE;
  else process.env.SUBJECT_CLASSIFICATION_MODE = ORIGINAL_MODE;

  await prisma.grade.deleteMany({ where: { id: { in: ids.gradeIds } } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { id: { in: ids.assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: ids.sectionId } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: ids.subjectIds } } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: ids.teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: ids.userIds } } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: ids.studentId } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({ where: { id: { in: ids.profileIds } } }).catch(() => {});
});

describe("DUAL shadow mode", () => {
  it("produces byte-identical official grades in LEGACY and DUAL", async () => {
    const legacy = await runPath("LEGACY");
    const dual = await runPath("DUAL");

    expect(legacy).toHaveLength(cases.length);
    expect(dual).toHaveLength(cases.length);
    expect(JSON.stringify(dual.map((r) => r.computed))).toBe(JSON.stringify(legacy.map((r) => r.computed)));
    for (const row of dual) expect(row.computed.initialGrade).not.toBeNull();
  });

  it("records shadow weights from the same-year profile", async () => {
    const dual = await runPath("DUAL");
    const core = dual.find((r) => r.code.startsWith("DUAL-CORE"))!;

    expect(core.shadow).not.toBeNull();
    expect(core.shadow).toMatchObject({
      requestedProfileKey: CORE_KEY,
      profileKey: CORE_KEY,
      profileWeights: { ww: 20, pt: 50, qa: 30 },
      missingProfile: false,
      mismatch: null,
    });
    expect(core.official).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type" });
  });

  it("flags a mismatch without changing the official weights", async () => {
    const dual = await runPath("DUAL");
    const diff = dual.find((r) => r.code.startsWith("DUAL-DIFF"))!;

    expect(diff.official).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type" });
    expect(diff.shadow).toMatchObject({
      profileKey: DIFF_KEY,
      profileWeights: { ww: 10, pt: 70, qa: 20 },
      missingProfile: false,
      mismatch: {
        legacy: { ww: 20, pt: 50, qa: 30 },
        profile: { ww: 10, pt: 70, qa: 20 },
      },
    });
  });

  it("flags a missing same-year profile and never borrows another year", async () => {
    const dual = await runPath("DUAL");
    const cross = dual.find((r) => r.code.startsWith("DUAL-CROSS"))!;

    const borrowed = await prisma.gradingProfile.findUnique({
      where: { key_schoolYear: { key: OTHER_YEAR_KEY, schoolYear: YEAR } },
    });
    expect(borrowed).toBeNull();

    expect(cross.official).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: null });
    expect(cross.shadow).toMatchObject({
      requestedProfileKey: OTHER_YEAR_KEY,
      profileKey: null,
      profileWeights: null,
      missingProfile: true,
      mismatch: null,
    });
  });

  it("does not expose a shadow record in LEGACY", async () => {
    const legacy = await runPath("LEGACY");
    for (const row of legacy) expect(row.shadow).toBeNull();
  });

  it("writes nothing in DUAL", async () => {
    const before = await prisma.grade.count();
    await runPath("DUAL");
    expect(await prisma.grade.count()).toBe(before);
  });
});
