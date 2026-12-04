/**
 * auth-departed.test.ts — login response for a closed teacher account.
 *
 * The specific notice is allowed only after the password was verified locally
 * *and* that hash came from a successful EnrollPro login. A bootstrap sync
 * password must never be enough to reveal the account's employment status.
 */

import express from "express";
import request from "supertest";
import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../lib/enrollproClient", () => ({
  validateEnrollProTeacherCredentials: vi.fn(async () => ({ isReachable: true, user: null })),
}));

vi.mock("../lib/syncCache", () => ({
  getCachedEnrollProTeachers: vi.fn(async () => []),
}));

vi.mock("../lib/syncCoordinator", () => ({
  triggerImmediateSync: vi.fn(),
}));

import authRoutes from "../routes/auth";
import { prisma } from "../lib/prisma";

const SUFFIX = Date.now();
const PASSWORD = "DepartedPass123!";
const DEPARTED_ID = `DEP-AUTH-${SUFFIX}`;
const BOOTSTRAP_ID = `DEP-BOOT-${SUFFIX}`;
const SCHEDULED_ID = `DEP-SCHED-${SUFFIX}`;

const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);

const userIds: string[] = [];

async function createTeacher(
  username: string,
  data: {
    status: "ACTIVE" | "SUSPENDED";
    departureEffectiveAt: Date;
    departureState: "ACTIVE" | "SCHEDULED";
    lastEnrollProAuthAt: Date | null;
  },
) {
  const password = await bcrypt.hash(PASSWORD, 10);
  const user = await prisma.user.create({
    data: {
      username,
      email: `${username}@deped.gov.ph`,
      password,
      role: "TEACHER",
      firstName: "Test",
      lastName: "Departed",
      departureReason: "RESIGNED",
      departureSource: "ATLAS",
      ...data,
    },
  });
  userIds.push(user.id);
  return user;
}

beforeAll(async () => {
  await createTeacher(DEPARTED_ID, {
    status: "SUSPENDED",
    departureEffectiveAt: new Date("2026-12-02T00:00:00.000Z"),
    departureState: "ACTIVE",
    lastEnrollProAuthAt: new Date("2026-11-01T00:00:00.000Z"),
  });

  await createTeacher(BOOTSTRAP_ID, {
    status: "SUSPENDED",
    departureEffectiveAt: new Date("2026-12-02T00:00:00.000Z"),
    departureState: "ACTIVE",
    lastEnrollProAuthAt: null,
  });

  await createTeacher(SCHEDULED_ID, {
    status: "ACTIVE",
    departureEffectiveAt: new Date("2026-12-15T00:00:00.000Z"),
    departureState: "SCHEDULED",
    lastEnrollProAuthAt: new Date("2026-11-01T00:00:00.000Z"),
  });
});

afterAll(async () => {
  await prisma.auditLog
    .deleteMany({
      where: { OR: [{ userId: { in: userIds } }, { targetId: { in: userIds } }] },
    })
    .catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
});

describe("POST /api/auth/login — departed teacher", () => {
  it("returns ACCOUNT_DEPARTED after a verified local password", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: DEPARTED_ID, password: PASSWORD, portal: "TEACHER" });

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({
      code: "ACCOUNT_DEPARTED",
      effectiveDate: "2026-12-02",
      reason: "RESIGNED",
    });
    expect(res.body.message).toContain("resignation effective 2 December 2026");
    expect(res.body.token).toBeUndefined();
  });

  it("keeps the neutral 401 when the local hash was only a bootstrap password", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: BOOTSTRAP_ID, password: PASSWORD, portal: "TEACHER" });

    expect(res.status).toBe(401);
    expect(res.body.message).toContain("Invalid employee ID or password");
    expect(res.body.code).toBeUndefined();
  });

  it("does not name a departure that is still scheduled for the future", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: SCHEDULED_ID, password: PASSWORD, portal: "TEACHER" });

    expect(res.status).toBe(401);
    expect(res.body.code).not.toBe("ACCOUNT_DEPARTED");
  });
});
