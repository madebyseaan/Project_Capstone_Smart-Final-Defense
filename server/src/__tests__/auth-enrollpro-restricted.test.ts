/**
 * auth-enrollpro-restricted.test.ts — a teacher whose EnrollPro password is
 * correct but whose EnrollPro *portal* is restricted must still reach SMART.
 *
 * EnrollPro returns `403 TEACHER_ACCESS_RESTRICTED` for subject teachers
 * without a class advisory or administrative assignment, and tells them to use
 * SMART. Treating that 403 as "EnrollPro unreachable" locked these teachers out
 * of the very system EnrollPro points them to.
 */

import express from "express";
import request from "supertest";
import bcrypt from "bcryptjs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/enrollproClient", () => ({
  validateEnrollProTeacherCredentials: vi.fn(),
}));

vi.mock("../lib/syncCache", () => ({
  getCachedEnrollProTeachers: vi.fn(),
}));

vi.mock("../lib/syncCoordinator", () => ({
  triggerImmediateSync: vi.fn(),
}));

import authRoutes from "../routes/auth";
import { prisma } from "../lib/prisma";
import { validateEnrollProTeacherCredentials } from "../lib/enrollproClient";

const mockValidate = vi.mocked(validateEnrollProTeacherCredentials);

const SUFFIX = Date.now();
const OLD_PASSWORD = "OldLocalHash123!";
const NEW_PASSWORD = "RestrictedTeacher123!";
const EXISTING_ID = `EPR-EXISTING-${SUFFIX}`;
const UNLINKED_ID = `EPR-UNLINKED-${SUFFIX}`;
const SUSPENDED_ID = `EPR-SUSPENDED-${SUFFIX}`;

const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);

const RESTRICTION_MESSAGE =
  "Access restricted. Subject teachers without class advisory or administrative assignments cannot access EnrollPro. Please use SMART for grading and classroom records.";

function restrictedResult() {
  return {
    isReachable: true,
    restricted: true,
    restrictionMessage: RESTRICTION_MESSAGE,
  };
}

async function createTeacher(username: string, status: "ACTIVE" | "SUSPENDED" = "ACTIVE") {
  // Idempotent: two tests in this file use the same account. An upsert keeps the
  // suite order-independent and safe to re-run against a dirty test DB.
  const password = await bcrypt.hash(OLD_PASSWORD, 10);
  return prisma.user.upsert({
    where: { username },
    update: { status, password },
    create: {
      username,
      email: `${username}@deped.gov.ph`,
      password,
      role: "TEACHER",
      status,
      firstName: "Restricted",
      lastName: "Teacher",
    },
  });
}

function login(username: string, password = NEW_PASSWORD) {
  return request(app)
    .post("/api/auth/login")
    .send({ email: username, password, portal: "TEACHER" });
}

beforeEach(() => {
  mockValidate.mockReset();
  mockValidate.mockImplementation(async () => restrictedResult());
});

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: { username: { in: [EXISTING_ID, UNLINKED_ID, SUSPENDED_ID] } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);

  await prisma.refreshToken.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
  await prisma.auditLog.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { userId: { in: ids } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
});

describe("POST /api/auth/login — EnrollPro 403 TEACHER_ACCESS_RESTRICTED", () => {
  it("admits an existing ACTIVE teacher with authMode enrollpro-restricted", async () => {
    const created = await createTeacher(EXISTING_ID);

    const res = await login(EXISTING_ID);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.authMode).toBe("enrollpro-restricted");
    expect(res.body.user.username).toBe(EXISTING_ID);

    const stored = await prisma.user.findUnique({
      where: { id: created.id },
      select: { lastEnrollProAuthAt: true, password: true },
    });
    expect(stored?.lastEnrollProAuthAt).toBeTruthy();
    // The proven password refreshes the offline-grace cache.
    expect(await bcrypt.compare(NEW_PASSWORD, stored!.password)).toBe(true);
  });

  it("never reports an EnrollPro outage for a restricted account", async () => {
    await createTeacher(EXISTING_ID);

    const res = await login(EXISTING_ID);

    expect(res.body.code).not.toBe("ENROLLPRO_UNAVAILABLE");
  });

  it("returns an explicit 403 when no SMART teacher account is linked", async () => {
    const res = await login(UNLINKED_ID);

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("ENROLLPRO_PORTAL_RESTRICTED");
    expect(res.body.message).toContain("no SMART teacher account");
    expect(await prisma.user.findUnique({ where: { username: UNLINKED_ID } })).toBeNull();
  });

  it("still blocks a non-ACTIVE account with the accurate status reason", async () => {
    await createTeacher(SUSPENDED_ID, "SUSPENDED");

    const res = await login(SUSPENDED_ID);

    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/deactivated|removed from EnrollPro/i);
    expect(res.body.token).toBeUndefined();
  });
});
