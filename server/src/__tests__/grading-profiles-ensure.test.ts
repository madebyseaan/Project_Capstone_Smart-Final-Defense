/**
 * grading-profiles-ensure.test.ts — B2 guard.
 *
 * ensureGradingProfiles() creates the SY 2026-2027 policy profiles exactly
 * once and never overwrites an existing row.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { GradingProfile } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  DEFAULT_GRADING_PROFILES,
  ensureGradingProfiles,
} from "../lib/gradingProfiles";

let snapshot: GradingProfile[] = [];

beforeAll(async () => {
  snapshot = await prisma.gradingProfile.findMany();
});

afterAll(async () => {
  await prisma.gradingProfile.deleteMany({});
  if (snapshot.length > 0) {
    await prisma.gradingProfile.createMany({ data: snapshot });
  }
});

describe("DEFAULT_GRADING_PROFILES", () => {
  it("carries the plan §6.3 values", () => {
    const byKey = Object.fromEntries(
      DEFAULT_GRADING_PROFILES.map((row) => [row.key, row]),
    );

    expect(byKey.CORE_2026).toMatchObject({
      schoolYear: "2026-2027",
      writtenWorkWeight: 20,
      performanceTaskWeight: 50,
      quarterlyAssessWeight: 30,
      templateGroup: "CORE",
    });
    expect(byKey.MAPEH_2026).toMatchObject({
      schoolYear: "2026-2027",
      writtenWorkWeight: 20,
      performanceTaskWeight: 60,
      quarterlyAssessWeight: 20,
      templateGroup: "PERFORMANCE",
    });
    expect(byKey.TLE_2026).toMatchObject({
      schoolYear: "2026-2027",
      writtenWorkWeight: 20,
      performanceTaskWeight: 60,
      quarterlyAssessWeight: 20,
      templateGroup: "PERFORMANCE",
    });
  });
});

describe("ensureGradingProfiles", () => {
  it("creates the three profiles on an empty table", async () => {
    await prisma.gradingProfile.deleteMany({});

    const result = await ensureGradingProfiles(prisma);
    expect(result.created.sort()).toEqual(["CORE_2026", "MAPEH_2026", "TLE_2026"]);

    const rows = await prisma.gradingProfile.findMany({ orderBy: { key: "asc" } });
    expect(rows).toHaveLength(3);

    const mapeh = rows.find((row) => row.key === "MAPEH_2026");
    expect(mapeh).toMatchObject({
      schoolYear: "2026-2027",
      writtenWorkWeight: 20,
      performanceTaskWeight: 60,
      quarterlyAssessWeight: 20,
      templateGroup: "PERFORMANCE",
      isDepEdDefault: true,
      source: "SYSTEM",
    });
  });

  it("is idempotent on a second run", async () => {
    const result = await ensureGradingProfiles(prisma);
    expect(result.created).toEqual([]);
    expect(result.skipped.sort()).toEqual(["CORE_2026", "MAPEH_2026", "TLE_2026"]);
  });

  it("never overwrites an existing profile", async () => {
    await prisma.gradingProfile.update({
      where: { key_schoolYear: { key: "CORE_2026", schoolYear: "2026-2027" } },
      data: {
        writtenWorkWeight: 25,
        performanceTaskWeight: 45,
        quarterlyAssessWeight: 30,
        isDepEdDefault: false,
        source: "ADMIN",
      },
    });

    const result = await ensureGradingProfiles(prisma);
    expect(result.created).toEqual([]);
    expect(result.skipped).toContain("CORE_2026");

    const core = await prisma.gradingProfile.findUnique({
      where: { key_schoolYear: { key: "CORE_2026", schoolYear: "2026-2027" } },
    });
    expect(core).toMatchObject({
      writtenWorkWeight: 25,
      performanceTaskWeight: 45,
      quarterlyAssessWeight: 30,
      isDepEdDefault: false,
      source: "ADMIN",
    });
  });
});
