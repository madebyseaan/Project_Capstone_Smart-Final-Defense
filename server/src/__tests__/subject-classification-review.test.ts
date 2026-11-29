/**
 * subject-classification-review.test.ts — D1 admin review API.
 * Uses the isolated *_test DB and an in-process Express app.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { ClassificationSource, SubjectType, Term } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { invalidateSchoolYearCache } from "../lib/schoolYearResolver";
import { invalidateGradingModeCache } from "../lib/gradingMode";
import adminRoutes from "../routes/admin";

const REVIEW_YEAR = "2107-2108";
const HIST_YEAR = "2106-2107";
const SUFFIX = Date.now();
const ORIGINAL_MODE = process.env.SUBJECT_CLASSIFICATION_MODE;

const app = express();
app.use(express.json());
app.use("/api/admin", adminRoutes);

const subjectIds: string[] = [];
const assignmentIds: string[] = [];
const sectionIds: string[] = [];
let adminUserId = "";
let teacherUserId = "";
let registrarUserId = "";
let teacherId = "";
let studentId = "";
let activeGradeId = "";
let historicalGradeId = "";
let activeYearId = "";
let historicalYearId = "";
let historyRowId = "";
let adminToken = "";
let teacherToken = "";
let registrarToken = "";
let originalSettings:
  | { schoolYearId: string | null; currentSchoolYear: string; currentTerm: Term }
  | null = null;

const ids: Record<string, string> = {};

async function makeSubject(
  slug: string,
  extra: {
    type?: SubjectType;
    gradingProfileKey?: string | null;
    declaredGradingProfileKey?: string | null;
    classificationSource?: ClassificationSource;
    needsReview?: boolean;
    needsReviewReason?: string | null;
    programCodes?: string[];
    isCoreCurriculum?: boolean | null;
    retiredAt?: Date | null;
  } = {},
) {
  const subject = await prisma.subject.create({
    data: {
      code: `REV-${slug}-${SUFFIX}`,
      name: `Review ${slug}`,
      type: extra.type ?? "CORE",
      gradingProfileKey: extra.gradingProfileKey ?? null,
      declaredGradingProfileKey: extra.declaredGradingProfileKey ?? null,
      classificationSource: extra.classificationSource ?? "INFERRED",
      needsReview: extra.needsReview ?? false,
      needsReviewReason: extra.needsReviewReason ?? null,
      programCodes: extra.programCodes ?? [],
      isCoreCurriculum: extra.isCoreCurriculum ?? null,
      retiredAt: extra.retiredAt ?? null,
      retiredReason: extra.retiredAt ? "ATLAS_GRADE_REMOVED" : null,
    },
  });
  subjectIds.push(subject.id);
  ids[slug] = subject.id;
  return subject;
}

async function makeSection(name: string, schoolYear: string) {
  const section = await prisma.section.create({
    data: { name: `REV-${name}-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear, status: "ACTIVE" },
  });
  sectionIds.push(section.id);
  return section;
}

async function makeGrade(classAssignmentId: string, initialGrade: number, quarterlyGrade: number) {
  return prisma.grade.create({
    data: {
      studentId,
      classAssignmentId,
      term: "T1",
      writtenWorkPS: 70,
      perfTaskPS: 80,
      quarterlyAssessPS: 90,
      initialGrade,
      quarterlyGrade,
      status: "DRAFT",
    },
  });
}

beforeAll(async () => {
  process.env.SUBJECT_CLASSIFICATION_MODE = "ATLAS";

  const admin = await prisma.user.create({
    data: { username: `rev-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = admin.id;
  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });

  const teacherUser = await prisma.user.create({
    data: { username: `rev-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  teacherToken = signAccessToken({ id: teacherUser.id, username: teacherUser.username, role: "TEACHER" });
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-REV-${SUFFIX}` },
  });
  teacherId = teacher.id;

  const registrar = await prisma.user.create({
    data: { username: `rev-registrar-${SUFFIX}`, password: "hashed", role: "REGISTRAR", status: "ACTIVE" },
  });
  registrarUserId = registrar.id;
  registrarToken = signAccessToken({
    id: registrar.id,
    username: registrar.username,
    role: "REGISTRAR",
  });

  const activeYear = await prisma.schoolYear.create({
    data: { label: REVIEW_YEAR, externalId: 997001, status: "ACTIVE", gradingMode: "ZERO_BASED" },
  });
  activeYearId = activeYear.id;
  const historicalYear = await prisma.schoolYear.create({
    data: { label: HIST_YEAR, externalId: 997002, status: "ARCHIVED", gradingMode: "ZERO_BASED" },
  });
  historicalYearId = historicalYear.id;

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
    update: { schoolYearId: activeYear.id, currentSchoolYear: REVIEW_YEAR, currentTerm: "T1" },
    create: { id: "main", schoolYearId: activeYear.id, currentSchoolYear: REVIEW_YEAR, currentTerm: "T1" },
  });

  await prisma.gradingProfile.createMany({
    data: [
      { key: "CORE_2026", schoolYear: REVIEW_YEAR, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30, templateGroup: "CORE", source: "SYSTEM" },
      { key: "MAPEH_2026", schoolYear: REVIEW_YEAR, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20, templateGroup: "PERFORMANCE", source: "SYSTEM" },
    ],
  });

  await makeSubject("APPROVE", {
    declaredGradingProfileKey: "CORE_2026",
    needsReview: true,
    needsReviewReason: "UNKNOWN_PROFILE",
    isCoreCurriculum: true,
  });
  await makeSubject("APPROVE-GRADES", {
    gradingProfileKey: "MAPEH_2026",
    declaredGradingProfileKey: "CORE_2026",
    needsReview: true,
    needsReviewReason: "RECLASSIFICATION_PENDING",
  });
  await makeSubject("ADMIN", {
    gradingProfileKey: "MAPEH_2026",
    declaredGradingProfileKey: "CORE_2026",
    classificationSource: "ADMIN",
    needsReview: true,
    needsReviewReason: "ADMIN_OVERRIDE",
  });
  await makeSubject("MISSING", { needsReview: true, needsReviewReason: "MISSING_CLASSIFICATION" });
  await makeSubject("UNKNOWN", {
    declaredGradingProfileKey: "NOPE_2026",
    needsReview: true,
    needsReviewReason: "UNKNOWN_PROFILE",
  });
  await makeSubject("REJECT", {
    gradingProfileKey: "MAPEH_2026",
    declaredGradingProfileKey: "CORE_2026",
    needsReview: true,
    needsReviewReason: "RECLASSIFICATION_PENDING",
  });
  await makeSubject("OVERRIDE");
  await makeSubject("BULK-OK", { declaredGradingProfileKey: "CORE_2026" });
  await makeSubject("BULK-ADMIN", {
    gradingProfileKey: "MAPEH_2026",
    declaredGradingProfileKey: "CORE_2026",
    classificationSource: "ADMIN",
  });

  // Pagination/filter fixtures.
  await makeSubject("PAGE-1", {
    gradingProfileKey: "CORE_2026",
    programCodes: ["SPA"],
    isCoreCurriculum: false,
  });
  await makeSubject("PAGE-2", {
    gradingProfileKey: "MAPEH_2026",
    needsReview: true,
    needsReviewReason: "UNKNOWN_PROFILE",
  });
  await makeSubject("PAGE-3", {
    needsReview: true,
    needsReviewReason: "MISSING_CLASSIFICATION",
  });
  await makeSubject("PAGE-4", { retiredAt: new Date() });
  await makeSubject("PAGE-5", {});

  const activeSection = await makeSection("ACTIVE", REVIEW_YEAR);
  const historicalSection = await makeSection("HIST", HIST_YEAR);

  const student = await prisma.student.create({
    data: { lrn: `LRN-REV-${SUFFIX}`, firstName: "Review", lastName: "Test" },
  });
  studentId = student.id;

  const activeAssignment = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId: ids["APPROVE-GRADES"],
      sectionId: activeSection.id,
      schoolYear: REVIEW_YEAR,
      isActive: true,
      gradingProfileKey: "MAPEH_2026",
    },
  });
  assignmentIds.push(activeAssignment.id);
  const activeGrade = await makeGrade(activeAssignment.id, 80, 80);
  activeGradeId = activeGrade.id;

  const historicalAssignment = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId: ids["APPROVE-GRADES"],
      sectionId: historicalSection.id,
      schoolYear: HIST_YEAR,
      isActive: false,
    },
  });
  assignmentIds.push(historicalAssignment.id);
  const historicalGrade = await makeGrade(historicalAssignment.id, 70, 75);
  historicalGradeId = historicalGrade.id;

  const historyRow = await prisma.syncHistory.create({
    data: {
      source: "scheduled",
      status: "SUCCESS",
      durationMs: 1,
      startedAt: new Date(),
      completedAt: new Date(),
      metadata: { atlas: { subjectCatalogVersion: "2026.1" } },
      createdAt: new Date(Date.now() + 60_000),
    },
  });
  historyRowId = historyRow.id;

  invalidateSchoolYearCache();
  invalidateGradingModeCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  process.env.SUBJECT_CLASSIFICATION_MODE = ORIGINAL_MODE;
  if (ORIGINAL_MODE === undefined) delete process.env.SUBJECT_CLASSIFICATION_MODE;

  await prisma.grade.deleteMany({ where: { id: { in: [activeGradeId, historicalGradeId] } } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.gradingProfile.deleteMany({ where: { schoolYear: REVIEW_YEAR } }).catch(() => {});
  await prisma.syncHistory.deleteMany({ where: { id: historyRowId } }).catch(() => {});
  await prisma.auditLog.deleteMany({
    where: { targetType: "SubjectClassification", targetId: { in: subjectIds } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({
    where: { id: { in: [adminUserId, teacherUserId, registrarUserId] } },
  }).catch(() => {});
  await prisma.schoolYear.deleteMany({
    where: { id: { in: [activeYearId, historicalYearId] } },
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

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

describe("D1 access control", () => {
  it("allows admins and rejects teacher/registrar", async () => {
    expect((await request(app).get("/api/admin/subject-classification").set(auth(adminToken))).status).toBe(200);
    expect((await request(app).get("/api/admin/subject-classification").set(auth(teacherToken))).status).toBe(403);
    expect((await request(app).get("/api/admin/subject-classification").set(auth(registrarToken))).status).toBe(403);
  });
});

describe("D1 list filters and pagination", () => {
  it("paginates and filters without N+1 shape errors", async () => {
    const page1 = await request(app)
      .get(`/api/admin/subject-classification?search=REV-PAGE-&page=1&pageSize=2`)
      .set(auth(adminToken));
    expect(page1.status).toBe(200);
    expect(page1.body.total).toBe(5);
    expect(page1.body.subjects).toHaveLength(2);
    expect(page1.body.subjects[0]).toHaveProperty("activeSchoolYearGradeCount");
    expect(page1.body.subjects[0]).toHaveProperty("classAssignmentCount");

    const page3 = await request(app)
      .get(`/api/admin/subject-classification?search=REV-PAGE-&page=3&pageSize=2`)
      .set(auth(adminToken));
    expect(page3.body.subjects).toHaveLength(1);

    const program = await request(app)
      .get(`/api/admin/subject-classification?search=REV-PAGE-&program=SPA`)
      .set(auth(adminToken));
    expect(program.body.total).toBe(1);

    const profile = await request(app)
      .get(`/api/admin/subject-classification?search=REV-PAGE-&profile=CORE_2026`)
      .set(auth(adminToken));
    expect(profile.body.total).toBe(1);

    const review = await request(app)
      .get(`/api/admin/subject-classification?search=REV-PAGE-&needsReview=true`)
      .set(auth(adminToken));
    expect(review.body.total).toBe(2);

    const reason = await request(app)
      .get(`/api/admin/subject-classification?search=REV-PAGE-&reason=UNKNOWN_PROFILE`)
      .set(auth(adminToken));
    expect(reason.body.total).toBe(1);

    const retired = await request(app)
      .get(`/api/admin/subject-classification?search=REV-PAGE-&retired=true`)
      .set(auth(adminToken));
    expect(retired.body.total).toBe(1);
  });

  it("returns detail fields", async () => {
    const detail = await request(app)
      .get(`/api/admin/subject-classification/${ids.APPROVE}`)
      .set(auth(adminToken));
    expect(detail.status).toBe(200);
    expect(detail.body.subject).toMatchObject({
      id: ids.APPROVE,
      needsReview: true,
      needsReviewReason: "UNKNOWN_PROFILE",
    });
    expect(detail.body.subject.learningArea).toEqual({ code: null, label: null });
  });
});

describe("D1 approve/reject/override", () => {
  it("approves without grades and audits CONFIG / SubjectClassification", async () => {
    const response = await request(app)
      .post(`/api/admin/subject-classification/${ids.APPROVE}/approve`)
      .set(auth(adminToken));

    expect(response.status).toBe(200);
    expect(response.body.subject).toMatchObject({
      gradingProfileKey: "CORE_2026",
      declaredGradingProfileKey: null,
      classificationSource: "ATLAS",
      needsReview: false,
    });
    expect(response.body.recompute).toBeNull();

    const audit = await prisma.auditLog.findFirst({
      where: { targetId: ids.APPROVE, targetType: "SubjectClassification" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.action).toBe("CONFIG");
    expect(audit?.severity).toBe("WARNING");
  });

  it("approves with grades, recomputes only the active year, and leaves history alone", async () => {
    const response = await request(app)
      .post(`/api/admin/subject-classification/${ids["APPROVE-GRADES"]}/approve`)
      .set(auth(adminToken));

    expect(response.status).toBe(200);
    expect(response.body.subject.gradingProfileKey).toBe("CORE_2026");
    expect(response.body.recompute).toBeTruthy();
    expect(response.body.recompute.scanned).toBeGreaterThanOrEqual(1);

    const active = await prisma.grade.findUniqueOrThrow({ where: { id: activeGradeId } });
    expect(active.initialGrade).toBe(81);
    expect(active.quarterlyGrade).toBe(81);

    const historical = await prisma.grade.findUniqueOrThrow({ where: { id: historicalGradeId } });
    expect(historical.initialGrade).toBe(70);
    expect(historical.quarterlyGrade).toBe(75);
  });

  it("rejects a declared profile without touching the effective key", async () => {
    const response = await request(app)
      .post(`/api/admin/subject-classification/${ids.REJECT}/reject`)
      .set(auth(adminToken));

    expect(response.status).toBe(200);
    expect(response.body.subject).toMatchObject({
      gradingProfileKey: "MAPEH_2026",
      declaredGradingProfileKey: null,
      needsReview: false,
    });

    const audit = await prisma.auditLog.findFirst({
      where: { targetId: ids.REJECT, targetType: "SubjectClassification" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.action).toBe("CONFIG");
    expect(audit?.severity).toBe("INFO");
  });

  it("overrides with an existing profile and marks the source ADMIN", async () => {
    const response = await request(app)
      .put(`/api/admin/subject-classification/${ids.OVERRIDE}/override`)
      .set(auth(adminToken))
      .send({ gradingProfileKey: "CORE_2026" });

    expect(response.status).toBe(200);
    expect(response.body.subject).toMatchObject({
      gradingProfileKey: "CORE_2026",
      classificationSource: "ADMIN",
      needsReview: false,
    });

    const audit = await prisma.auditLog.findFirst({
      where: { targetId: ids.OVERRIDE, targetType: "SubjectClassification" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.action).toBe("CONFIG");
    expect(audit?.severity).toBe("WARNING");
  });

  it("releases an admin override back to ATLAS and audits CRITICAL", async () => {
    const response = await request(app)
      .post(`/api/admin/subject-classification/${ids.OVERRIDE}/clear-override`)
      .set(auth(adminToken));

    expect(response.status).toBe(200);
    expect(response.body.subject).toMatchObject({
      gradingProfileKey: "CORE_2026",
      declaredGradingProfileKey: null,
      classificationSource: "INFERRED",
      needsReview: true,
      needsReviewReason: "MISSING_CLASSIFICATION",
    });

    const audit = await prisma.auditLog.findFirst({
      where: { targetId: ids.OVERRIDE, targetType: "SubjectClassification" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit?.action).toBe("CONFIG");
    expect(audit?.severity).toBe("CRITICAL");
  });

  it("rejects clear-override for non-admin sources and non-admin users", async () => {
    const conflict = await request(app)
      .post(`/api/admin/subject-classification/${ids.REJECT}/clear-override`)
      .set(auth(adminToken));
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("NOT_ADMIN_OVERRIDE");

    const forbidden = await request(app)
      .post(`/api/admin/subject-classification/${ids.ADMIN}/clear-override`)
      .set(auth(teacherToken));
    expect(forbidden.status).toBe(403);
  });

  it("rejects approve for admin overrides, missing declarations, and unknown profiles", async () => {    const adminConflict = await request(app)
      .post(`/api/admin/subject-classification/${ids.ADMIN}/approve`)
      .set(auth(adminToken));
    expect(adminConflict.status).toBe(409);
    expect(adminConflict.body.code).toBe("ADMIN_OVERRIDE");

    const missing = await request(app)
      .post(`/api/admin/subject-classification/${ids.MISSING}/approve`)
      .set(auth(adminToken));
    expect(missing.status).toBe(409);
    expect(missing.body.code).toBe("MISSING_DECLARED_PROFILE");

    const unknown = await request(app)
      .post(`/api/admin/subject-classification/${ids.UNKNOWN}/approve`)
      .set(auth(adminToken));
    expect(unknown.status).toBe(409);
    expect(unknown.body.code).toBe("UNKNOWN_PROFILE");

    const overrideUnknown = await request(app)
      .put(`/api/admin/subject-classification/${ids.OVERRIDE}/override`)
      .set(auth(adminToken))
      .send({ gradingProfileKey: "NOPE_2026" });
    expect(overrideUnknown.status).toBe(409);
    expect(overrideUnknown.body.code).toBe("UNKNOWN_PROFILE");
  });

  it("bulk approves mixed results", async () => {
    const response = await request(app)
      .post("/api/admin/subject-classification/bulk-approve")
      .set(auth(adminToken))
      .send({ ids: [ids["BULK-OK"], ids["BULK-ADMIN"], "missing-id"] });

    expect(response.status).toBe(200);
    expect(response.body.counts).toEqual({ approved: 1, skipped: 2, failed: 0 });
    expect(response.body.results).toHaveLength(3);
    expect(response.body.results[0]).toMatchObject({ id: ids["BULK-OK"], status: "APPROVED" });
    expect(response.body.results[1]).toMatchObject({ id: ids["BULK-ADMIN"], status: "SKIPPED" });
  });
});

describe("D1 health", () => {
  it("reports reason/source/retired/missing counts and the last catalog version", async () => {
    const response = await request(app)
      .get("/api/admin/subject-classification/health")
      .set(auth(adminToken));

    expect(response.status).toBe(200);
    expect(response.body.bySource.ADMIN).toBeGreaterThanOrEqual(1);
    expect(response.body.byReason.UNKNOWN_PROFILE).toBeGreaterThanOrEqual(1);
    expect(response.body.retired).toBeGreaterThanOrEqual(1);
    expect(response.body.missingProfile).toBeGreaterThanOrEqual(1);
    expect(response.body.lastSubjectCatalogVersion).toBe("2026.1");
  });

  it("returns active-SY grading profile options for admins only", async () => {
    const response = await request(app)
      .get("/api/admin/subject-classification/profiles")
      .set(auth(adminToken));

    expect(response.status).toBe(200);
    const keys = (response.body.profiles as Array<{ key: string }>).map((profile) => profile.key);
    expect(keys).toEqual(["CORE_2026", "MAPEH_2026"]);
    expect(response.body.profiles[0]).toMatchObject({
      writtenWorkWeight: 20,
      performanceTaskWeight: 50,
      quarterlyAssessWeight: 30,
      templateGroup: "CORE",
      source: "SYSTEM",
    });

    const teacher = await request(app)
      .get("/api/admin/subject-classification/profiles")
      .set(auth(teacherToken));
    expect(teacher.status).toBe(403);
  });
});
