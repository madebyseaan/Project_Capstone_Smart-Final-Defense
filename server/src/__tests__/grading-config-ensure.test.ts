/**
 * grading-config-ensure.test.ts — A3 guard.
 *
 * A fresh seed/wipe must leave CORE / MATH_SCIENCE / MAPEH / TLE rows present
 * with DepEd defaults, and ensureGradingConfigs must never overwrite an
 * admin-customized row.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { GradingConfig } from "@prisma/client";
import { prisma } from "../lib/prisma";
import {
  DEPED_DEFAULT_GRADING_CONFIGS,
  ensureGradingConfigs,
} from "../lib/gradingConfig";

let snapshot: GradingConfig[] = [];

beforeAll(async () => {
  snapshot = await prisma.gradingConfig.findMany();
});

afterAll(async () => {
  await prisma.gradingConfig.deleteMany({});
  if (snapshot.length > 0) {
    await prisma.gradingConfig.createMany({ data: snapshot });
  }
});

describe("DEPED_DEFAULT_GRADING_CONFIGS", () => {
  it("carries the DO 015 default weights", () => {
    const byType = Object.fromEntries(
      DEPED_DEFAULT_GRADING_CONFIGS.map((row) => [row.subjectType, row]),
    );

    expect(byType.CORE).toMatchObject({ writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30 });
    expect(byType.MATH_SCIENCE).toMatchObject({ writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30 });
    expect(byType.MAPEH).toMatchObject({ writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20 });
    expect(byType.TLE).toMatchObject({ writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20 });
  });
});

describe("ensureGradingConfigs", () => {
  it("creates all four rows on a wiped config table", async () => {
    await prisma.gradingConfig.deleteMany({});

    const result = await ensureGradingConfigs(prisma);
    expect(result.created.sort()).toEqual(["CORE", "MAPEH", "MATH_SCIENCE", "TLE"]);

    const rows = await prisma.gradingConfig.findMany({ orderBy: { subjectType: "asc" } });
    expect(rows).toHaveLength(4);

    const mapeh = rows.find((row) => row.subjectType === "MAPEH");
    expect(mapeh).toMatchObject({
      writtenWorkWeight: 20,
      performanceTaskWeight: 60,
      quarterlyAssessWeight: 20,
      isDepEdDefault: true,
    });
  });

  it("is idempotent on a second run", async () => {
    const result = await ensureGradingConfigs(prisma);
    expect(result.created).toEqual([]);
    expect(result.normalized).toEqual([]);
  });

  it("never overwrites an admin-customized row", async () => {
    await prisma.gradingConfig.update({
      where: { subjectType: "MAPEH" },
      data: {
        writtenWorkWeight: 25,
        performanceTaskWeight: 55,
        quarterlyAssessWeight: 20,
        isDepEdDefault: false,
      },
    });

    const result = await ensureGradingConfigs(prisma);
    expect(result.untouched).toContain("MAPEH");

    const mapeh = await prisma.gradingConfig.findUnique({ where: { subjectType: "MAPEH" } });
    expect(mapeh).toMatchObject({
      writtenWorkWeight: 25,
      performanceTaskWeight: 55,
      quarterlyAssessWeight: 20,
      isDepEdDefault: false,
    });
  });

  it("normalizes a drifted DepEd-default row", async () => {
    await prisma.gradingConfig.update({
      where: { subjectType: "TLE" },
      data: {
        writtenWorkWeight: 20,
        performanceTaskWeight: 50,
        quarterlyAssessWeight: 30,
        isDepEdDefault: true,
      },
    });

    const result = await ensureGradingConfigs(prisma);
    expect(result.normalized).toEqual(["TLE"]);

    const tle = await prisma.gradingConfig.findUnique({ where: { subjectType: "TLE" } });
    expect(tle).toMatchObject({
      writtenWorkWeight: 20,
      performanceTaskWeight: 60,
      quarterlyAssessWeight: 20,
      isDepEdDefault: true,
    });
  });
});
