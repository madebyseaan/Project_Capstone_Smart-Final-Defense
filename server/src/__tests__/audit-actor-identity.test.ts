/**
 * audit-actor-identity.test.ts — Verifies that authenticated requests carry the
 * actor's first/last name and that createAuditLog never falls back to a role
 * when a display name is available.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { AuditAction } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { createAuditLog } from "../lib/audit";
import { authenticateToken } from "../middleware/auth";

const SUFFIX = `AUDIT-ACTOR-${Date.now()}`;
const USERNAME = `${SUFFIX}-user`;
const TARGET = `${SUFFIX}-target`;

let userId = "";
let token = "";

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      username: USERNAME,
      password: "not-used-by-this-test",
      role: "ADMIN",
      status: "ACTIVE",
      firstName: "Ada",
      lastName: "Lovelace",
    },
    // The isolated test DB predates the full User model; select only safe columns.
    select: { id: true, username: true, role: true, firstName: true, lastName: true },
  });
  userId = user.id;
  token = signAccessToken({ id: user.id, username: user.username, role: user.role });
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { target: TARGET } });
  await prisma.user.deleteMany({ where: { id: userId } });
});

describe("authenticateToken actor identity", () => {
  it("attaches firstName/lastName from the database to req.user", async () => {
    const req = {
      headers: { authorization: `Bearer ${token}` },
      query: {},
      cookies: {},
      socket: { remoteAddress: "127.0.0.1" },
    } as unknown as Request;
    const res = {} as Response;
    const next = vi.fn() as unknown as NextFunction;

    await authenticateToken(req as never, res, next);

    expect(next).toHaveBeenCalledOnce();
    const user = (req as unknown as { user: { firstName?: string; lastName?: string; role: string } }).user;
    expect(user.firstName).toBe("Ada");
    expect(user.lastName).toBe("Lovelace");
    expect(user.role).toBe("ADMIN");
  });
});

describe("createAuditLog display name", () => {
  it("uses firstName/lastName when both are present", async () => {
    await createAuditLog(
      AuditAction.CONFIG,
      { id: userId, username: USERNAME, firstName: "Ada", lastName: "Lovelace", role: "ADMIN" },
      TARGET,
      "Config",
      "identity test",
    );
    const log = await prisma.auditLog.findFirst({ where: { target: TARGET } });
    expect(log?.userName).toBe("Ada Lovelace");
  });

  it("uses a supplied display name for lib actors without first/last", async () => {
    const target = `${TARGET}-name`;
    await createAuditLog(
      AuditAction.UPDATE,
      { id: null, name: "Teacher Score Seed", role: "REGISTRAR" },
      target,
      "Config",
      "lib actor name test",
    );
    const log = await prisma.auditLog.findFirst({ where: { target } });
    expect(log?.userName).toBe("Teacher Score Seed");
    await prisma.auditLog.deleteMany({ where: { target } });
  });

  it("falls back to the role only when no name exists at all", async () => {
    const target = `${TARGET}-role`;
    await createAuditLog(
      AuditAction.UPDATE,
      { id: null, role: "SYSTEM" },
      target,
      "Config",
      "role fallback test",
    );
    const log = await prisma.auditLog.findFirst({ where: { target } });
    expect(log?.userName).toBe("SYSTEM");
    await prisma.auditLog.deleteMany({ where: { target } });
  });
});
