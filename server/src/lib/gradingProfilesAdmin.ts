/**
 * gradingProfilesAdmin.ts — D3 grading-profile configuration.
 *
 * Versioned profiles are school-year scoped. Archived years are read-only.
 * Weight edits mark the row ADMIN/custom and recompute ONLY the active school
 * year, once, when a subject using the key is active that year.
 */

import {
  AuditAction,
  AuditSeverity,
  type GradingProfile,
} from "@prisma/client";
import { prisma } from "./prisma";
import { createAuditLog } from "./audit";
import { getActiveSchoolYearLabel } from "./schoolYearResolver";
import { recomputeStoredGrades, type RecomputeSummary } from "./gradeRecalc";
import { DEFAULT_GRADING_PROFILES } from "./gradingProfiles";

export interface GradingProfileActor {
  id: string;
  username: string;
  role: string;
  firstName?: string | null;
  lastName?: string | null;
}

export interface GradingProfileAdminRow {
  id: string;
  key: string;
  schoolYear: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  templateGroup: string;
  isDepEdDefault: boolean;
  source: string;
  notes: string | null;
  usageCount: number;
  updatedAt: Date;
}

export interface GradingProfileWeightsInput {
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  templateGroup: "CORE" | "PERFORMANCE";
}

export interface GradingProfileListResult {
  schoolYear: { label: string; status: string; archived: boolean };
  profiles: GradingProfileAdminRow[];
}

export interface GradingProfileMutationResult {
  profile: GradingProfileAdminRow;
  recompute: RecomputeSummary | null;
}

export interface GradingProfileResetResult {
  schoolYear: string;
  profiles: GradingProfileAdminRow[];
  recompute: RecomputeSummary | null;
}

export class GradingProfileAdminError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GradingProfileAdminError";
  }
}

const KEY_PATTERN = /^[A-Z][A-Z0-9_]{2,49}$/;

function assertKey(key: string): string {
  const value = key.trim();
  if (!KEY_PATTERN.test(value)) {
    throw new GradingProfileAdminError(
      400,
      "INVALID_KEY",
      "Profile key must match ^[A-Z][A-Z0-9_]{2,49}$.",
    );
  }
  return value;
}

function assertWeights(input: GradingProfileWeightsInput): void {
  const weights = [
    input.writtenWorkWeight,
    input.performanceTaskWeight,
    input.quarterlyAssessWeight,
  ];
  if (weights.some((weight) => !Number.isInteger(weight) || weight < 0 || weight > 100)) {
    throw new GradingProfileAdminError(
      400,
      "INVALID_WEIGHTS",
      "Weights must be integers between 0 and 100.",
    );
  }
  if (weights.reduce((sum, weight) => sum + weight, 0) !== 100) {
    throw new GradingProfileAdminError(400, "INVALID_WEIGHTS", "Weights must sum to exactly 100.");
  }
  if (input.templateGroup !== "CORE" && input.templateGroup !== "PERFORMANCE") {
    throw new GradingProfileAdminError(
      400,
      "INVALID_TEMPLATE_GROUP",
      "templateGroup must be CORE or PERFORMANCE.",
    );
  }
}

async function assertEditableSchoolYear(
  label: string,
): Promise<{ label: string; status: string; archived: boolean }> {
  const year = await prisma.schoolYear.findUnique({ where: { label } });
  if (!year) {
    throw new GradingProfileAdminError(404, "SCHOOL_YEAR_NOT_FOUND", `School year ${label} not found.`);
  }
  const archived = year.status === "ARCHIVED" || year.archivedAt != null;
  if (archived) {
    throw new GradingProfileAdminError(
      409,
      "READ_ONLY",
      `School year ${label} is archived. Grading profiles are read-only.`,
    );
  }
  return { label: year.label, status: year.status, archived };
}

async function usageCounts(keys: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (keys.length === 0) return counts;
  const rows = await prisma.subject.groupBy({
    by: ["gradingProfileKey"],
    where: { gradingProfileKey: { in: keys } },
    _count: { _all: true },
  });
  for (const row of rows) {
    if (row.gradingProfileKey) counts.set(row.gradingProfileKey, row._count._all);
  }
  return counts;
}

function toRow(profile: GradingProfile, usageCount: number): GradingProfileAdminRow {
  return {
    id: profile.id,
    key: profile.key,
    schoolYear: profile.schoolYear,
    writtenWorkWeight: profile.writtenWorkWeight,
    performanceTaskWeight: profile.performanceTaskWeight,
    quarterlyAssessWeight: profile.quarterlyAssessWeight,
    templateGroup: profile.templateGroup,
    isDepEdDefault: profile.isDepEdDefault,
    source: profile.source,
    notes: profile.notes,
    usageCount,
    updatedAt: profile.updatedAt,
  };
}

