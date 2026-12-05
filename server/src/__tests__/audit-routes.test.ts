/**
 * audit-routes.test.ts — Real admin audit routes against the isolated test DB.
 *
 * Mounts the admin router in a tiny Express app (the production app is built
 * inline in index.ts and is not exported). No production bootstrapping change.
 */
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { GRADE_MUTATION_WHERE } from "../lib/auditQuery";
import { resetAuditThrottle } from "../lib/auditThrottle";
import adminRouter from "../routes/admin";

const SUFFIX = `AUDIT-ROUTE-${Date.now()}`;
const TEST_USERNAME = `${SUFFIX}-admin`;

let app: express.Express;
let token = "";
let userId = "";
let gradeCountBefore = 0;

const auth = () => ({ Authorization: `Bearer ${token}` });

function localDate(year: number, month: number, day: number, hour = 0, minute = 0): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      username: TEST_USERNAME,
      password: "not-used-by-this-test",
      role: "ADMIN",
      status: "ACTIVE",
      firstName: "Route",
      lastName: "Tester",
    },
    // The isolated test DB is older than the full User model; select only the
    // columns this test and the auth middleware need.
    select: {
      id: true,
      username: true,
      role: true,
      email: true,
      firstName: true,
      lastName: true,
    },
  });
  userId = user.id;
  token = signAccessToken({
    id: user.id,
    username: user.username,
    email: user.email ?? undefined,
    role: user.role,
  });

  app = express();
  app.use(express.json());
  app.use("/admin", adminRouter);

  gradeCountBefore = await prisma.auditLog.count({ where: GRADE_MUTATION_WHERE });

  await prisma.auditLog.createMany({
    data: [
      {
        action: AuditAction.UPDATE,
        userId,
        userName: "Route Tester",
        userRole: "ADMIN",
        target: `${SUFFIX}-write`,
        targetType: "Grades",
        details: "Saved a grade",
        severity: AuditSeverity.INFO,
        outcome: "success",
        createdAt: localDate(2026, 12, 3, 0, 30),
      },
      {
        action: AuditAction.UPDATE,
        userName: "Grade Completeness",
        userRole: "SYSTEM",
        target: `${SUFFIX}-gap`,
        targetType: "Grade",
        details: "3 grade gap(s) across 3 section(s)",
        severity: AuditSeverity.CRITICAL,
        outcome: "success",
        createdAt: localDate(2026, 12, 3, 0, 45),
      },
      {
        action: AuditAction.CONFIG,
        userId,
        userName: "Route Tester",
        userRole: "ADMIN",
        target: `${SUFFIX}-other`,
        targetType: "OtherWidget",
        details: "Other activity",
        severity: AuditSeverity.INFO,
        outcome: "success",
        createdAt: localDate(2026, 12, 3, 1, 0),
      },
      {
        action: AuditAction.CONFIG,
        userId,
        userName: "ADMIN",
        userRole: "ADMIN",
        target: `${SUFFIX}-dupe-name`,
        targetType: "OtherWidget",
        details: "Same user, different stored name",
        severity: AuditSeverity.INFO,
        outcome: "success",
        createdAt: localDate(2026, 12, 3, 1, 15),
      },
      {
        action: AuditAction.UPDATE,
        userName: "Route Tester",
        userRole: "ADMIN",
        target: `${SUFFIX}-previous-day`,
        targetType: "Grades",
        details: "Previous local day",
        severity: AuditSeverity.INFO,
        outcome: "success",
        createdAt: localDate(2026, 12, 2, 23, 30),
      },
    ],
  });
  resetAuditThrottle();
});

afterAll(async () => {
  resetAuditThrottle();
  // Delete every row owned by the test user first (the new VIEW/EXPORT rows
  // use the "Audit Log" target and would otherwise survive the SUFFIX filter,
  // then block the User delete on the FK).
  await prisma.auditLog.deleteMany({ where: { userId } });
  await prisma.auditLog.deleteMany({ where: { target: { contains: SUFFIX } } });
  await prisma.user.deleteMany({ where: { username: TEST_USERNAME } });
});

