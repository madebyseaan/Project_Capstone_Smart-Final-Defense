// Shared canonical grade math for seed/repair scripts.
// Weight precedence comes from src/lib/gradingWeightsCore.ts — the same pure
// resolver used by the runtime — so seeded grades match the class record
// ledger recompute and what SF9/SF10 display.
// Always read the TransmutationEntry table and GradingConfig/Profile rows from
// the DB at runtime — never hardcode tables/weights here or grades will drift
// from the admin-configured values.

import {
  GENERIC_FALLBACK_WEIGHTS as CORE_GENERIC_FALLBACK_WEIGHTS,
  resolveWeights,
  type ClassificationMode,
} from "../src/lib/gradingWeightsCore";

export type TransmutationRow = { minGrade: number; maxGrade: number; transmutedGrade: number };
export type Weights = { ww: number; pt: number; qa: number };
export type GradingConfigRow = {
  subjectType: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
};
export type GradingProfileRow = {
  key: string;
  schoolYear: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
};
export type SubjectWeightRow = {
  type: string;
  writtenWorkWeight: number | null;
  perfTaskWeight: number | null;
  quarterlyAssessWeight: number | null;
  gradingProfileKey?: string | null;
};

export interface CanonicalWeightContext {
  classAssignment?: { schoolYear: string; gradingProfileKey?: string | null };
  profiles?: readonly GradingProfileRow[];
  mode?: ClassificationMode;
}

export const GENERIC_FALLBACK_WEIGHTS: Weights = { ...CORE_GENERIC_FALLBACK_WEIGHTS };

export function makeTransmuter(table: TransmutationRow[]): (initialGrade: number) => number {
  return (initialGrade: number): number => {
    const roundedGrade = Math.round(initialGrade * 100) / 100;
    for (const entry of table) {
      if (roundedGrade >= entry.minGrade && roundedGrade <= entry.maxGrade) {
        return entry.transmutedGrade;
      }
    }
    throw new Error(
      `Initial grade ${roundedGrade} matched no transmutation range — check the TransmutationEntry table for gaps or misconfigured ranges (${table.length} entries).`,
    );
  };
}

/**
 * Canonical weights for seed/repair scripts.
 * Without context this is LEGACY precedence (override → GradingConfig →
 * fallback). Pass `{ classAssignment, profiles, mode }` to honor the
 * classification rollout mode.
 */
export function resolveCanonicalWeights(
  subject: SubjectWeightRow,
  configs: readonly GradingConfigRow[],
  context: CanonicalWeightContext = {},
): Weights {
  const resolved = resolveWeights({
    subject,
    classAssignment: context.classAssignment ?? { schoolYear: "", gradingProfileKey: null },
    profiles: context.profiles ?? [],
    legacyConfigs: configs,
    mode: context.mode ?? "LEGACY",
  });
  return { ww: resolved.ww, pt: resolved.pt, qa: resolved.qa };
}
