/**
 * atlas-cover-api.test.ts — G4: class list + class record expose `cover`
 * additively. Legacy rows (no cover) serialize exactly as before.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { invalidateSchoolYearCache } from "../lib/schoolYearResolver";
import gradesRoutes from "../routes/grades";

const YEAR = "2096-2097";
const SUFFIX = Date.now();

const app = express();
app.use(express.json());
app.use("/api/grades", gradesRoutes);

let token = "";
let teacherId = "";
let coverTeacherId = "";
let subjectId = "";
let sectionId = "";
let coveredSectionId = "";
let coveredAssignmentId = "";
let legacyAssignmentId = "";
const userIds: string[] = [];
let originalSettings: { schoolYearId: string | null; currentSchoolYear: string } | null = null;
let createdYearId = "";

beforeAll(async () => {
  // Idempotent: clear anything a previous interrupted run left behind.
  await prisma.classAssignment.deleteMany({ where: { schoolYear: YEAR } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });

  const ownerUser = await prisma.user.create({
    data: { username: `api-cover-owner-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE", firstName: "Roberto", lastName: "Alcantara" },
  });
  const coverUser = await prisma.user.create({
    data: { username: `api-cover-sub-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE", firstName: "Maria", lastName: "Santos" },
  });
  userIds.push(ownerUser.id, coverUser.id);
  token = signAccessToken({ id: ownerUser.id, username: ownerUser.username, role: "TEACHER" });

  teacherId = (await prisma.teacher.create({ data: { userId: ownerUser.id, employeeId: `API-COVER-OWNER-${SUFFIX}` } })).id;
  coverTeacherId = (await prisma.teacher.create({ data: { userId: coverUser.id, employeeId: `API-COVER-SUB-${SUFFIX}` } })).id;

  const year = await prisma.schoolYear.create({
    data: { label: YEAR, externalId: 900096, status: "ACTIVE" },
  });
  createdYearId = year.id;
  const settings = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { schoolYearId: true, currentSchoolYear: true },
  });
  originalSettings = { schoolYearId: settings?.schoolYearId ?? null, currentSchoolYear: settings?.currentSchoolYear ?? "" };
  await prisma.systemSettings.upsert({
    where: { id: "main" },
    update: { schoolYearId: year.id, currentSchoolYear: YEAR },
    create: { id: "main", schoolYearId: year.id, currentSchoolYear: YEAR },
  });
  invalidateSchoolYearCache();

  const subject = await prisma.subject.create({ data: { code: `API-COVER-${SUFFIX}`, name: "API Cover Subject" } });
  subjectId = subject.id;
  const section = await prisma.section.create({
    data: { name: `API-COVER-SEC-${SUFFIX}`, gradeLevel: "GRADE_9", schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionId = section.id;
  const coveredSection = await prisma.section.create({
    data: { name: `API-COVER-SEC2-${SUFFIX}`, gradeLevel: "GRADE_9", schoolYear: YEAR, status: "ACTIVE" },
  });
  coveredSectionId = coveredSection.id;

  const legacy = await prisma.classAssignment.create({
    data: { teacherId, subjectId, sectionId, schoolYear: YEAR, isActive: true },
  });
  legacyAssignmentId = legacy.id;

  const covered = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId,
      sectionId: coveredSectionId,
      schoolYear: YEAR,
      isActive: true,
      coverTeacherId,
      coverFrom: new Date("2026-12-01T00:00:00.000Z"),
      coverUntil: new Date("2026-12-15T00:00:00.000Z"),
      coverSource: "ATLAS",
      coverSyncedAt: new Date("2026-11-30T00:00:00.000Z"),
    },
  });
  coveredAssignmentId = covered.id;
});

afterAll(async () => {
  await prisma.grade.deleteMany({ where: { classAssignment: { schoolYear: YEAR } } });
  await prisma.classAssignment.deleteMany({ where: { schoolYear: YEAR } });
  await prisma.section.deleteMany({ where: { id: { in: [sectionId, coveredSectionId] } } });
  await prisma.subject.deleteMany({ where: { id: subjectId } });
  if (originalSettings) {
    await prisma.systemSettings.update({
      where: { id: "main" },
      data: { schoolYearId: originalSettings.schoolYearId, currentSchoolYear: originalSettings.currentSchoolYear },
    });
  }
  invalidateSchoolYearCache();
  await prisma.teacher.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await prisma.schoolYear.deleteMany({ where: { id: createdYearId } });
});

describe("GET /api/grades/my-classes (G4)", () => {
  it("carries cover additively and leaves legacy rows with cover: null", async () => {
    const res = await request(app).get("/api/grades/my-classes").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    const rows: any[] = res.body;
    const covered = rows.find((row) => row.id === coveredAssignmentId);
    const legacy = rows.find((row) => row.id === legacyAssignmentId);

    expect(covered).toBeTruthy();
    expect(covered.cover).toEqual({
      teacherName: "Maria Santos",
      from: "2026-12-01T00:00:00.000Z",
      until: "2026-12-15T00:00:00.000Z",
    });

    expect(legacy).toBeTruthy();
    expect(legacy.cover).toBeNull();
    // No pre-existing key was removed.
    for (const key of ["id", "teacherId", "subjectId", "sectionId", "schoolYear", "isActive", "subject", "section", "effectiveWeights"]) {
      expect(legacy).toHaveProperty(key);
    }
    expect(legacy.subject.id).toBe(subjectId);
    expect(legacy.section.id).toBe(sectionId);
  });
});

describe("GET /api/grades/class-record/:id (G4)", () => {
  it("carries cover on the record payload and on classAssignment", async () => {
    const res = await request(app)
      .get(`/api/grades/class-record/${coveredAssignmentId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.cover).toEqual({
      teacherName: "Maria Santos",
      from: "2026-12-01T00:00:00.000Z",
      until: "2026-12-15T00:00:00.000Z",
    });
    expect(res.body.classAssignment.coverTeacherId).toBe(coverTeacherId);
    for (const key of ["classAssignment", "classRecord", "effectiveWeights", "gradingMode", "currentTerm", "inheritedGrades", "inheritedFromTeachers", "successorTeacherName", "rotationSiblings", "locks"]) {
      expect(res.body).toHaveProperty(key);
    }
  });

  it("legacy record serializes cover: null", async () => {
    const res = await request(app)
      .get(`/api/grades/class-record/${legacyAssignmentId}`)
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.cover).toBeNull();
    expect(res.body.classAssignment.coverTeacherId).toBeNull();
  });
});
