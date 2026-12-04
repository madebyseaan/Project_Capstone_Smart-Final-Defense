/**
 * auth-faculty-feed.test.ts — the EnrollPro faculty gate must not turn a
 * degraded integration feed into a login outage.
 *
 * Credential proof comes from EnrollPro /auth/login. The faculty roster is a
 * second source. Only a non-empty roster that positively omits the teacher may
 * block an existing ACTIVE account; an empty/unavailable roster must defer to
 * the sync/prune engine. New accounts still require positive roster proof.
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
import { getCachedEnrollProTeachers } from "../lib/syncCache";
import type { EnrollProTeacher } from "../lib/enrollproClient";

const mockValidate = vi.mocked(validateEnrollProTeacherCredentials);
const mockFaculty = vi.mocked(getCachedEnrollProTeachers);

const SUFFIX = Date.now();
const PASSWORD = "FacultyGate123!";
const EMPTY_ROSTER_ID = `GATE-EMPTY-${SUFFIX}`;
const EXCLUDED_ID = `GATE-EXCLUDED-${SUFFIX}`;
const INCLUDED_ID = `GATE-INCLUDED-${SUFFIX}`;
const NEW_EMPTY_ID = `GATE-NEW-EMPTY-${SUFFIX}`;
const NEW_NONMEMBER_ID = `GATE-NEW-NONMEMBER-${SUFFIX}`;
const NEW_MEMBER_ID = `GATE-NEW-MEMBER-${SUFFIX}`;

const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);

function epTeacher(employeeId: string) {
  return {
    employeeId,
    accountName: employeeId,
    firstName: "Faculty",
    lastName: "Gate",
    roles: ["TEACHER"],
  };
}

function facultyRow(employeeId: string): EnrollProTeacher {
  return { employeeId } as unknown as EnrollProTeacher;
}

async function createTeacher(username: string) {
  const user = await prisma.user.create({
    data: {
      username,
      email: `${username}@deped.gov.ph`,
      password: await bcrypt.hash(PASSWORD, 10),
      role: "TEACHER",
      status: "ACTIVE",
      firstName: "Faculty",
      lastName: "Gate",
    },
  });
  return user;
}

function login(username: string) {
  return request(app)
    .post("/api/auth/login")
    .send({ email: username, password: PASSWORD, portal: "TEACHER" });
}

beforeEach(() => {
  mockValidate.mockReset();
  mockFaculty.mockReset();
  mockValidate.mockImplementation(async (accountName: string) => ({
    isReachable: true,
    user: epTeacher(accountName),
  }));
});

afterAll(async () => {
  const users = await prisma.user.findMany({
    where: {
      username: {
        in: [EMPTY_ROSTER_ID, EXCLUDED_ID, INCLUDED_ID, NEW_EMPTY_ID, NEW_NONMEMBER_ID, NEW_MEMBER_ID],
      },
    },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);

  await prisma.refreshToken
    .deleteMany({ where: { userId: { in: ids } } })
    .catch(() => {});
  await prisma.auditLog
    .deleteMany({
      where: { OR: [{ userId: { in: ids } }, { target: { contains: String(SUFFIX) } }] },
    })
    .catch(() => {});
  await prisma.teacher
    .deleteMany({ where: { userId: { in: ids } } })
    .catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
});

describe("POST /api/auth/login — EnrollPro faculty roster gate", () => {
  it("allows an existing ACTIVE teacher when the roster feed is empty", async () => {
    await createTeacher(EMPTY_ROSTER_ID);
    mockFaculty.mockResolvedValue([]);

    const res = await login(EMPTY_ROSTER_ID);

    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.user.username).toBe(EMPTY_ROSTER_ID);
  });

  it("blocks an existing ACTIVE teacher when a non-empty roster omits them", async () => {
    await createTeacher(EXCLUDED_ID);
    mockFaculty.mockResolvedValue([facultyRow("SOMEONE-ELSE")]);

    const res = await login(EXCLUDED_ID);

    expect(res.status).toBe(401);
    expect(res.body.message).toContain("not a current faculty member");
    expect(res.body.token).toBeUndefined();
  });

  it("allows an existing ACTIVE teacher when the roster includes them", async () => {
    await createTeacher(INCLUDED_ID);
    mockFaculty.mockResolvedValue([facultyRow(INCLUDED_ID)]);

    const res = await login(INCLUDED_ID);

    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
  });

  it("does not auto-create a new teacher from an empty roster", async () => {
    mockFaculty.mockResolvedValue([]);

    const res = await login(NEW_EMPTY_ID);

    expect(res.status).toBe(503);
    expect(res.body.message).toContain("Could not verify");
    const created = await prisma.user.findUnique({ where: { username: NEW_EMPTY_ID } });
    expect(created).toBeNull();
  });

  it("does not auto-create a new teacher excluded by a non-empty roster", async () => {
    mockFaculty.mockResolvedValue([facultyRow("SOMEONE-ELSE")]);

    const res = await login(NEW_NONMEMBER_ID);

    expect(res.status).toBe(401);
    expect(res.body.message).toContain("not a current faculty member");
    const created = await prisma.user.findUnique({ where: { username: NEW_NONMEMBER_ID } });
    expect(created).toBeNull();
  });

  it("auto-creates a new teacher proven by a non-empty roster", async () => {
    mockFaculty.mockResolvedValue([facultyRow(NEW_MEMBER_ID)]);

    const res = await login(NEW_MEMBER_ID);

    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    const created = await prisma.user.findUnique({ where: { username: NEW_MEMBER_ID } });
    expect(created).not.toBeNull();
  });
});
