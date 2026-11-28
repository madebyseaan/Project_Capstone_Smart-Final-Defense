/**
 * gradeRecalc.ts — Keep stored grade derivations aligned with the live
 * GradingConfig weights and TransmutationEntry table.
 *
 * The class-record ledger (src/lib/gradeMath.ts) and POST /api/grades/grade
 * always display/recompute:
 *     initialGrade   = WW PS × ww% + PT PS × pt% + QA PS × qa%
 *     quarterlyGrade = computeTermGrade(initialGrade, schoolYearMode, table)
 * with the CURRENT weights (subject override → subject-type GradingConfig →
 * generic fallback) and the CURRENT grading mode for each grade's school year.
 *
 * Registrar surfaces (dashboard, EOSY, SF9/SF10, EnrollPro sync) read the
 * stored `initialGrade`/`quarterlyGrade` columns instead. When an admin edits
 * weights, the transmutation table, or the grading mode, those stored columns
 * go stale and the teacher and registrar sides diverge. `recomputeStoredGrades()`
 * re-derives them from the stored category PS values so every surface agrees.
 *
 * Raw scores are never touched — only the derived columns.
 */

import { GradingMode, Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { logger } from "./logger";
import { getTransmutationTable } from "./transmutationCache";
import { getGradingModeForSchoolYear } from "./gradingMode";
import { deriveGradeValues } from "./gradeDerivation";
import { resolveEffectiveWeightsForClassAssignment } from "../routes/grades-sub/helpers";

/**
 * Every recompute must name its scope. Historical grades (DEC-0: pre-2026-2027
 * is frozen) must never be rewritten by a routine weight/transmutation edit.
 *
 * - { schoolYear }   — normal admin changes (active school year).
 * - { schoolYears }  — deliberate multi-year repair, audited by the caller.
 * - { allYears: true } — dangerous; requires an explicit admin action + audit.
 */
export type RecomputeScope =
  | { schoolYear: string; schoolYears?: never; allYears?: never }
  | { schoolYears: string[]; schoolYear?: never; allYears?: never }
  | { allYears: true; schoolYear?: never; schoolYears?: never };

export type RecomputeOptions = RecomputeScope & { modeOverride?: GradingMode };

export interface RecomputeSummary {
  scanned: number;
  updated: number;
  unrecomputable: number;
  durationMs: number;
  byMode: Record<GradingMode, number>;
}

/**
 * Runtime guard for callers that bypass TypeScript (scripts, JSON input).
 * Refuses an empty scope instead of silently recomputing every year.
 */
export function assertRecomputeScope(scope: RecomputeScope): void {
  const candidate = (scope ?? {}) as {
    schoolYear?: unknown;
    schoolYears?: unknown;
    allYears?: unknown;
  };
  const hasSchoolYear =
    typeof candidate.schoolYear === "string" && candidate.schoolYear.trim().length > 0;
  const hasSchoolYears = Array.isArray(candidate.schoolYears) && candidate.schoolYears.length > 0;
  const hasAllYears = candidate.allYears === true;

  const scopeCount = [hasSchoolYear, hasSchoolYears, hasAllYears].filter(Boolean).length;
  if (scopeCount !== 1) {
    throw new Error(
      "[GradeRecalc] Recompute scope required: pass exactly one of " +
        "{ schoolYear }, { schoolYears }, or { allYears: true }. " +
        "Unscoped recomputes are refused so historical grades stay frozen.",
    );
  }
}

export function describeRecomputeScope(scope: RecomputeScope): string {
  if ("schoolYear" in scope && scope.schoolYear) return `SY ${scope.schoolYear}`;
  if ("schoolYears" in scope && scope.schoolYears) return `SYs ${scope.schoolYears.join(", ")}`;
  return "ALL school years";
}

function buildRecomputeWhere(scope: RecomputeScope): Prisma.GradeWhereInput | undefined {
  if ("schoolYear" in scope && scope.schoolYear) {
    return { classAssignment: { is: { schoolYear: scope.schoolYear } } };
  }
  if ("schoolYears" in scope && scope.schoolYears) {
    return { classAssignment: { is: { schoolYear: { in: scope.schoolYears } } } };
  }
  return undefined;
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * Recompute `initialGrade` / `quarterlyGrade` for stored grades using the
 * current weights, the current table, and each grade's school-year mode.
 * Idempotent: rows already matching the canonical formula are not written.
 * Concurrent calls are serialized so a run always picks up the latest config.
 */
export function recomputeStoredGrades(options: RecomputeOptions): Promise<RecomputeSummary> {
  assertRecomputeScope(options);
  const next = queue.then(() => run(options));
  queue = next.catch(() => {});
  return next;
}

async function run(options: RecomputeOptions): Promise<RecomputeSummary> {
  const startedAt = Date.now();

  const grades = await prisma.grade.findMany({
    where: buildRecomputeWhere(options),
    select: {
      id: true,
      classAssignmentId: true,
      writtenWorkScores: true,
      perfTaskScores: true,
      examScores: true,
      quarterlyAssessScore: true,
      quarterlyAssessMax: true,
      writtenWorkPS: true,
      perfTaskPS: true,
      quarterlyAssessPS: true,
      initialGrade: true,
      quarterlyGrade: true,
      classAssignment: { select: { schoolYear: true } },
    },
  });

  const weightsCache = new Map<string, { ww: number; pt: number; qa: number }>();
  const modeCache = new Map<string, GradingMode>();
  const updates: Array<{
    id: string;
    writtenWorkPS: number;
    perfTaskPS: number;
    quarterlyAssessPS: number;
    quarterlyAssessScore: number | null;
    quarterlyAssessMax: number | null;
    initialGrade: number;
    quarterlyGrade: number;
  }> = [];
  const byMode: Record<GradingMode, number> = {
    [GradingMode.TRANSMUTED]: 0,
    [GradingMode.ZERO_BASED]: 0,
  };
  let unrecomputable = 0;
  let table: Awaited<ReturnType<typeof getTransmutationTable>> | null = null;

  for (const g of grades) {
    const schoolYear = g.classAssignment.schoolYear;
    let mode = options.modeOverride ?? modeCache.get(schoolYear);
    if (!mode) {
      mode = await getGradingModeForSchoolYear(schoolYear);
      modeCache.set(schoolYear, mode);
    }
    byMode[mode] += 1;

    let weights = weightsCache.get(g.classAssignmentId);
    if (!weights) {
      const resolved = await resolveEffectiveWeightsForClassAssignment(g.classAssignmentId);
      weights = { ww: resolved.ww, pt: resolved.pt, qa: resolved.qa };
      weightsCache.set(g.classAssignmentId, weights);
    }

    if (!table) {
      table = await getTransmutationTable();
    }

    const derived = deriveGradeValues(
      {
        writtenWorkScores: g.writtenWorkScores,
        perfTaskScores: g.perfTaskScores,
        examScores: g.examScores,
        quarterlyAssessScore: g.quarterlyAssessScore,
        quarterlyAssessMax: g.quarterlyAssessMax,
        storedWrittenWorkPS: g.writtenWorkPS,
        storedPerfTaskPS: g.perfTaskPS,
        storedQuarterlyAssessPS: g.quarterlyAssessPS,
      },
      weights,
      mode,
      table,
    );

    if (
      derived.writtenWorkPS === null ||
      derived.perfTaskPS === null ||
      derived.quarterlyAssessPS === null ||
      derived.initialGrade === null ||
      derived.quarterlyGrade === null
    ) {
      if (g.initialGrade !== null || g.quarterlyGrade !== null) unrecomputable++;
      continue;
    }

    const approx = (a: number | null, b: number | null) =>
      a !== null && b !== null && Math.abs(a - b) <= 1e-9;
    const nextQAScore = derived.hasExamBreakdown ? derived.nextQuarterlyAssessScore : g.quarterlyAssessScore;
    const nextQAMax = derived.hasExamBreakdown ? derived.nextQuarterlyAssessMax : g.quarterlyAssessMax;
    const changed =
      !approx(g.writtenWorkPS, derived.writtenWorkPS) ||
      !approx(g.perfTaskPS, derived.perfTaskPS) ||
      !approx(g.quarterlyAssessPS, derived.quarterlyAssessPS) ||
      !approx(g.initialGrade, derived.initialGrade) ||
      g.quarterlyGrade !== derived.quarterlyGrade ||
      (derived.hasExamBreakdown &&
        (!approx(g.quarterlyAssessScore ?? null, nextQAScore ?? null) ||
          !approx(g.quarterlyAssessMax ?? null, nextQAMax ?? null)));

    if (changed) {
      updates.push({
        id: g.id,
        writtenWorkPS: derived.writtenWorkPS,
        perfTaskPS: derived.perfTaskPS,
        quarterlyAssessPS: derived.quarterlyAssessPS,
        quarterlyAssessScore: nextQAScore,
        quarterlyAssessMax: nextQAMax,
        initialGrade: derived.initialGrade,
        quarterlyGrade: derived.quarterlyGrade,
      });
    }
  }

  const BATCH = 200;
  for (let i = 0; i < updates.length; i += BATCH) {
    const batch = updates.slice(i, i + BATCH);
    await prisma.$transaction(
      batch.map((u) =>
        prisma.grade.update({
          where: { id: u.id },
          data: {
            writtenWorkPS: u.writtenWorkPS,
            perfTaskPS: u.perfTaskPS,
            quarterlyAssessPS: u.quarterlyAssessPS,
            quarterlyAssessScore: u.quarterlyAssessScore,
            quarterlyAssessMax: u.quarterlyAssessMax,
            initialGrade: u.initialGrade,
            quarterlyGrade: u.quarterlyGrade,
          },
        }),
      ),
    );
  }

  const summary: RecomputeSummary = {
    scanned: grades.length,
    updated: updates.length,
    unrecomputable,
    durationMs: Date.now() - startedAt,
    byMode,
  };

  if (summary.updated > 0 || summary.unrecomputable > 0) {
    logger.info(
      `[GradeRecalc] Recomputed stored grades (${describeRecomputeScope(options)}): ` +
        `${summary.updated}/${summary.scanned} updated` +
        (summary.unrecomputable > 0 ? `, ${summary.unrecomputable} missing PS values (skipped)` : "") +
        ` (TRANSMUTED=${byMode[GradingMode.TRANSMUTED]}, ZERO_BASED=${byMode[GradingMode.ZERO_BASED]})` +
        ` in ${summary.durationMs}ms`,
    );
  }

  return summary;
}
