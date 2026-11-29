/**
 * gradingWeightsCore.ts — the single pure weight resolver.
 *
 * No Prisma, no environment access, no logging. Runtime
 * (lib/gradingWeights.ts) and seed/repair scripts (prisma/canonicalGrade.ts)
 * both call `resolveWeights()` so precedence can never drift between them.
 *
 * Precedence by mode:
 * - LEGACY: subject override → GradingConfig(subject.type) → generic fallback
 * - DUAL:   same result as LEGACY, but profiles are also resolved so the
 *           caller can log a mismatch (legacy stays authoritative)
 * - ATLAS:  subject override → GradingProfile(assignment key ?? subject key,
 *           school year) → GradingConfig(subject.type) → generic fallback
 */

export type WeightSource =
  | "subject-override"
  | "grading-profile"
  | "subject-type"
  | "generic-fallback";

export type ClassificationMode = "LEGACY" | "DUAL" | "ATLAS";

export interface WeightTriple {
  ww: number;
  pt: number;
  qa: number;
}

export interface ResolverSubject {
  id?: string;
  code?: string;
  name?: string;
  type: string;
  writtenWorkWeight: number | null;
  perfTaskWeight: number | null;
  quarterlyAssessWeight: number | null;
  gradingProfileKey?: string | null;
}

export interface ResolverClassAssignment {
  schoolYear: string;
  gradingProfileKey?: string | null;
}

export interface ResolverProfile {
  key: string;
  schoolYear: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
}

export interface ResolverLegacyConfig {
  subjectType: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
}

export interface ResolveWeightsInput {
  subject: ResolverSubject;
  classAssignment: ResolverClassAssignment;
  profiles: readonly ResolverProfile[];
  legacyConfigs: readonly ResolverLegacyConfig[];
  mode: ClassificationMode;
}

export interface WeightMismatch {
  legacy: WeightTriple;
  profile: WeightTriple;
}

export interface ResolvedWeights extends WeightTriple {
  source: WeightSource;
  profileKey: string | null;
  /** Key the resolver looked up (present for DUAL/ATLAS). */
  requestedProfileKey?: string | null;
  mismatch?: WeightMismatch;
}

export const GENERIC_FALLBACK_WEIGHTS: WeightTriple = { ww: 20, pt: 50, qa: 30 };

function hasCompleteSubjectOverride(
  subject: ResolverSubject,
): subject is ResolverSubject & {
  writtenWorkWeight: number;
  perfTaskWeight: number;
  quarterlyAssessWeight: number;
} {
  return (
    subject.writtenWorkWeight !== null &&
    subject.perfTaskWeight !== null &&
    subject.quarterlyAssessWeight !== null
  );
}

function resolveLegacy(
  subject: ResolverSubject,
  legacyConfigs: readonly ResolverLegacyConfig[],
): { weights: WeightTriple; source: "subject-type" | "generic-fallback" } {
  const config = legacyConfigs.find((row) => row.subjectType === subject.type);
  if (config) {
    return {
      weights: {
        ww: config.writtenWorkWeight,
        pt: config.performanceTaskWeight,
        qa: config.quarterlyAssessWeight,
      },
      source: "subject-type",
    };
  }
  return { weights: { ...GENERIC_FALLBACK_WEIGHTS }, source: "generic-fallback" };
}

function effectiveProfileKey(
  subject: ResolverSubject,
  classAssignment: ResolverClassAssignment,
): string | null {
  const raw = classAssignment.gradingProfileKey ?? subject.gradingProfileKey ?? null;
  if (!raw) return null;
  const key = raw.trim();
  return key.length > 0 ? key : null;
}

function findProfile(
  subject: ResolverSubject,
  classAssignment: ResolverClassAssignment,
  profiles: readonly ResolverProfile[],
): ResolverProfile | null {
  const key = effectiveProfileKey(subject, classAssignment);
  if (!key) return null;
  return (
    profiles.find(
      (profile) => profile.key === key && profile.schoolYear === classAssignment.schoolYear,
    ) ?? null
  );
}

function sameWeights(a: WeightTriple, b: WeightTriple): boolean {
  return a.ww === b.ww && a.pt === b.pt && a.qa === b.qa;
}

export function resolveWeights(input: ResolveWeightsInput): ResolvedWeights {
  const { subject, classAssignment, profiles, legacyConfigs, mode } = input;

  // Rule 1: a subject override wins in every mode.
  if (hasCompleteSubjectOverride(subject)) {
    return {
      ww: subject.writtenWorkWeight,
      pt: subject.perfTaskWeight,
      qa: subject.quarterlyAssessWeight,
      source: "subject-override",
      profileKey: null,
    };
  }

  const legacy = resolveLegacy(subject, legacyConfigs);

  if (mode === "LEGACY") {
    return { ...legacy.weights, source: legacy.source, profileKey: null };
  }

  const profile = findProfile(subject, classAssignment, profiles);
  const requestedProfileKey = effectiveProfileKey(subject, classAssignment);

  if (mode === "DUAL") {
    // Legacy remains authoritative; the profile is read only for comparison.
    const resolved: ResolvedWeights = {
      ...legacy.weights,
      source: legacy.source,
      profileKey: profile?.key ?? null,
      requestedProfileKey,
    };
    if (profile) {
      const profileWeights: WeightTriple = {
        ww: profile.writtenWorkWeight,
        pt: profile.performanceTaskWeight,
        qa: profile.quarterlyAssessWeight,
      };
      if (!sameWeights(legacy.weights, profileWeights)) {
        resolved.mismatch = { legacy: { ...legacy.weights }, profile: profileWeights };
      }
    }
    return resolved;
  }

  // ATLAS: an explicit profile is authoritative; otherwise legacy fallback.
  if (profile) {
    return {
      ww: profile.writtenWorkWeight,
      pt: profile.performanceTaskWeight,
      qa: profile.quarterlyAssessWeight,
      source: "grading-profile",
      profileKey: profile.key,
    };
  }

  return { ...legacy.weights, source: legacy.source, profileKey: null };
}
