/**
 * atlas-load-history-route.test.ts — FIX-07b admin/registrar read-only API.
 *
 * Locks: admin/registrar can read with filters; teacher gets 403; unknown
 * filters return an empty list (not 500); rows include resolved names.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import adminRoutes from "../routes/admin";

const app = express();
app.use(express.json());
app.use("/api/admin", adminRoutes);

const SUFFIX = `${Date.now()}`;
const YEAR_LABEL = `ROUTE-LH-${SUFFIX}`;
const SCHOOL_ID = 990555;
const SCHOOL_YEAR_ID = 555;

const userIds: string[] = [];
let teacherId = "";
let sectionId = "";
let subjectId = "";

let adminToken = "";
let teacherToken = "";
let registrarToken = "";

async function createUser(tag: string, role: "ADMIN" | "TEACHER" | "REGISTRAR") {
  const user = await prisma.user.create({
    data: {
      username: `lh-route-${tag}-${SUFFIX}`,
      password: "hashed",
      role,
      status: "ACTIVE",
      firstName: "Route",
      lastName: tag,
    },
  });
  userIds.push(user.id);
  return user;
}

beforeAll(async () => {
  const admin = await createUser("admin", "ADMIN");
  const teacherUser = await createUser("teacher", "TEACHER");
  const registrar = await createUser("registrar", "REGISTRAR");

  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });
  teacherToken = signAccessToken({
    id: teacherUser.id,
    username: teacherUser.username,
    role: "TEACHER",
  });
  registrarToken = signAccessToken({
    id: registrar.id,
    username: registrar.username,
    role: "REGISTRAR",
  });

  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `LH-ROUTE-${SUFFIX}` },
  });
  teacherId = teacher.id;

  const section = await prisma.section.create({
    data: {
      name: `LH Route Section ${SUFFIX}`,
      gradeLevel: "GRADE_9",
      schoolYear: YEAR_LABEL,
      enrollproSectionId: 910001,
    },
  });
  sectionId = section.id;

  const subject = await prisma.subject.create({
    data: { code: `LHR${SUFFIX.slice(-6)}9`, name: "LH Route Subject" },
  });
  subjectId = subject.id;

  await prisma.atlasAssignmentChange.createMany({
    data: [
      {
        schoolId: SCHOOL_ID,
        schoolYearId: SCHOOL_YEAR_ID,
        atlasChangeId: 1,
        schoolYearLabel: YEAR_LABEL,
        subjectCode: "AP",
        subjectId,
        sectionExternalId: 910001,
        sectionId,
        previousFacultyId: null,
        facultyId: teacherId,
        previousAtlasId: null,
        facultyAtlasId: 7001,
        reason: "MANUAL_REASSIGNMENT",
        category: "MANUAL",
        changedAt: new Date("2026-12-10T08:00:00.000Z"),
        changedBy: "atlas-user",
        changedByName: "ATLAS Admin",
        batchKey: "batch-1",
        resolved: true,
        discrepancy: "NO_ACTIVE_CLASS",
      },
      {
        schoolId: SCHOOL_ID,
        schoolYearId: SCHOOL_YEAR_ID,
        atlasChangeId: 2,
        schoolYearLabel: YEAR_LABEL,
        subjectCode: "AP",
        subjectId,
        sectionExternalId: 910001,
        sectionId,
        previousFacultyId: teacherId,
        facultyId: null,
        previousAtlasId: 7001,
        facultyAtlasId: null,
        reason: "DEPARTURE",
        category: "TEACHER_LEAVING",
        changedAt: new Date("2026-12-11T08:00:00.000Z"),
        changedBy: "atlas-user",
        changedByName: "ATLAS Admin",
        batchKey: "batch-2",
        resolved: true,
        discrepancy: "ACTIVE_AFTER_REMOVAL",
      },
    ],
  });
});

afterAll(async () => {
  await prisma.atlasAssignmentChange
    .deleteMany({ where: { schoolId: SCHOOL_ID, schoolYearId: SCHOOL_YEAR_ID } })
    .catch(() => {});
  if (teacherId) await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  if (sectionId) await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  if (subjectId) await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
  if (userIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
  }
});

describe("GET /api/admin/teaching-load/history", () => {
  it("returns rows with resolved names for an admin", async () => {
    const res = await request(app)
      .get(`/api/admin/teaching-load/history?schoolYear=${encodeURIComponent(YEAR_LABEL)}`)
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.page).toBe(1);
    expect(res.body.limit).toBe(50);
    expect(res.body.rows).toHaveLength(2);
    // Order changedAt desc, atlasChangeId desc -> row 2 first.
    expect(res.body.rows[0].atlasChangeId).toBe(2);
    expect(res.body.rows[0].sectionName).toBe(`LH Route Section ${SUFFIX}`);
    expect(res.body.rows[0].subjectName).toBe("LH Route Subject");
    expect(res.body.rows[0].previousTeacherName).toContain("Route");
    expect(res.body.rows[0].discrepancy).toBe("ACTIVE_AFTER_REMOVAL");
    expect(res.body.rows[1].teacherName).toContain("Route");
  });

  it("filters by reason, sectionId, teacherId, and category", async () => {
    const base = `/api/admin/teaching-load/history?schoolYear=${encodeURIComponent(YEAR_LABEL)}`;
    const headers = { Authorization: `Bearer ${adminToken}` };

    const byReason = await request(app)
      .get(`${base}&reason=MANUAL_REASSIGNMENT`)
      .set(headers);
    expect(byReason.status).toBe(200);
    expect(byReason.body.total).toBe(1);
    expect(byReason.body.rows[0].atlasChangeId).toBe(1);

    const bySection = await request(app).get(`${base}&sectionId=${sectionId}`).set(headers);
    expect(bySection.status).toBe(200);
    expect(bySection.body.total).toBe(2);

    const byTeacher = await request(app).get(`${base}&teacherId=${teacherId}`).set(headers);
    expect(byTeacher.status).toBe(200);
    expect(byTeacher.body.total).toBe(2);

    const byCategory = await request(app).get(`${base}&category=TEACHER_LEAVING`).set(headers);
    expect(byCategory.status).toBe(200);
    expect(byCategory.body.total).toBe(1);
  });

  it("returns an empty list for unknown filters (not 500)", async () => {
    const res = await request(app)
      .get(
        `/api/admin/teaching-load/history?schoolYear=${encodeURIComponent(YEAR_LABEL)}&reason=NO_SUCH_REASON&sectionId=no-such-section&page=bogus&limit=9999`,
      )
      .set("Authorization", `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([]);
    expect(res.body.total).toBe(0);
    expect(res.body.page).toBe(1);
    expect(res.body.limit).toBe(200);
  });

  it("allows registrar read access", async () => {
    const res = await request(app)
      .get(`/api/admin/teaching-load/history?schoolYear=${encodeURIComponent(YEAR_LABEL)}`)
      .set("Authorization", `Bearer ${registrarToken}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
  });

  it("rejects a teacher token with 403", async () => {
    const res = await request(app)
      .get(`/api/admin/teaching-load/history?schoolYear=${encodeURIComponent(YEAR_LABEL)}`)
      .set("Authorization", `Bearer ${teacherToken}`);
    expect(res.status).toBe(403);
  });

  it("requires authentication", async () => {
    const res = await request(app).get("/api/admin/teaching-load/history");
    expect(res.status).toBe(401);
  });
});