describe("GET /admin/logs validation", () => {
  it("rejects a non-numeric limit with 400", async () => {
    const res = await request(app).get("/admin/logs?limit=abc").set(auth());
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Validation failed");
  });

  it("rejects an unknown action with 400", async () => {
    const res = await request(app).get("/admin/logs?action=bogus").set(auth());
    expect(res.status).toBe(400);
  });

  it("rejects a negative offset with 400", async () => {
    const res = await request(app).get("/admin/logs?offset=-5").set(auth());
    expect(res.status).toBe(400);
  });

  it("rejects a query-param token on a non-stream route", async () => {
    const res = await request(app).get(
      `/admin/logs?token=${encodeURIComponent(token)}`
    );
    expect(res.status).toBe(401);
  });

  it("clamps an oversized limit to 200", async () => {
    const res = await request(app).get("/admin/logs?limit=9999").set(auth());
    expect(res.status).toBe(200);
    expect(res.body.logs.length).toBeLessThanOrEqual(200);
  });

  it("accepts a normal filtered query", async () => {
    const res = await request(app)
      .get(`/admin/logs?action=update&limit=5&search=${SUFFIX}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.logs.length).toBeGreaterThan(0);
  });
});

describe("GET /admin/logs semantics", () => {
  it("returns the true local calendar day for date-only from/to", async () => {
    const res = await request(app)
      .get(`/admin/logs?from=2026-12-03&to=2026-12-03&search=${SUFFIX}&limit=50`)
      .set(auth());
    expect(res.status).toBe(200);
    const targets = res.body.logs.map((row: { target: string }) => row.target);
    expect(targets).toContain(`${SUFFIX}-write`);
    expect(targets).not.toContain(`${SUFFIX}-previous-day`); // 23:30 local on Dec 2 is not Dec 3
  });

  it("excludes the previous local day when from/to is Dec 3", async () => {
    const res = await request(app)
      .get(`/admin/logs?from=2026-12-03&to=2026-12-03&search=${SUFFIX}-previous-day`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });

  it("counts only real grade writes in gradeChanges", async () => {
    const res = await request(app)
      .get(`/admin/logs?search=${SUFFIX}&limit=50`)
      .set(auth());
    expect(res.status).toBe(200);
    // Two fixture rows are "Grades" writes; the "Grade" completeness report is not.
    expect(res.body.counts.gradeChanges).toBe(gradeCountBefore + 2);
  });

  it("filters 'other' without returning categorized rows", async () => {
    const res = await request(app)
      .get(`/admin/logs?category=other&search=${SUFFIX}&limit=50`)
      .set(auth());
    expect(res.status).toBe(200);
    const targets = res.body.logs.map((row: { target: string }) => row.target);
    expect(targets).toContain(`${SUFFIX}-other`);
    expect(targets).toContain(`${SUFFIX}-dupe-name`);
    expect(targets).not.toContain(`${SUFFIX}-write`);
    expect(targets).not.toContain(`${SUFFIX}-gap`);
  });
});

describe("GET /admin/logs/export", () => {
  it("returns CSV for the same filters", async () => {
    const res = await request(app)
      .get(`/admin/logs/export?search=${SUFFIX}`)
      .set(auth());
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    expect(res.text).toContain(`${SUFFIX}-write`);
  });
});

describe("audit-of-audit", () => {
  it("writes one silent VIEW row per throttle window", async () => {
    resetAuditThrottle();
    const before = await prisma.auditLog.count({
      where: { action: AuditAction.VIEW, userId },
    });

    const first = await request(app)
      .get(`/admin/logs?search=${SUFFIX}&limit=5`)
      .set(auth());
    const second = await request(app)
      .get(`/admin/logs?search=${SUFFIX}&limit=5`)
      .set(auth());
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const rows = await prisma.auditLog.findMany({
      where: { action: AuditAction.VIEW, userId },
      orderBy: { createdAt: "desc" },
    });
    expect(rows.length).toBe(before + 1);
    expect(rows[0].target).toBe("Audit Log");
    expect(rows[0].targetType).toBe("AuditLog");
    expect(rows[0].severity).toBe(AuditSeverity.INFO);
    expect(rows[0].details).toContain("Viewed audit logs");
    // The free-text search must never be copied into the audit row.
    expect(rows[0].details).not.toContain(SUFFIX);
    expect(rows[0].metadata).toMatchObject({ page: 1, limit: 5 });
  });

  it("categorizes audit-of-audit rows under system, not other", async () => {
    resetAuditThrottle();
    await request(app)
      .get(`/admin/logs?search=${SUFFIX}&limit=5`)
      .set(auth());

    const search = encodeURIComponent("Audit Log");
    const system = await request(app)
      .get(`/admin/logs?action=view&category=system&search=${search}`)
      .set(auth());
    const other = await request(app)
      .get(`/admin/logs?action=view&category=other&search=${search}`)
      .set(auth());

    expect(system.status).toBe(200);
    expect(other.status).toBe(200);
    expect(
      system.body.logs.some((row: { action: string }) => row.action === "view")
    ).toBe(true);
    expect(
      other.body.logs.some((row: { action: string }) => row.action === "view")
    ).toBe(false);
  });

  it("writes a WARNING EXPORT row for a CSV export", async () => {
    const res = await request(app)
      .get(`/admin/logs/export?search=${SUFFIX}`)
      .set(auth());
    expect(res.status).toBe(200);

    // The search also matches the test user's own audit-of-audit rows through
    // the User relation, so compare the row to the response header instead of
    // hard-coding a fixture count.
    const exported = Number(res.headers["x-audit-export-count"]);
    expect(exported).toBeGreaterThan(0);

    const row = await prisma.auditLog.findFirst({
      where: { action: AuditAction.EXPORT, userId },
      orderBy: { createdAt: "desc" },
    });
    expect(row).toBeTruthy();
    expect(row?.target).toBe("Audit Log Export");
    expect(row?.targetType).toBe("AuditLog");
    expect(row?.severity).toBe(AuditSeverity.WARNING);
    expect(row?.metadata).toMatchObject({ exported, truncated: false });
  });
});