async function rowFor(profile: GradingProfile): Promise<GradingProfileAdminRow> {
  const counts = await usageCounts([profile.key]);
  return toRow(profile, counts.get(profile.key) ?? 0);
}

async function activeYearUsage(key: string, activeSchoolYear: string): Promise<number> {
  return prisma.subject.count({
    where: {
      gradingProfileKey: key,
      classAssignments: { some: { schoolYear: activeSchoolYear } },
    },
  });
}

async function audit(
  actor: GradingProfileActor,
  ipAddress: string | undefined,
  profile: { id: string; key: string; schoolYear: string },
  details: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  await createAuditLog(
    AuditAction.CONFIG,
    {
      id: actor.id,
      firstName: actor.firstName ?? null,
      lastName: actor.lastName ?? null,
      role: actor.role,
    },
    "GradingProfile",
    "GradingProfile",
    `Grading profile ${profile.key} (${profile.schoolYear}): ${details}`,
    ipAddress,
    AuditSeverity.CRITICAL,
    profile.id,
    { key: profile.key, schoolYear: profile.schoolYear, ...metadata },
  );
}

export async function listGradingProfiles(
  schoolYear?: string,
): Promise<GradingProfileListResult> {
  const label = schoolYear?.trim() || (await getActiveSchoolYearLabel());
  const year = await prisma.schoolYear.findUnique({ where: { label } });
  if (!year) {
    throw new GradingProfileAdminError(404, "SCHOOL_YEAR_NOT_FOUND", `School year ${label} not found.`);
  }

  const profiles = await prisma.gradingProfile.findMany({
    where: { schoolYear: label },
    orderBy: { key: "asc" },
  });
  const counts = await usageCounts(profiles.map((profile) => profile.key));

  return {
    schoolYear: {
      label: year.label,
      status: year.status,
      archived: year.status === "ARCHIVED" || year.archivedAt != null,
    },
    profiles: profiles.map((profile) => toRow(profile, counts.get(profile.key) ?? 0)),
  };
}

export async function createGradingProfile(
  input: GradingProfileWeightsInput & { key: string; schoolYear: string },
  actor: GradingProfileActor,
  ipAddress?: string,
): Promise<GradingProfileAdminRow> {
  const key = assertKey(input.key);
  const schoolYear = input.schoolYear.trim();
  if (!schoolYear) {
    throw new GradingProfileAdminError(400, "SCHOOL_YEAR_REQUIRED", "schoolYear is required.");
  }
  assertWeights(input);
  await assertEditableSchoolYear(schoolYear);

  const existing = await prisma.gradingProfile.findUnique({
    where: { key_schoolYear: { key, schoolYear } },
    select: { id: true },
  });
  if (existing) {
    throw new GradingProfileAdminError(
      409,
      "DUPLICATE_PROFILE",
      `A grading profile ${key} already exists for ${schoolYear}.`,
    );
  }

  const profile = await prisma.gradingProfile.create({
    data: {
      key,
      schoolYear,
      writtenWorkWeight: input.writtenWorkWeight,
      performanceTaskWeight: input.performanceTaskWeight,
      quarterlyAssessWeight: input.quarterlyAssessWeight,
      templateGroup: input.templateGroup,
      isDepEdDefault: false,
      source: "ADMIN",
    },
  });

  await audit(actor, ipAddress, profile, "created as an admin profile", {
    action: "CREATED",
    weights: {
      ww: input.writtenWorkWeight,
      pt: input.performanceTaskWeight,
      qa: input.quarterlyAssessWeight,
    },
  });

  return rowFor(profile);
}

