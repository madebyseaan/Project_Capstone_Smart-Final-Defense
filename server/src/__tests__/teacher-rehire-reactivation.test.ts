/**
 * teacher-rehire-reactivation.test.ts — D4 (2026-12-06).
 *
 * A rehire keeps the same employeeId, so the same Teacher row must be reused.
 * Reactivation clears the prior departure and suspension; a manual suspension
 * without departure metadata is left alone.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { reactivateUserAfterRehire } from "../lib/departure";
import { shouldReactivateRehire } from "../lib/enrollproSync";

const TS = Date.now();

let departedUserId = "";
let departedTeacherId = "";
let manualUserId = "";
let manualTeacherId = "";

beforeAll(async () => {
  const departed = await prisma.user.create({
    data: {
      username: `rehire-departed-${TS}`,
      password: "x",
      role: "TEACHER",
      status: "SUSPENDED",
      suspendedAt: new Date("2026-12-01T00:00:00Z"),
      suspendedBy: "test",
      suspensionReason: "RESIGNED effective 2026-12-01",
      departureEffectiveAt: new Date("2026-12-01T00:00:00Z"),
      departureReason: "RESIGNED",
      departureState: "ACTIVE",
      departureSource: "ENROLLPRO",
      departureRecordedBy: "test",
      departureRecordedAt: new Date("2026-12-01T00:00:00Z"),
      departureSuccessors: { note: "test" },
    },
  });
  departedUserId = departed.id;
  const departedTeacher = await prisma.teacher.create({
    data: { userId: departed.id, employeeId: `REHIRE-DEP-${TS}` },
  });
  departedTeacherId = departedTeacher.id;

  const manual = await prisma.user.create({
    data: {
      username: `rehire-manual-${TS}`,
      password: "x",
      role: "TEACHER",
      status: "SUSPENDED",
      suspendedAt: new Date("2026-12-01T00:00:00Z"),
      suspensionReason: "Manual suspension",
    },
  });
  manualUserId = manual.id;
  const manualTeacher = await prisma.teacher.create({
    data: { userId: manual.id, employeeId: `REHIRE-MAN-${TS}` },
  });
  manualTeacherId = manualTeacher.id;
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({
    where: { targetId: { in: [departedTeacherId, manualTeacherId] } },
  }).catch(() => {});
  await prisma.teacher.deleteMany({
    where: { id: { in: [departedTeacherId, manualTeacherId] } },
  }).catch(() => {});
  await prisma.user.deleteMany({
    where: { id: { in: [departedUserId, manualUserId] } },
  }).catch(() => {});
});

describe("reactivateUserAfterRehire", () => {
  it("clears the departure and suspension on a rehire", async () => {
    const result = await reactivateUserAfterRehire({
      userId: departedUserId,
      source: "ENROLLPRO",
      actor: { id: "test", name: "Test" },
    });
    expect(result).toEqual({ reactivated: true, hadDeparture: true });

    const after = await prisma.user.findUniqueOrThrow({ where: { id: departedUserId } });
    expect(after.status).toBe("ACTIVE");
    expect(after.suspendedAt).toBeNull();
    expect(after.suspensionReason).toBeNull();
    expect(after.departureEffectiveAt).toBeNull();
    expect(after.departureReason).toBeNull();
    expect(after.departureState).toBeNull();
    expect(after.departureSource).toBeNull();
    expect(after.departureRecordedBy).toBeNull();
    expect(after.departureRecordedAt).toBeNull();
    expect(after.departureSuccessors).toBeNull();
  });

  it("is idempotent", async () => {
    const again = await reactivateUserAfterRehire({
      userId: departedUserId,
      source: "ENROLLPRO",
      actor: { id: "test", name: "Test" },
    });
    expect(again).toEqual({ reactivated: false, hadDeparture: false });
  });

  it("does not clear a manual suspension with no departure", async () => {
    const result = await reactivateUserAfterRehire({
      userId: manualUserId,
      source: "ENROLLPRO",
      actor: { id: "test", name: "Test" },
    });
    expect(result.reactivated).toBe(false);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: manualUserId } });
    expect(after.status).toBe("SUSPENDED");
  });
});

describe("shouldReactivateRehire", () => {
  it("accepts only explicit ACTIVE / ON_LEAVE", () => {
    expect(shouldReactivateRehire({ serviceStatus: "ACTIVE" })).toBe(true);
    expect(shouldReactivateRehire({ serviceStatus: "ON_LEAVE" })).toBe(true);
    expect(shouldReactivateRehire({ serviceStatus: "SEPARATED" })).toBe(false);
    expect(shouldReactivateRehire({ serviceStatus: "RETIRED_RESIGNED" })).toBe(false);
    expect(shouldReactivateRehire({ serviceStatus: "DROPPED_FROM_ROLLS" })).toBe(false);
    expect(shouldReactivateRehire({ serviceStatus: null })).toBe(false);
    expect(shouldReactivateRehire({})).toBe(false);
  });
});
