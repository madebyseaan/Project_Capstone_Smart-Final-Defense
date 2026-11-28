/**
 * subject-classification-backfill.test.ts — B5 guard.
 *
 * Covers dry-run, apply, idempotency, historical isolation, no grade
 * recompute, and the missing-profile abort. Runs only on the *_test DB.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ClassificationSource, SubjectType } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  BackfillMissingProfilesError,
  runSubjectClassificationBackfill,
} from "../lib/subjectClassificationBackfill";

const YEAR = "2101-2102";
const HISTORICAL_YEAR = "2100-2101";
const MISSING_YEAR = "2102-2103";
const SUFFIX = Date.now();
const PROFILE_KEYS = ["CORE_2026", "MAPEH_2026", "TLE_2026"];

const subjectIds: string[] = [];
const assignmentIds: string[] = [];
const sectionIds: string[] = [];

let adminUserId = "";
let teacherUserId = "";
let teacherId = "";
let studentId = "";
let gradeId = "";

let coreSubjectId = "";
let mapehSubjectId = "";
let tleSubjectId = "";
let mathScienceSubjectId = "";
let preclassifiedSubjectId = "";
let historicalSubjectId = "";
let globalSubjectId = "";

async function makeSubject(
  code: string,
  type: SubjectType,
  extra: {
    gradingProfileKey?: string | null;
    classificationSource?: ClassificationSource;
    declaredGradingProfileKey?: string | null;
  } = {},
) {
  const subject = await prisma.subject.create({
    data: { code, name: `Backfill ${code}`, type, ...extra },
  });
  subjectIds.push(subject.id);
  return subject;
}

async function makeSection(name: string, schoolYear: string) {
  const section = await prisma.section.create({
    data: { name: `BF-${name}-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear, status: "ACTIVE" },
  });
  sectionIds.push(section.id);
  return section;
}

async function makeAssignment(
  subjectId: string,
  sectionId: string,
  schoolYear: string,
  isActive = true,
) {
  const assignment = await prisma.classAssignment.create({
    data: { teacherId, subjectId, sectionId, schoolYear, isActive },
  });
  assignmentIds.push(assignment.id);
  return assignment;
}

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: { username: `bf-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = admin.id;

  const teacherUser = await prisma.user.create({
    data: { username: `bf-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-BF-${SUFFIX}` },
  });
  teacherId = teacher.id;

  await prisma.gradingProfile.createMany({
    data: [
      { key: "CORE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE", source: "SYSTEM" },
      { key: "MAPEH_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
      { key: "TLE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
    ],
  });

  const core = await makeSubject(`BF-CORE-${SUFFIX}`, SubjectType.CORE, {
    classificationSource: ClassificationSource.ADMIN,
    declaredGradingProfileKey: "CORE_2028",
  });
  coreSubjectId = core.id;
  const mapeh = await makeSubject(`BF-MAPEH-${SUFFIX}`, SubjectType.MAPEH);
  mapehSubjectId = mapeh.id;
  const tle = await makeSubject(`BF-TLE-${SUFFIX}`, SubjectType.TLE);
  tleSubjectId = tle.id;
  const mathScience = await makeSubject(`BF-MATHSCI-${SUFFIX}`, SubjectType.MATH_SCIENCE);
  mathScienceSubjectId = mathScience.id;
  const preclassified = await makeSubject(`BF-PRECLASS-${SUFFIX}`, SubjectType.MAPEH, {
    gradingProfileKey: "MAPEH_2026",
    classificationSource: ClassificationSource.ADMIN,
    declaredGradingProfileKey: "DECLARED_MPH",
  });
  preclassifiedSubjectId = preclassified.id;
  const historical = await makeSubject(`BF-HIST-${SUFFIX}`, SubjectType.CORE);
  historicalSubjectId = historical.id;
  const global = await makeSubject(`BF-GLOBAL-${SUFFIX}`, SubjectType.CORE);
  globalSubjectId = global.id;

  const activeSection = await makeSection("ACTIVE", YEAR);
  const archivedSection = await makeSection("ARCHIVED", YEAR);
  const historicalSection = await makeSection("HIST", HISTORICAL_YEAR);

  const coreAssignment = await makeAssignment(core.id, activeSection.id, YEAR);
  await makeAssignment(mapeh.id, activeSection.id, YEAR);
  await makeAssignment(tle.id, activeSection.id, YEAR);
  await makeAssignment(mathScience.id, activeSection.id, YEAR);
  await makeAssignment(preclassified.id, activeSection.id, YEAR);
  // Year inference must not depend on isActive — archived current-year classes
  // still need a stable snapshot.
  await makeAssignment(core.id, archivedSection.id, YEAR, false);
  await makeAssignment(historical.id, historicalSection.id, HISTORICAL_YEAR);

  const student = await prisma.student.create({
    data: { lrn: `LRN-BF-${SUFFIX}`, firstName: "Backfill", lastName: "Test" },
  });
  studentId = student.id;
  const grade = await prisma.grade.create({
    data: {
      studentId: student.id,
      classAssignmentId: coreAssignment.id,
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
});

afterAll(async () => {
  await prisma.grade.deleteMany({ where: { id: gradeId } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({
    where: { schoolYear: YEAR, key: { in: PROFILE_KEYS } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [adminUserId, teacherUserId] } } }).catch(() => {});
});

describe("subject classification backfill", () => {
  it("dry-run plans active-year rows and writes nothing", async () => {
    const before = await prisma.subject.findUnique({ where: { id: coreSubjectId } });

    const result = await runSubjectClassificationBackfill(prisma, { schoolYear: YEAR, apply: false });

    expect(result.dryRun).toBe(true);
    expect(result.applied).toEqual({ subjects: 0, assignments: 0 });
    expect(result.plan.subjects).toHaveLength(4);
    expect(result.plan.assignments).toHaveLength(6);
    expect(result.plan.countsByType).toMatchObject({ CORE: 1, MAPEH: 1, TLE: 1, MATH_SCIENCE: 1 });
    expect(result.plan.alreadyClassifiedSubjects).toBe(1);
    expect(result.plan.alreadySnapshottedAssignments).toBe(0);

    const after = await prisma.subject.findUnique({ where: { id: coreSubjectId } });
    expect(after?.gradingProfileKey).toBeNull();
    expect(after?.updatedAt.getTime()).toBe(before?.updatedAt.getTime());
  });

  it("apply fills subject keys and assignment snapshots", async () => {
    const result = await runSubjectClassificationBackfill(prisma, { schoolYear: YEAR, apply: true });
    expect(result.applied).toEqual({ subjects: 4, assignments: 6 });

    const core = await prisma.subject.findUnique({ where: { id: coreSubjectId } });
    expect(core).toMatchObject({
      gradingProfileKey: "CORE_2026",
      classificationSource: "INFERRED",
      declaredGradingProfileKey: "CORE_2028",
    });

    const expected: Array<[string, string]> = [
      [mapehSubjectId, "MAPEH_2026"],
      [tleSubjectId, "TLE_2026"],
      [mathScienceSubjectId, "CORE_2026"],
    ];
    for (const [id, key] of expected) {
      const subject = await prisma.subject.findUnique({ where: { id } });
      expect(subject?.gradingProfileKey).toBe(key);
      expect(subject?.classificationSource).toBe("INFERRED");
    }

    const preclassified = await prisma.subject.findUnique({ where: { id: preclassifiedSubjectId } });
    expect(preclassified).toMatchObject({
      gradingProfileKey: "MAPEH_2026",
      classificationSource: "ADMIN",
      declaredGradingProfileKey: "DECLARED_MPH",
    });

    const snapshots = await prisma.classAssignment.findMany({
      where: { id: { in: assignmentIds } },
      select: { id: true, gradingProfileKey: true, schoolYear: true },
    });
    const byId = new Map(snapshots.map((row) => [row.id, row]));

    const expectedBySubject: Array<[string, string]> = [
      [coreSubjectId, "CORE_2026"],
      [mapehSubjectId, "MAPEH_2026"],
      [tleSubjectId, "TLE_2026"],
      [mathScienceSubjectId, "CORE_2026"],
      [preclassifiedSubjectId, "MAPEH_2026"],
    ];
    const activeAssignments = await prisma.classAssignment.findMany({
      where: { schoolYear: YEAR },
      select: { id: true, subjectId: true, isActive: true },
    });
    for (const [subjectId, key] of expectedBySubject) {
      const rows = activeAssignments.filter((row) => row.subjectId === subjectId);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(byId.get(row.id)?.gradingProfileKey).toBe(key);
      }
    }

    const archived = activeAssignments.find(
      (row) => row.subjectId === coreSubjectId && row.isActive === false,
    );
    expect(archived).toBeTruthy();
    expect(byId.get(archived!.id)?.gradingProfileKey).toBe("CORE_2026");

    // Historical and unassigned subjects stay untouched.
    const historical = await prisma.subject.findUnique({ where: { id: historicalSubjectId } });
    expect(historical?.gradingProfileKey).toBeNull();
    const global = await prisma.subject.findUnique({ where: { id: globalSubjectId } });
    expect(global?.gradingProfileKey).toBeNull();

    const historicalAssignment = await prisma.classAssignment.findFirst({
      where: { schoolYear: HISTORICAL_YEAR, subjectId: historicalSubjectId },
    });
    expect(historicalAssignment?.gradingProfileKey).toBeNull();
  });

  it("second apply is a no-op", async () => {
    const result = await runSubjectClassificationBackfill(prisma, { schoolYear: YEAR, apply: true });

    expect(result.plan.subjects).toHaveLength(0);
    expect(result.plan.assignments).toHaveLength(0);
    expect(result.plan.alreadyClassifiedSubjects).toBe(5);
    expect(result.plan.alreadySnapshottedAssignments).toBe(6);
    expect(result.applied).toEqual({ subjects: 0, assignments: 0 });
  });

  it("does not recompute stored grades", async () => {
    const grade = await prisma.grade.findUnique({ where: { id: gradeId } });
    expect(grade).toMatchObject({ initialGrade: 81, quarterlyGrade: 84 });
  });

  it("aborts without writes when a referenced profile is missing", async () => {
    const missingSubject = await makeSubject(`BF-MISS-${SUFFIX}`, SubjectType.CORE);
    const missingSection = await makeSection("MISSING", MISSING_YEAR);
    const missingAssignment = await makeAssignment(
      missingSubject.id,
      missingSection.id,
      MISSING_YEAR,
    );

    try {
      await runSubjectClassificationBackfill(prisma, { schoolYear: MISSING_YEAR, apply: true });
      expect.unreachable("backfill should have thrown for a missing profile");
    } catch (error) {
      expect(error).toBeInstanceOf(BackfillMissingProfilesError);
      expect((error as BackfillMissingProfilesError).missingKeys).toEqual(["CORE_2026"]);
    }

    const subjectAfter = await prisma.subject.findUnique({ where: { id: missingSubject.id } });
    expect(subjectAfter?.gradingProfileKey).toBeNull();
    const assignmentAfter = await prisma.classAssignment.findUnique({
      where: { id: missingAssignment.id },
    });
    expect(assignmentAfter?.gradingProfileKey).toBeNull();
  });
});