export async function updateGradingProfile(
  id: string,
  input: GradingProfileWeightsInput,
  actor: GradingProfileActor,
  ipAddress?: string,
): Promise<GradingProfileMutationResult> {
  assertWeights(input);
  const existing = await prisma.gradingProfile.findUnique({ where: { id } });
  if (!existing) {
    throw new GradingProfileAdminError(404, "PROFILE_NOT_FOUND", "Grading profile not found.");
  }
  await assertEditableSchoolYear(existing.schoolYear);

  const weightsChanged =
    existing.writtenWorkWeight !== input.writtenWorkWeight ||
    existing.performanceTaskWeight !== input.performanceTaskWeight ||
    existing.quarterlyAssessWeight !== input.quarterlyAssessWeight;

  const updated = await prisma.gradingProfile.update({
    where: { id },
    data: {
      writtenWorkWeight: input.writtenWorkWeight,
      performanceTaskWeight: input.performanceTaskWeight,
      quarterlyAssessWeight: input.quarterlyAssessWeight,
      templateGroup: input.templateGroup,
      ...(weightsChanged ? { isDepEdDefault: false, source: "ADMIN" } : {}),
    },
  });

  const activeSchoolYear = await getActiveSchoolYearLabel();
  const activeUsage = weightsChanged
    ? await activeYearUsage(updated.key, activeSchoolYear)
    : 0;
  const recompute =
    activeUsage > 0 ? await recomputeStoredGrades({ schoolYear: activeSchoolYear }) : null;

  await audit(
    actor,
    ipAddress,
    updated,
    weightsChanged ? "weights updated by admin" : "template group updated",
    {
      action: "UPDATED",
      weightsChanged,
      weights: {
        ww: input.writtenWorkWeight,
        pt: input.performanceTaskWeight,
        qa: input.quarterlyAssessWeight,
      },
      activeSchoolYear,
      activeYearUsage: activeUsage,
      recompute: recompute
        ? { scanned: recompute.scanned, updated: recompute.updated }
        : null,
    },
  );

  return { profile: await rowFor(updated), recompute };
}

export async function resetGradingProfiles(
  actor: GradingProfileActor,
  ipAddress?: string,
): Promise<GradingProfileResetResult> {
  const activeSchoolYear = await getActiveSchoolYearLabel();
  await assertEditableSchoolYear(activeSchoolYear);

  const defaults = DEFAULT_GRADING_PROFILES.filter(
    (profile) => profile.schoolYear === activeSchoolYear,
  );
  if (defaults.length === 0) {
    throw new GradingProfileAdminError(
      409,
      "NO_BUILT_IN_DEFAULTS",
      `No built-in DepEd default grading profiles exist for ${activeSchoolYear}.`,
    );
  }
  await prisma.$transaction(
    defaults.map((profile) =>
      prisma.gradingProfile.upsert({
        where: {
          key_schoolYear: { key: profile.key, schoolYear: profile.schoolYear },
        },
        update: {
          writtenWorkWeight: profile.writtenWorkWeight,
          performanceTaskWeight: profile.performanceTaskWeight,
          quarterlyAssessWeight: profile.quarterlyAssessWeight,
          templateGroup: profile.templateGroup,
          isDepEdDefault: true,
          source: "SYSTEM",
        },
        create: {
          key: profile.key,
          schoolYear: profile.schoolYear,
          writtenWorkWeight: profile.writtenWorkWeight,
          performanceTaskWeight: profile.performanceTaskWeight,
          quarterlyAssessWeight: profile.quarterlyAssessWeight,
          templateGroup: profile.templateGroup,
          isDepEdDefault: true,
          source: "SYSTEM",
        },
      }),
    ),
  );

  let activeUsage = 0;
  for (const profile of defaults) {
    activeUsage += await activeYearUsage(profile.key, activeSchoolYear);
  }
  const recompute =
    activeUsage > 0 ? await recomputeStoredGrades({ schoolYear: activeSchoolYear }) : null;

  const profiles = await prisma.gradingProfile.findMany({
    where: { schoolYear: activeSchoolYear },
    orderBy: { key: "asc" },
  });
  const counts = await usageCounts(profiles.map((profile) => profile.key));

  await createAuditLog(
    AuditAction.CONFIG,
    {
      id: actor.id,
      firstName: actor.firstName ?? null,
      lastName: actor.lastName ?? null,
      role: actor.role,
    },
    "GradingProfile",
    "GradingProfile",
    `Reset ${activeSchoolYear} DepEd default grading profiles (${defaults.map((profile) => profile.key).join(", ")})`,
    ipAddress,
    AuditSeverity.CRITICAL,
    undefined,
    {
      action: "RESET",
      schoolYear: activeSchoolYear,
      keys: defaults.map((profile) => profile.key),
      activeSchoolYear,
      activeYearUsage: activeUsage,
      recompute: recompute
        ? { scanned: recompute.scanned, updated: recompute.updated }
        : null,
    },
  );

  return {
    schoolYear: activeSchoolYear,
    profiles: profiles.map((profile) => toRow(profile, counts.get(profile.key) ?? 0)),
    recompute,
  };
}
