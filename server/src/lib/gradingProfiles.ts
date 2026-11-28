/**
 * gradingProfiles.ts — Seed SMART's policy-era numeric grading profiles.
 *
 * ATLAS declares classification facts (which profile key applies); SMART owns
 * the numbers. Profile keys are school-year scoped and never redefined:
 * a new policy gets a new key (`CORE_2028`), not new numbers on `CORE_2026`.
 *
 * This module only creates the 2026-2027 rows when they are missing. It never
 * overwrites an existing row (admin edits and ATLAS-sourced rows win) and does
 * not touch subjects, class assignments, or grades.
 */

import { Prisma, type PrismaClient } from "@prisma/client";

type GradingProfileDb = Pick<PrismaClient, "gradingProfile">;

export interface GradingProfileDefault {
  key: string;
  schoolYear: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  templateGroup: "CORE" | "PERFORMANCE";
  notes: string;
}

/** Plan §6.3 — DO 015, s. 2026 defaults for SY 2026-2027. */
export const DEFAULT_GRADING_PROFILES: readonly GradingProfileDefault[] = [
  {
    key: "CORE_2026",
    schoolYear: "2026-2027",
    writtenWorkWeight: 20,
    performanceTaskWeight: 50,
    quarterlyAssessWeight: 30,
    templateGroup: "CORE",
    notes: "DO 015, s. 2026 — core subjects and STE specializations",
  },
  {
    key: "MAPEH_2026",
    schoolYear: "2026-2027",
    writtenWorkWeight: 20,
    performanceTaskWeight: 60,
    quarterlyAssessWeight: 20,
    templateGroup: "PERFORMANCE",
    notes: "DO 015, s. 2026 — MAPEH and SPA/SPS (school policy, provisional)",
  },
  {
    key: "TLE_2026",
    schoolYear: "2026-2027",
    writtenWorkWeight: 20,
    performanceTaskWeight: 60,
    quarterlyAssessWeight: 20,
    templateGroup: "PERFORMANCE",
    notes: "DO 015, s. 2026 — EPP/TLE",
  },
];

export interface EnsureGradingProfilesResult {
  created: string[];
  skipped: string[];
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export async function ensureGradingProfiles(
  db: GradingProfileDb,
): Promise<EnsureGradingProfilesResult> {
  const result: EnsureGradingProfilesResult = { created: [], skipped: [] };

  const existing = await db.gradingProfile.findMany({
    select: { key: true, schoolYear: true },
  });
  const existingKeys = new Set(existing.map((row) => `${row.schoolYear}::${row.key}`));

  for (const def of DEFAULT_GRADING_PROFILES) {
    if (existingKeys.has(`${def.schoolYear}::${def.key}`)) {
      result.skipped.push(def.key);
      continue;
    }

    try {
      await db.gradingProfile.create({
        data: {
          key: def.key,
          schoolYear: def.schoolYear,
          writtenWorkWeight: def.writtenWorkWeight,
          performanceTaskWeight: def.performanceTaskWeight,
          quarterlyAssessWeight: def.quarterlyAssessWeight,
          templateGroup: def.templateGroup,
          isDepEdDefault: true,
          source: "SYSTEM",
          notes: def.notes,
        },
      });
      result.created.push(def.key);
    } catch (error) {
      // Another process created it between the read and the insert — leave it.
      if (!isUniqueViolation(error)) throw error;
      result.skipped.push(def.key);
    }
  }

  return result;
}
