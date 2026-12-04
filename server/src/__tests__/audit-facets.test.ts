/**
 * audit-facets.test.ts — One staff row per user, regardless of how the stored
 * name/role changed over time. Guards the duplicate staff + duplicate React
 * key bug.
 */
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import adminRouter from "../routes/admin";

const SUFFIX = `AUDIT-FACET-${Date.now()}`;
const ADMIN_USERNAME = `${SUFFIX}-admin`;
const ACTOR_USERNAME = `${SUFFIX}-actor`;

let app: express.Express;
let token = "";
let adminId = "";
let actorId = "";

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: {
      username: ADMIN_USERNAME,
      password: "not-used",
      role: "ADMIN",
      status: "ACTIVE",
      firstName: "Facet",
      lastName: "Admin",
    },
    select: { id: true, username: true, role: true },
  });
  const actor = await prisma.user.create({
    data: {
      username: ACTOR_USERNAME,
      password: "not-used",
      role: "TEACHER",
      status: "ACTIVE",
      firstName: "Ada",
      lastName: "Lovelace",
    },
    select: { id: true, username: true, role: true },
  });
  adminId = admin.id;
  actorId = actor.id;
  token = signAccessToken({ id: admin.id, username: admin.username, role: admin.role });

  app = express();
  app.use(express.json());
  app.use("/admin", adminRouter);

  const row = (userId: string, userName: string, userRole: string, target: string, at: Date) => ({
    action: AuditAction.UPDATE,
    userId,
    userName,
    userRole,
    target,
    targetType: "Grades",
    details: "fixture",
    severity: AuditSeverity.INFO,
    outcome: "success",
    createdAt: at,
  });

  await prisma.auditLog.createMany({
    data: [
      row(adminId, "Facet Admin", "ADMIN", `${SUFFIX}-a1`, new Date(2026, 11, 3, 1, 0)),
      row(adminId, "ADMIN", "ADMIN", `${SUFFIX}-a2`, new Date(2026, 11, 3, 1, 5)),
      row(adminId, "Facet Admin", "ADMIN", `${SUFFIX}-a3`, new Date(2026, 11, 3, 1, 10)),
      row(actorId, "Ada Lovelace", "TEACHER", `${SUFFIX}-t1`, new Date(2026, 11, 3, 1, 15)),
    ],
  });
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { target: { contains: SUFFIX } } });
  await prisma.user.deleteMany({ where: { username: { in: [ADMIN_USERNAME, ACTOR_USERNAME] } } });
});

describe("GET /admin/logs/facets", () => {
  it("returns one actor per userId with the summed count", async () => {
    const res = await request(app)
      .get("/admin/logs/facets")
      .set({ Authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);

    const adminRows = res.body.actors.filter(
      (actor: { userId: string }) => actor.userId === adminId,
    );
    expect(adminRows).toHaveLength(1);
    expect(adminRows[0].total).toBe(3);
    expect(adminRows[0].name).toBe("Facet Admin");
    expect(adminRows[0].role).toBe("ADMIN");

    const actorRows = res.body.actors.filter(
      (actor: { userId: string }) => actor.userId === actorId,
    );
    expect(actorRows).toHaveLength(1);
    expect(actorRows[0].total).toBe(1);
    expect(actorRows[0].name).toBe("Ada Lovelace");
  });
});
