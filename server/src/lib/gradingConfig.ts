/**
 * gradingConfig.ts — Guarantee the DepEd default GradingConfig rows exist.
 *
 * The admin Grading Config UI used to be the only thing that created these
 * rows. A fresh seed (which deletes GradingConfig) or a repaired database
 * therefore left MAPEH/TLE silently resolving through the generic fallback
 * (20/50/30) until an admin opened the page. This module restores the DepEd
 * defaults idempotently at startup and after seed/wipe.
 *
 * Rules:
 * - Create only the four known subject types.
 * - Normalize a row ONLY while it still carries DepEd defaults.
 * - Never overwrite an admin-customized row (`isDepEdDefault === false`).
 */

import { SubjectType, type PrismaClient } from "@prisma/client";

type GradingConfigDb = Pick<PrismaClient, "gradingConfig">;

export interface GradingConfigDefault {
  subjectType: SubjectType;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
}

/** DO 015, s. 2026 default weights. MATH_SCIENCE is kept until Track F. */
export const DEPED_DEFAULT_GRADING_CONFIGS: readonly GradingConfigDefault[] = [
  { subjectType: SubjectType.CORE, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30 },
  { subjectType: SubjectType.MATH_SCIENCE, writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30 },
  { subjectType: SubjectType.MAPEH, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20 },
  { subjectType: SubjectType.TLE, writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20 },
];

export interface EnsureGradingConfigsResult {
  created: SubjectType[];
  normalized: SubjectType[];
  untouched: SubjectType[];
}

function isDrifted(
  row: { writtenWorkWeight: number; performanceTaskWeight: number; quarterlyAssessWeight: number },
  def: GradingConfigDefault,
): boolean {
  return (
    row.writtenWorkWeight !== def.writtenWorkWeight ||
    row.performanceTaskWeight !== def.performanceTaskWeight ||
    row.quarterlyAssessWeight !== def.quarterlyAssessWeight
  );
}

export async function ensureGradingConfigs(
  db: GradingConfigDb,
): Promise<EnsureGradingConfigsResult> {
  const result: EnsureGradingConfigsResult = {
    created: [],
    normalized: [],
    untouched: [],
  };

  const existing = await db.gradingConfig.findMany();
  const byType = new Map(existing.map((row) => [row.subjectType, row]));

  for (const def of DEPED_DEFAULT_GRADING_CONFIGS) {
    const row = byType.get(def.subjectType);

    if (!row) {
      await db.gradingConfig.upsert({
        where: { subjectType: def.subjectType },
        update: {},
        create: { ...def, isDepEdDefault: true },
      });
      result.created.push(def.subjectType);
      continue;
    }

    if (!row.isDepEdDefault) {
      result.untouched.push(def.subjectType);
      continue;
    }

    if (isDrifted(row, def)) {
      await db.gradingConfig.update({
        where: { subjectType: def.subjectType },
        data: {
          writtenWorkWeight: def.writtenWorkWeight,
          performanceTaskWeight: def.performanceTaskWeight,
          quarterlyAssessWeight: def.quarterlyAssessWeight,
        },
      });
      result.normalized.push(def.subjectType);
    }
  }

  return result;
}
