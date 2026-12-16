/**
 * admin-departure-route.test.ts — POST /api/admin/teachers/:id/departure
 * allow-list for the FIX-07a retirement reasons.
 *
 * Locks:
 *   - RETIRED and RETIRED_OR_RESIGNED are accepted and stored;
 *   - an unknown reason is rejected with 400;
 *   - non-admin roles (TEACHER, REGISTRAR) get 403 and mutate nothing.
 *
 * Runs on the *_test DB only; every row it creates is removed in afterAll.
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

const SUFFIX = Date.now();
const EFFECTIVE_DATE = "2099-06-01";

const createdUserIds: string[] = [];
const createdTeacherIds: string[] = [];

let adminToken = "";
let teacherToken = "";
let registrarToken = "";
let retiredTeacherId = "";
let retiredUserId = "";
let combinedTeacherId = "";
let combinedUserId = "";
let untouchedTeacherId = "";
let untouchedUserId = "";

async function createUser(input: {
  tag: string;
  role: "ADMIN" | "TEACHER" | "REGISTRAR";
}): Promise<{ id: string; username: string }> {
  const user = await prisma.user.create({
    data: {
      username: `dep-route-${input.tag}-${SUFFIX}`,
      password: "hashed",
      role: input.role,
      status: "ACTIVE",
      firstName: "Route",
      lastName: input.tag,
    },
  });
  createdUserIds.push(user.id);
  return { id: user.id, username: user.username };
}

async function createTargetTeacher(tag: string): Promise<{ userId: string; teacherId: string }> {
  const user = await createUser({ tag: `target-${tag}`, role: "TEACHER" });
  const teacher = await prisma.teacher.create({
    data: { userId: user.id, employeeId: `EMP-ROUTE-${tag}-${SUFFIX}` },
  });
  createdTeacherIds.push(teacher.id);
  return { userId: user.id, teacherId: teacher.id };
}

beforeAll(async () => {
  const admin = await createUser({ tag: "admin", role: "ADMIN" });
  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });

  const teacherActor = await createUser({ tag: "teacher-actor", role: "TEACHER" });
  teacherToken = signAccessToken({
    id: teacherActor.id,
    username: teacherActor.username,
    role: "TEACHER",
  });

  const registrarActor = await createUser({ tag: "registrar-actor", role: "REGISTRAR" });
  registrarToken = signAccessToken({
    id: registrarActor.id,
    username: registrarActor.username,
    role: "REGISTRAR",
  });

  const retired = await createTargetTeacher("retired");
  retiredUserId = retired.userId;
  retiredTeacherId = retired.teacherId;

  const combined = await createTargetTeacher("combined");
  combinedUserId = combined.userId;
  combinedTeacherId = combined.teacherId;

  const untouched = await createTargetTeacher("untouched");
  untouchedUserId = untouched.userId;
  untouchedTeacherId = untouched.teacherId;
});

afterAll(async () => {
  const targetUserIds = [retiredUserId, combinedUserId, untouchedUserId].filter(Boolean);
  if (targetUserIds.length > 0) {
    await prisma.auditLog
      .deleteMany({ where: { targetId: { in: targetUserIds } } })
      .catch(() => {});
  }
  if (createdTeacherIds.length > 0) {
    await prisma.teacher
      .deleteMany({ where: { id: { in: createdTeacherIds } } })
      .catch(() => {});
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  }
});

describe("POST /api/admin/teachers/:id/departure — reason allow-list", () => {
  it("accepts RETIRED and stores it on the teacher's user", async () => {
    const res = await request(app)
      .post(`/api/admin/teachers/${retiredTeacherId}/departure`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ effectiveDate: EFFECTIVE_DATE, reason: "RETIRED" });

    expect(res.status).toBe(200);
    expect(res.body.mode).toBe("scheduled");

    const user = await prisma.user.findUniqueOrThrow({ where: { id: retiredUserId } });
    expect(user.departureReason).toBe("RETIRED");
    expect(user.departureState).toBe("SCHEDULED");
    expect(user.departureEffectiveAt?.toISOString().slice(0, 10)).toBe(EFFECTIVE_DATE);
  });

  it("accepts RETIRED_OR_RESIGNED and stores it on the teacher's user", async () => {
    const res = await request(app)
      .post(`/api/admin/teachers/${combinedTeacherId}/departure`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ effectiveDate: EFFECTIVE_DATE, reason: "RETIRED_OR_RESIGNED" });

    expect(res.status).toBe(200);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: combinedUserId } });
    expect(user.departureReason).toBe("RETIRED_OR_RESIGNED");
  });

  it("rejects an unknown reason with 400 and records no departure", async () => {
    const res = await request(app)
      .post(`/api/admin/teachers/${untouchedTeacherId}/departure`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ effectiveDate: EFFECTIVE_DATE, reason: "BOGUS" });

    expect(res.status).toBe(400);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: untouchedUserId } });
    expect(user.departureEffectiveAt).toBeNull();
    expect(user.departureReason).toBeNull();
    expect(user.departureState).toBeNull();
  });

  it("rejects a teacher token with 403 and records no departure", async () => {
    const res = await request(app)
      .post(`/api/admin/teachers/${untouchedTeacherId}/departure`)
      .set("Authorization", `Bearer ${teacherToken}`)
      .send({ effectiveDate: EFFECTIVE_DATE, reason: "RETIRED" });

    expect(res.status).toBe(403);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: untouchedUserId } });
    expect(user.departureEffectiveAt).toBeNull();
    expect(user.departureReason).toBeNull();
  });

  it("rejects a registrar token with 403 and records no departure", async () => {
    const res = await request(app)
      .post(`/api/admin/teachers/${untouchedTeacherId}/departure`)
      .set("Authorization", `Bearer ${registrarToken}`)
      .send({ effectiveDate: EFFECTIVE_DATE, reason: "RETIRED" });

    expect(res.status).toBe(403);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: untouchedUserId } });
    expect(user.departureEffectiveAt).toBeNull();
    expect(user.departureReason).toBeNull();
  });
});
