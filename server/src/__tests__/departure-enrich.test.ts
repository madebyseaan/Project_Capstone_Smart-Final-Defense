/**
 * departure-enrich.test.ts — FIX-07a2 enrichment of an already-recorded
 * departure reason.
 *
 * Locks the exact precedence matrix, proves the DB helper changes only
 * departureReason + departureSource, writes one WARNING audit row per change,
 * and never downgrades DECEASED. Runs on the *_test DB only.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { shouldEnrichDepartureReason } from "../lib/atlasDepartures";
import { enrichRecordedDepartureReason } from "../lib/departure";

const STORED_REASONS = [
  null,
  "",
  "RESIGNED",
  "RETIRED",
  "RETIRED_OR_RESIGNED",
  "LEFT",
  "OTHER",
  "TRANSFERRED",
  "DECEASED",
] as const;

describe("shouldEnrichDepartureReason — precedence matrix", () => {
  it("DECEASED enriches anything except an already DECEASED reason", () => {
    for (const stored of STORED_REASONS) {
      expect(shouldEnrichDepartureReason(stored, "DECEASED")).toBe(stored !== "DECEASED");
    }
  });

  it("RETIRED enriches generic reasons and never downgrades RETIRED or DECEASED", () => {
    for (const stored of [
      null,
      "",
      "RESIGNED",
      "RETIRED_OR_RESIGNED",
      "LEFT",
      "OTHER",
      "TRANSFERRED",
    ] as const) {
      expect(shouldEnrichDepartureReason(stored, "RETIRED")).toBe(true);
    }
    for (const stored of ["RETIRED", "DECEASED"] as const) {
      expect(shouldEnrichDepartureReason(stored, "RETIRED")).toBe(false);
    }
  });

  it("RETIRED_OR_RESIGNED enriches generic reasons but never RETIRED/RETIRED_OR_RESIGNED/DECEASED", () => {
    for (const stored of [null, "", "RESIGNED", "LEFT", "OTHER", "TRANSFERRED"] as const) {
      expect(shouldEnrichDepartureReason(stored, "RETIRED_OR_RESIGNED")).toBe(true);
    }
    for (const stored of ["RETIRED", "RETIRED_OR_RESIGNED", "DECEASED"] as const) {
      expect(shouldEnrichDepartureReason(stored, "RETIRED_OR_RESIGNED")).toBe(false);
    }
  });

  it("RESIGNED, LEFT and OTHER never enrich any stored reason", () => {
    for (const resolved of ["RESIGNED", "LEFT", "OTHER"] as const) {
      for (const stored of STORED_REASONS) {
        expect(shouldEnrichDepartureReason(stored, resolved)).toBe(false);
      }
    }
  });
});

describe("enrichRecordedDepartureReason — DB + audit", () => {
  const SUFFIX = Date.now();
  const EFFECTIVE = new Date("2026-11-30T00:00:00.000Z");
  const RECORDED_AT = new Date("2026-11-01T08:00:00.000Z");
  const SUSPENDED_AT = new Date("2026-11-30T00:00:00.000Z");

  let resigningUserId = "";
  let resigningTeacherId = "";
  let deceasedUserId = "";
  let deceasedTeacherId = "";
  const createdUserIds: string[] = [];
  const createdTeacherIds: string[] = [];

  async function createDepartedTeacher(input: {
    tag: string;
    departureReason: string;
    departureSource: string;
  }): Promise<{ userId: string; teacherId: string }> {
    const user = await prisma.user.create({
      data: {
        username: `enrich-${input.tag}-${SUFFIX}`,
        password: "hashed",
        role: "TEACHER",
        status: "SUSPENDED",
        suspendedAt: SUSPENDED_AT,
        suspendedBy: "admin-test",
        suspensionReason: `Departed effective ${EFFECTIVE.toISOString().slice(0, 10)}`,
        departureEffectiveAt: EFFECTIVE,
        departureReason: input.departureReason,
        departureRecordedBy: "admin-test",
        departureRecordedAt: RECORDED_AT,
        departureState: "ACTIVE",
        departureSource: input.departureSource,
        departureSuccessors: [
          { classAssignmentId: `ca-${input.tag}-${SUFFIX}`, successorTeacherId: "succ-test" },
        ],
      },
    });
    const teacher = await prisma.teacher.create({
      data: { userId: user.id, employeeId: `EMP-ENRICH-${input.tag}-${SUFFIX}` },
    });
    createdUserIds.push(user.id);
    createdTeacherIds.push(teacher.id);
    return { userId: user.id, teacherId: teacher.id };
  }

  beforeAll(async () => {
    const resigning = await createDepartedTeacher({
      tag: "resigned",
      departureReason: "RESIGNED",
      departureSource: "ADMIN",
    });
    resigningUserId = resigning.userId;
    resigningTeacherId = resigning.teacherId;

    const deceased = await createDepartedTeacher({
      tag: "deceased",
      departureReason: "DECEASED",
      departureSource: "ADMIN",
    });
    deceasedUserId = deceased.userId;
    deceasedTeacherId = deceased.teacherId;
  });

  afterAll(async () => {
    await prisma.auditLog
      .deleteMany({ where: { targetId: { in: createdUserIds } } })
      .catch(() => {});
    await prisma.teacher
      .deleteMany({ where: { id: { in: createdTeacherIds } } })
      .catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
  });

  it("enriches RESIGNED → RETIRED_OR_RESIGNED, touches only reason + source, and writes one WARNING audit", async () => {
    const before = await prisma.user.findUniqueOrThrow({ where: { id: resigningUserId } });

    const result = await enrichRecordedDepartureReason({
      userId: resigningUserId,
      reason: "RETIRED_OR_RESIGNED",
    });
    expect(result).toEqual({ enriched: true, previousReason: "RESIGNED" });

    const after = await prisma.user.findUniqueOrThrow({ where: { id: resigningUserId } });
    expect(after.departureReason).toBe("RETIRED_OR_RESIGNED");
    expect(after.departureSource).toBe("ATLAS");

    // Every other field stays byte-identical.
    expect(after.departureEffectiveAt?.toISOString()).toBe(
      before.departureEffectiveAt?.toISOString(),
    );
    expect(after.departureState).toBe(before.departureState);
    expect(after.status).toBe(before.status);
    expect(after.suspendedAt?.toISOString()).toBe(before.suspendedAt?.toISOString());
    expect(after.suspendedBy).toBe(before.suspendedBy);
    expect(after.suspensionReason).toBe(before.suspensionReason);
    expect(after.departureRecordedBy).toBe(before.departureRecordedBy);
    expect(after.departureRecordedAt?.toISOString()).toBe(
      before.departureRecordedAt?.toISOString(),
    );
    expect(after.departureSuccessors).toEqual(before.departureSuccessors);
    expect(after.deactivatedAt).toBe(before.deactivatedAt);

    const audits = await prisma.auditLog.findMany({
      where: { targetId: resigningUserId, targetType: "User" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].severity).toBe("WARNING");
    expect(audits[0].details).toContain("RESIGNED");
    expect(audits[0].details).toContain("RETIRED_OR_RESIGNED");
    expect(audits[0].userName).toBe("ATLAS");
  });

  it("is idempotent: no change and no additional audit when the stored reason already matches", async () => {
    const result = await enrichRecordedDepartureReason({
      userId: resigningUserId,
      reason: "RETIRED_OR_RESIGNED",
    });
    expect(result).toEqual({ enriched: false, previousReason: "RETIRED_OR_RESIGNED" });

    const audits = await prisma.auditLog.count({
      where: { targetId: resigningUserId, targetType: "User" },
    });
    expect(audits).toBe(1);
  });

  it("never downgrades DECEASED and writes no audit", async () => {
    const result = await enrichRecordedDepartureReason({
      userId: deceasedUserId,
      reason: "RETIRED",
    });
    expect(result).toEqual({ enriched: false, previousReason: "DECEASED" });

    const user = await prisma.user.findUniqueOrThrow({ where: { id: deceasedUserId } });
    expect(user.departureReason).toBe("DECEASED");
    expect(user.departureSource).toBe("ADMIN");
    expect(user.departureEffectiveAt?.toISOString()).toBe(EFFECTIVE.toISOString());

    const audits = await prisma.auditLog.count({
      where: { targetId: deceasedUserId, targetType: "User" },
    });
    expect(audits).toBe(0);
  });

  it("requires an existing effective date (not departed → no enrichment)", async () => {
    const user = await prisma.user.create({
      data: {
        username: `enrich-notdeparted-${SUFFIX}`,
        password: "hashed",
        role: "TEACHER",
        status: "ACTIVE",
        departureReason: "RESIGNED",
      },
    });
    createdUserIds.push(user.id);
    try {
      const result = await enrichRecordedDepartureReason({
        userId: user.id,
        reason: "RETIRED_OR_RESIGNED",
      });
      expect(result.enriched).toBe(false);
      const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      expect(after.departureReason).toBe("RESIGNED");
      expect(after.departureSource).toBeNull();
    } finally {
      await prisma.auditLog.deleteMany({ where: { targetId: user.id } }).catch(() => {});
      await prisma.user.deleteMany({ where: { id: user.id } }).catch(() => {});
    }
  });

  // Keeps the teacher fixture referenced so accidental unused-var trimming
  // cannot drop the teacher relation from the cleanup path.
  it("keeps the departing teacher fixtures cleaned up", () => {
    expect(resigningTeacherId).toBeTruthy();
    expect(deceasedTeacherId).toBeTruthy();
  });
});
