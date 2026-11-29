/**
 * gradingWeights.ts — mode-aware runtime loader around the pure resolver.
 *
 * Keeps the existing `resolveEffectiveWeightsForClassAssignment()` contract
 * (source strings, weights, updatedAt) and adds the classification context:
 * a class-assignment profile snapshot or the subject's effective profile key.
 *
 * - LEGACY: no profile reads; identical to the pre-resolver behavior.
 * - DUAL:   legacy stays authoritative; a mismatch with the profile is
 *           attached to the result and logged once per subject + school year.
 * - ATLAS:  the profile is authoritative with legacy fallback.
 *
 * This module never writes (no needsReview, no grade recompute).
 */

import { prisma } from "./prisma";
import { logger } from "./logger";
import { getSubjectClassificationMode } from "../config/env";
import {
  GENERIC_FALLBACK_WEIGHTS,
  resolveWeights,
  type ClassificationMode,
  type ResolverSubject,
  type WeightMismatch,
  type WeightSource,
} from "./gradingWeightsCore";

export interface EffectiveWeights {
  ww: number;
  pt: number;
  qa: number;
  source: WeightSource;
  updatedAt?: Date | null;
  profileKey?: string | null;
  mismatch?: WeightMismatch;
  /** DUAL only: what the shadow (profile) path resolved for this class. */
  shadow?: WeightShadow;
}

export interface WeightShadow {
  requestedProfileKey: string | null;
  profileKey: string | null;
  profileWeights: { ww: number; pt: number; qa: number } | null;
  missingProfile: boolean;
  mismatch: WeightMismatch | null;
}

interface LoggedSubject {
  id: string;
  code: string;
  name: string;
}

const loggedMismatches = new Set<string>();
const loggedMissingProfiles = new Set<string>();

/** Test seam: mismatch/missing-profile logging is de-duplicated process-wide. */
export function resetWeightMismatchWarningsForTests(): void {
  loggedMismatches.clear();
  loggedMissingProfiles.clear();
}

function logMismatchOnce(
  subject: LoggedSubject,
  schoolYear: string,
  profileKey: string,
  mismatch: WeightMismatch,
): void {
  const key = `${schoolYear}::${subject.id}::${profileKey}`;
  if (loggedMismatches.has(key)) return;
  loggedMismatches.add(key);

  logger.warn(
    `[GradingWeights] DUAL weight mismatch for ${subject.code} (${subject.name}, ${schoolYear}, profile ${profileKey}): ` +
      `legacy ${mismatch.legacy.ww}/${mismatch.legacy.pt}/${mismatch.legacy.qa} vs ` +
      `profile ${mismatch.profile.ww}/${mismatch.profile.pt}/${mismatch.profile.qa}`,
  );
}

function logMissingProfileOnce(
  subject: LoggedSubject,
  schoolYear: string,
  requestedProfileKey: string,
): void {
  const key = `${schoolYear}::${subject.id}::${requestedProfileKey}`;
  if (loggedMissingProfiles.has(key)) return;
  loggedMissingProfiles.add(key);

  logger.warn(
    `[GradingWeights] DUAL profile missing for ${subject.code} (${subject.name}, ${schoolYear}, requested ${requestedProfileKey}): ` +
      `no profile row for this school year. Legacy weights stay official; no cross-year borrow.`,
  );
}

function genericFallback(): EffectiveWeights {
  return {
    ...GENERIC_FALLBACK_WEIGHTS,
    source: "generic-fallback",
    updatedAt: null,
    profileKey: null,
  };
}

export async function resolveEffectiveWeightsForClassAssignment(
  classAssignmentId: string,
): Promise<EffectiveWeights> {
  const mode: ClassificationMode = getSubjectClassificationMode();

  const classAssignment = await prisma.classAssignment.findUnique({
    where: { id: classAssignmentId },
    select: {
      updatedAt: true,
      schoolYear: true,
      gradingProfileKey: true,
      subject: {
        select: {
          id: true,
          code: true,
          name: true,
          type: true,
          writtenWorkWeight: true,
          perfTaskWeight: true,
          quarterlyAssessWeight: true,
          gradingProfileKey: true,
          updatedAt: true,
        },
      },
    },
  });

  if (!classAssignment) return genericFallback();

  const legacyConfig = await prisma.gradingConfig.findUnique({
    where: { subjectType: classAssignment.subject.type },
  });

  // LEGACY must not read profiles at all (plan §4.3).
  const profiles =
    mode === "LEGACY"
      ? []
      : await prisma.gradingProfile.findMany({
          where: { schoolYear: classAssignment.schoolYear },
          select: {
            key: true,
            schoolYear: true,
            writtenWorkWeight: true,
            performanceTaskWeight: true,
            quarterlyAssessWeight: true,
            updatedAt: true,
          },
        });

  const subject: ResolverSubject = classAssignment.subject;
  const resolved = resolveWeights({
    subject,
    classAssignment: {
      schoolYear: classAssignment.schoolYear,
      gradingProfileKey: classAssignment.gradingProfileKey,
    },
    profiles,
    legacyConfigs: legacyConfig ? [legacyConfig] : [],
    mode,
  });

  if (mode === "DUAL" && resolved.mismatch) {
    logMismatchOnce(
      classAssignment.subject,
      classAssignment.schoolYear,
      resolved.profileKey ?? "unknown",
      resolved.mismatch,
    );
  }

  const profileRow = resolved.profileKey
    ? profiles.find((row) => row.key === resolved.profileKey) ?? null
    : null;

  let shadow: WeightShadow | undefined;
  if (mode === "DUAL") {
    const requestedProfileKey = resolved.requestedProfileKey ?? null;
    const missingProfile = requestedProfileKey !== null && resolved.profileKey === null;
    if (missingProfile && requestedProfileKey) {
      logMissingProfileOnce(classAssignment.subject, classAssignment.schoolYear, requestedProfileKey);
    }
    shadow = {
      requestedProfileKey,
      profileKey: resolved.profileKey ?? null,
      profileWeights: profileRow
        ? {
            ww: profileRow.writtenWorkWeight,
            pt: profileRow.performanceTaskWeight,
            qa: profileRow.quarterlyAssessWeight,
          }
        : null,
      missingProfile,
      mismatch: resolved.mismatch ?? null,
    };
  }

  const updatedAt =
    resolved.source === "subject-override"
      ? classAssignment.subject.updatedAt
      : resolved.source === "grading-profile"
        ? profileRow?.updatedAt ?? null
        : resolved.source === "subject-type"
          ? legacyConfig?.updatedAt ?? null
          : classAssignment.updatedAt;

  return {
    ww: resolved.ww,
    pt: resolved.pt,
    qa: resolved.qa,
    source: resolved.source,
    updatedAt,
    profileKey: resolved.profileKey,
    ...(resolved.mismatch ? { mismatch: resolved.mismatch } : {}),
    ...(shadow ? { shadow } : {}),
  };
}
