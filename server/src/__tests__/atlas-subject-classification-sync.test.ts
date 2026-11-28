/**
 * atlas-subject-classification-sync.test.ts — C2a.
 *
 * ATLAS classification ingest: known/unknown versions, core/STE/SPA,
 * unknown profiles, missing profiles, rotating Science, special programs,
 * reclassification with grades, admin override, archived subjects,
 * idempotency, and field/name immutability.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import {
  applyAtlasSubjectClassification,
  resetAtlasClassificationWarningsForTests,
} from "../lib/subjectClassificationSync";
import { buildSyncHistoryMetadata } from "../lib/syncCoordinator";
import type { UnifiedSyncResult } from "../lib/syncCoordinator";

const YEAR = "2104-2105";
const SUFFIX = Date.now();
const CATALOG_VERSION = "2026.1";
const PROFILE_KEYS = ["CORE_2026", "MAPEH_2026", "TLE_2026"];

const subjectIds: string[] = [];
const assignmentIds: string[] = [];
const sectionIds: string[] = [];
let userId = "";
let teacherUserId = "";
let teacherId = "";
let studentId = "";
let gradeId = "";
let warnSpy: ReturnType<typeof vi.spyOn>;

interface SubjectFixture {
  id: string;
  code: string;
  name: string;
  displayName: string | null;
}

const fixtures: Record<string, SubjectFixture> = {};

async function makeSubject(
  slug: string,
  type: "CORE" | "MAPEH" | "TLE" | "MATH_SCIENCE",
  extra: {
    gradingProfileKey?: string | null;
    declaredGradingProfileKey?: string | null;
    classificationSource?: "ATLAS" | "INFERRED" | "ADMIN";
    displayName?: string;
  } = {},
) {
  const code = `CLS-${slug}-${SUFFIX}`;
  const subject = await prisma.subject.create({
    data: {
      code,
      name: `SMART ${slug}`,
      displayName: extra.displayName ?? `SMART Display ${slug}`,
      type,
      ...extra,
    },
  });
  subjectIds.push(subject.id);
  fixtures[slug] = {
    id: subject.id,
    code: subject.code,
    name: subject.name,
    displayName: subject.displayName,
  };
  return subject;
}

async function makeSection(name: string) {
  const section = await prisma.section.create({
    data: { name: `CLS-${name}-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionIds.push(section.id);
  return section;
}

function apply(payload: unknown) {
  return applyAtlasSubjectClassification(prisma, payload, { schoolYear: YEAR });
}

function envelope(version: string | undefined, subjects: unknown[]) {
  return {
    ...(version === undefined ? {} : { subjectCatalogVersion: version }),
    subjects,
  };
}

function baseSubject(code: string, extra: Record<string, unknown> = {}) {
  return { id: 1, code, name: "ATLAS NAME MUST NOT WIN", isActive: true, ...extra };
}

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: { username: `cls-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  userId = admin.id;
  const teacherUser = await prisma.user.create({
    data: { username: `cls-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-CLS-${SUFFIX}` },
  });
  teacherId = teacher.id;

  await prisma.gradingProfile.createMany({
    data: [
      { key: "CORE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE", source: "SYSTEM" },
      { key: "MAPEH_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
      { key: "TLE_2026", schoolYear: YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
    ],
  });

  await makeSubject("CORE", "CORE");
  await makeSubject("STE", "CORE");
  await makeSubject("SPA", "MAPEH");
  await makeSubject("UNKNOWN", "CORE");
  await makeSubject("ARCHIVED", "CORE");
  await makeSubject("ARCHIVED-MISSING", "CORE");
  await makeSubject("MISSING", "CORE");
  await makeSubject("SPFL", "CORE");
  await makeSubject("SPJ", "CORE");
  await makeSubject("SPR", "CORE");
  await makeSubject("RECLASS", "CORE", {
    gradingProfileKey: "MAPEH_2026",
    classificationSource: "INFERRED",
  });
  await makeSubject("ADMIN", "CORE", {
    gradingProfileKey: "MAPEH_2026",
    classificationSource: "ADMIN",
  });
  await makeSubject("BAD", "CORE");

  // Rotating Science: only the grade-suffixed row exists; C2a must not create
  // SCI_BIO itself or other grade rows.
  const rotating = await prisma.subject.create({
    data: {
      code: `SCI_BIO9`,
      name: "Science - Biology 9",
      displayName: "Science",
      type: "MATH_SCIENCE",
    },
  });
  subjectIds.push(rotating.id);
  fixtures.ROTATING = {
    id: rotating.id,
    code: rotating.code,
    name: rotating.name,
    displayName: rotating.displayName,
  };

  // Reclassification fixture: a stored grade makes the change pending.
  const section = await makeSection("RECLASS");
  const assignment = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId: fixtures.RECLASS.id,
      sectionId: section.id,
      schoolYear: YEAR,
      isActive: true,
    },
  });
  assignmentIds.push(assignment.id);
  const student = await prisma.student.create({
    data: { lrn: `LRN-CLS-${SUFFIX}`, firstName: "Class", lastName: "Test" },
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
});

beforeEach(() => {
  warnSpy = vi.spyOn(logger, "warn").mockImplementation(() => {});
  resetAtlasClassificationWarningsForTests();
});

afterEach(() => {
  warnSpy.mockRestore();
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
  await prisma.auditLog.deleteMany({
    where: { target: "Subject", targetType: "SubjectClassification" },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [userId, teacherUserId] } } }).catch(() => {});
});

const classificationPayload = () => envelope(CATALOG_VERSION, [
  baseSubject(fixtures.CORE.code, {
    gradingProfile: "CORE_2026",
    programCodes: [],
    isCoreCurriculum: true,
    learningArea: { code: "FILIPINO", label: "Filipino" },
    effectiveFrom: "2026-2027",
    classificationUpdatedAt: "2026-05-12T08:00:00.000Z",
    gradeLevels: [7, 8, 9, 10],
    componentOf: null,
    displayOrder: 1,
  }),
  baseSubject(fixtures.STE.code, {
    gradingProfile: "CORE_2026",
    programCodes: ["STE"],
    isCoreCurriculum: false,
  }),
  baseSubject(fixtures.SPA.code, {
    gradingProfile: "MAPEH_2026",
    programCodes: ["SPA"],
    isCoreCurriculum: false,
  }),
  baseSubject(fixtures.UNKNOWN.code, {
    gradingProfile: "MYSTERY_2026",
    programCodes: ["STE"],
    isCoreCurriculum: false,
  }),
  baseSubject(fixtures.ARCHIVED.code, {
    isActive: false,
    gradingProfile: "CORE_2026",
    programCodes: [],
    isCoreCurriculum: true,
  }),
  baseSubject(fixtures["ARCHIVED-MISSING"].code, {
    isActive: false,
  }),
  baseSubject(fixtures.MISSING.code, {}),
  baseSubject(fixtures.SPFL.code, {}),
  baseSubject(fixtures.SPJ.code, {}),
  baseSubject(fixtures.SPR.code, {}),
  baseSubject(fixtures.RECLASS.code, { gradingProfile: "CORE_2026" }),
  baseSubject(fixtures.ADMIN.code, { gradingProfile: "CORE_2026" }),
  // Rotating Science is declared core even if the payload disagrees.
  baseSubject("SCI_BIO", {
    gradingProfile: "CORE_2026",
    programCodes: ["STE"],
    isCoreCurriculum: false,
    gradeLevels: [9],
  }),
]);

describe("ATLAS classification ingest", () => {
  it("applies core/STE/SPA fields and preserves names and codes", async () => {
    const result = await apply(classificationPayload());

    expect(result).toMatchObject({
      version: CATALOG_VERSION,
      applied: true,
      subjectsInPayload: 13,
    });
    expect(result.updated).toBeGreaterThan(0);

    const core = await prisma.subject.findUnique({ where: { id: fixtures.CORE.id } });
    expect(core).toMatchObject({
      code: fixtures.CORE.code,
      name: fixtures.CORE.name,
      displayName: fixtures.CORE.displayName,
      gradingProfileKey: "CORE_2026",
      classificationSource: "ATLAS",
      programCodes: [],
      isCoreCurriculum: true,
      learningAreaCode: "FILIPINO",
      learningAreaLabel: "Filipino",
      effectiveFrom: "2026-2027",
      displayOrder: 1,
      needsReview: false,
    });
    expect(core?.atlasClassification).toBeTruthy();
    expect(core?.classificationSyncedAt).toBeTruthy();

    const ste = await prisma.subject.findUnique({ where: { id: fixtures.STE.id } });
    expect(ste).toMatchObject({
      gradingProfileKey: "CORE_2026",
      classificationSource: "ATLAS",
      programCodes: ["STE"],
      isCoreCurriculum: false,
    });

    const spa = await prisma.subject.findUnique({ where: { id: fixtures.SPA.id } });
    expect(spa).toMatchObject({
      gradingProfileKey: "MAPEH_2026",
      classificationSource: "ATLAS",
      programCodes: ["SPA"],
      isCoreCurriculum: false,
    });
  });

  it("flags unknown and missing profiles without applying them", async () => {
    const unknown = await prisma.subject.findUnique({ where: { id: fixtures.UNKNOWN.id } });
    expect(unknown).toMatchObject({
      gradingProfileKey: null,
      declaredGradingProfileKey: "MYSTERY_2026",
      needsReview: true,
      needsReviewReason: "UNKNOWN_PROFILE",
    });

    const missing = await prisma.subject.findUnique({ where: { id: fixtures.MISSING.id } });
    expect(missing).toMatchObject({
      gradingProfileKey: null,
      needsReview: true,
      needsReviewReason: "MISSING_CLASSIFICATION",
    });
  });

  it("keeps rotating Science core and does not expand grade rows", async () => {
    const rotating = await prisma.subject.findUnique({ where: { id: fixtures.ROTATING.id } });
    expect(rotating).toMatchObject({
      code: `SCI_BIO9`,
      gradingProfileKey: "CORE_2026",
      classificationSource: "ATLAS",
      programCodes: [],
      isCoreCurriculum: true,
    });

    const expanded = await prisma.subject.findFirst({ where: { code: "SCI_BIO7" } });
    expect(expanded).toBeNull();
    const base = await prisma.subject.findFirst({ where: { code: "SCI_BIO" } });
    expect(base).toBeNull();
  });

  it("flags SPFL/SPJ/SPR for review and leaves archived subjects unflagged when missing", async () => {
    for (const slug of ["SPFL", "SPJ", "SPR"]) {
      const subject = await prisma.subject.findUnique({ where: { id: fixtures[slug].id } });
      expect(subject?.needsReview).toBe(true);
      expect(subject?.needsReviewReason).toBe("MISSING_CLASSIFICATION");
    }

    const archived = await prisma.subject.findUnique({ where: { id: fixtures.ARCHIVED.id } });
    expect(archived).toMatchObject({
      gradingProfileKey: "CORE_2026",
      classificationSource: "ATLAS",
      needsReview: false,
    });

    const archivedMissing = await prisma.subject.findUnique({
      where: { id: fixtures["ARCHIVED-MISSING"].id },
    });
    expect(archivedMissing?.needsReview).toBe(false);
    expect(archivedMissing?.gradingProfileKey).toBeNull();
  });

  it("queues reclassification when grades exist and respects admin overrides", async () => {
    const reclass = await prisma.subject.findUnique({ where: { id: fixtures.RECLASS.id } });
    expect(reclass).toMatchObject({
      gradingProfileKey: "MAPEH_2026",
      declaredGradingProfileKey: "CORE_2026",
      needsReview: true,
      needsReviewReason: "RECLASSIFICATION_PENDING",
    });

    const admin = await prisma.subject.findUnique({ where: { id: fixtures.ADMIN.id } });
    expect(admin).toMatchObject({
      gradingProfileKey: "MAPEH_2026",
      declaredGradingProfileKey: "CORE_2026",
      classificationSource: "ADMIN",
      needsReview: true,
      needsReviewReason: "ADMIN_OVERRIDE",
    });

    const grade = await prisma.grade.findUnique({ where: { id: gradeId } });
    expect(grade).toMatchObject({ initialGrade: 81, quarterlyGrade: 84 });

    const audit = await prisma.auditLog.findFirst({
      where: { targetId: fixtures.RECLASS.id, targetType: "SubjectClassification" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.action).toBe("CONFIG");
  });

  it("is idempotent on an identical re-sync (no writes or audit noise)", async () => {
    const before = await prisma.subject.findUnique({ where: { id: fixtures.CORE.id } });
    const auditBefore = await prisma.auditLog.count({
      where: { target: "Subject", targetType: "SubjectClassification" },
    });

    const result = await apply(classificationPayload());
    expect(result.updated).toBe(0);

    const after = await prisma.subject.findUnique({ where: { id: fixtures.CORE.id } });
    expect(after?.classificationSyncedAt?.getTime()).toBe(before?.classificationSyncedAt?.getTime());

    const auditAfter = await prisma.auditLog.count({
      where: { target: "Subject", targetType: "SubjectClassification" },
    });
    expect(auditAfter).toBe(auditBefore);
  });
});

describe("catalog version handling", () => {
  it("skips all classification fields when the version is missing and warns once", async () => {
    const subject = await prisma.subject.findUnique({ where: { id: fixtures.BAD.id } });
    const payload = envelope(undefined, [
      baseSubject(fixtures.BAD.code, { gradingProfile: "CORE_2026" }),
    ]);

    const first = await apply(payload);
    const second = await apply(payload);

    expect(first).toMatchObject({ version: null, applied: false, reason: "MISSING_VERSION", updated: 0 });
    expect(second).toMatchObject({ version: null, applied: false, reason: "MISSING_VERSION", updated: 0 });

    const after = await prisma.subject.findUnique({ where: { id: fixtures.BAD.id } });
    expect(after?.gradingProfileKey).toBeNull();
    expect(after?.needsReview).toBe(false);

    const warnings = warnSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes("subjectCatalogVersion"),
    );
    expect(warnings).toHaveLength(1);
    expect(subject?.gradingProfileKey).toBeNull();
  });

  it("skips unknown versions and persists the version in SyncHistory metadata", async () => {
    const payload = envelope("2025.9", [
      baseSubject(fixtures.BAD.code, { gradingProfile: "CORE_2026" }),
    ]);

    const result = await apply(payload);
    expect(result).toMatchObject({ version: "2025.9", applied: false, reason: "UNKNOWN_VERSION", updated: 0 });

    const after = await prisma.subject.findUnique({ where: { id: fixtures.BAD.id } });
    expect(after?.gradingProfileKey).toBeNull();

    const atlas: UnifiedSyncResult["atlas"] = {
      matched: 0,
      created: 0,
      deleted: 0,
      teachersWithLoads: 0,
      errors: [],
      classification: result,
    };
    const metadata = buildSyncHistoryMetadata({
      cycle: 7,
      dependencySnapshot: {
        checkedAt: new Date().toISOString(),
        enrollpro: { name: "EnrollPro", url: "http://localhost", online: true, httpStatus: 200, latencyMs: 1 },
        atlas: { name: "ATLAS", url: "http://localhost", online: true, httpStatus: 200, latencyMs: 1 },
      },
      atlas,
    });

    expect(metadata.atlas).toMatchObject({
      subjectCatalogVersion: "2025.9",
      classificationApplied: false,
      classificationReason: "UNKNOWN_VERSION",
    });
  });

  it("rejects a bad subject shape and continues with valid subjects", async () => {
    const result = await apply(
      envelope(CATALOG_VERSION, [
        { code: fixtures.BAD.code, isCoreCurriculum: "yes" },
        baseSubject(fixtures.CORE.code, { gradingProfile: "CORE_2026" }),
      ]),
    );

    expect(result.applied).toBe(true);
    expect(result.invalidSubjects).toBe(1);

    const bad = await prisma.subject.findUnique({ where: { id: fixtures.BAD.id } });
    expect(bad?.gradingProfileKey).toBeNull();
    expect(bad?.needsReview).toBe(false);
  });
});
