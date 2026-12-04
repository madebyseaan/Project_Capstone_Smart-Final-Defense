/**
 * subjectClassificationReview.ts — D1 admin review business logic.
 *
 * List/detail read the classification facts written by C2a/C2b. Approve,
 * reject, and override move the declared/effective keys and recompute ONLY the
 * active school year (never historical years). Routes stay thin.
 */

import {
  AuditAction,
  AuditSeverity,
  ClassificationSource,
  Prisma,
  SubjectType,
} from "@prisma/client";
import { prisma } from "./prisma";
import { createAuditLog } from "./audit";
import { getActiveSchoolYearLabel } from "./schoolYearResolver";
import { recomputeStoredGrades, type RecomputeSummary } from "./gradeRecalc";
import { logger } from "./logger";

export interface ReviewActor {
  id: string;
  username: string;
  role: string;
  firstName?: string | null;
  lastName?: string | null;
}

export interface SubjectClassificationItem {
  id: string;
  code: string;
  name: string;
  type: SubjectType;
  gradingProfileKey: string | null;
  declaredGradingProfileKey: string | null;
  classificationSource: ClassificationSource;
  needsReview: boolean;
  needsReviewReason: string | null;
  programCodes: string[];
  isCoreCurriculum: boolean | null;
  learningArea: { code: string | null; label: string | null };
  componentOf: string | null;
  effectiveFrom: string | null;
  retiredAt: Date | null;
  retiredReason: string | null;
  classificationUpdatedAt: Date | null;
  classificationSyncedAt: Date | null;
  activeSchoolYearGradeCount: number;
  classAssignmentCount: number;
}

export interface SubjectClassificationListFilters {
  search?: string;
  program?: string;
  profile?: string;
  needsReview?: boolean;
  reason?: string;
  retired?: boolean;
  page: number;
  pageSize: number;
}

export interface SubjectClassificationListResult {
  subjects: SubjectClassificationItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface SubjectClassificationHealth {
  total: number;
  byReason: Record<string, number>;
  bySource: Record<string, number>;
  retired: number;
  missingProfile: number;
  lastSubjectCatalogVersion: string | null;
}

export interface ApproveResult {
  subject: SubjectClassificationItem;
  recompute: RecomputeSummary | null;
}

export interface BulkApproveResult {
  results: Array<{
    id: string;
    status: "APPROVED" | "SKIPPED" | "FAILED";
    reason?: string;
    message?: string;
    gradingProfileKey?: string | null;
    recompute?: RecomputeSummary | null;
  }>;
  counts: { approved: number; skipped: number; failed: number };
  recompute: RecomputeSummary | null;
}

export class SubjectClassificationReviewError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SubjectClassificationReviewError";
  }
}

const SUBJECT_SELECT = {
  id: true,
  code: true,
  name: true,
  type: true,
  gradingProfileKey: true,
  declaredGradingProfileKey: true,
  classificationSource: true,
  needsReview: true,
  needsReviewReason: true,
  programCodes: true,
  isCoreCurriculum: true,
  learningAreaCode: true,
  learningAreaLabel: true,
  componentOf: true,
  effectiveFrom: true,
  retiredAt: true,
  retiredReason: true,
  classificationUpdatedAt: true,
  classificationSyncedAt: true,
  _count: { select: { classAssignments: true } },
} satisfies Prisma.SubjectSelect;

type SubjectRow = Prisma.SubjectGetPayload<{ select: typeof SUBJECT_SELECT }>;

function toItem(row: SubjectRow, activeSchoolYearGradeCount: number): SubjectClassificationItem {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    gradingProfileKey: row.gradingProfileKey,
    declaredGradingProfileKey: row.declaredGradingProfileKey,
    classificationSource: row.classificationSource,
    needsReview: row.needsReview,
    needsReviewReason: row.needsReviewReason,
    programCodes: row.programCodes,
    isCoreCurriculum: row.isCoreCurriculum,
    learningArea: { code: row.learningAreaCode, label: row.learningAreaLabel },
    componentOf: row.componentOf,
    effectiveFrom: row.effectiveFrom,
    retiredAt: row.retiredAt,
    retiredReason: row.retiredReason,
    classificationUpdatedAt: row.classificationUpdatedAt,
    classificationSyncedAt: row.classificationSyncedAt,
    activeSchoolYearGradeCount,
    classAssignmentCount: row._count.classAssignments,
  };
}

/** Active-year grade counts for many subjects in ONE query (no N+1). */
async function activeGradeCounts(
  subjectIds: string[],
  schoolYear: string,
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (subjectIds.length === 0) return counts;

  const rows = await prisma.classAssignment.findMany({
    where: { subjectId: { in: subjectIds }, schoolYear },
    select: { subjectId: true, _count: { select: { grades: true } } },
  });
  for (const row of rows) {
    counts.set(row.subjectId, (counts.get(row.subjectId) ?? 0) + row._count.grades);
  }
  return counts;
}

/**
 * Distinct program codes the database actually knows about: subject
 * `programCodes` (ATLAS/classification data) plus section `program` values.
 * Raw values are returned; the UI normalizes aliases and dedupes so this list
 * never becomes a second hardcoded program registry.
 */
export async function listKnownPrograms(): Promise<string[]> {
  const [subjects, sections] = await Promise.all([
    prisma.subject.findMany({ select: { programCodes: true } }),
    prisma.section.findMany({ select: { program: true } }),
  ]);

  const codes = new Set<string>();
  for (const subject of subjects) {
    for (const code of subject.programCodes) {
      const value = code?.trim();
      if (value) codes.add(value);
    }
  }
  for (const section of sections) {
    const value = section.program?.trim();
    if (value) codes.add(value);
  }

  return Array.from(codes).sort((a, b) => a.localeCompare(b));
}

export async function listSubjectClassifications(
  filters: SubjectClassificationListFilters,
): Promise<SubjectClassificationListResult> {
  const page = Math.max(1, Math.trunc(filters.page));
  const pageSize = Math.min(100, Math.max(1, Math.trunc(filters.pageSize)));

  const where: Prisma.SubjectWhereInput = {};
  if (filters.search) {
    where.OR = [
      { code: { contains: filters.search, mode: "insensitive" } },
      { name: { contains: filters.search, mode: "insensitive" } },
    ];
  }
  if (filters.program) where.programCodes = { has: filters.program };
  if (filters.profile) where.gradingProfileKey = filters.profile;
  if (filters.needsReview !== undefined) where.needsReview = filters.needsReview;
  if (filters.reason) where.needsReviewReason = filters.reason;
  if (filters.retired !== undefined) {
    where.retiredAt = filters.retired ? { not: null } : null;
  }

  const activeSchoolYear = await getActiveSchoolYearLabel();
  const [rows, total] = await Promise.all([
    prisma.subject.findMany({
      where,
      select: SUBJECT_SELECT,
      orderBy: { code: "asc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.subject.count({ where }),
  ]);

  const gradeCounts = await activeGradeCounts(
    rows.map((row) => row.id),
    activeSchoolYear,
  );

  return {
    subjects: rows.map((row) => toItem(row, gradeCounts.get(row.id) ?? 0)),
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

export async function getSubjectClassification(
  id: string,
): Promise<SubjectClassificationItem | null> {
  const activeSchoolYear = await getActiveSchoolYearLabel();
  const row = await prisma.subject.findUnique({ where: { id }, select: SUBJECT_SELECT });
  if (!row) return null;
  const counts = await activeGradeCounts([row.id], activeSchoolYear);
  return toItem(row, counts.get(row.id) ?? 0);
}

async function activeGradeCount(subjectId: string, schoolYear: string): Promise<number> {
  return prisma.grade.count({
    where: { classAssignment: { is: { subjectId, schoolYear } } },
  });
}

async function assertProfileExists(key: string, schoolYear: string): Promise<void> {
  const profile = await prisma.gradingProfile.findUnique({
    where: { key_schoolYear: { key, schoolYear } },
    select: { key: true },
  });
  if (!profile) {
    throw new SubjectClassificationReviewError(
      409,
      "UNKNOWN_PROFILE",
      `Grading profile "${key}" does not exist for school year ${schoolYear}.`,
    );
  }
}

async function loadSubjectRow(id: string): Promise<SubjectRow> {
  const row = await prisma.subject.findUnique({ where: { id }, select: SUBJECT_SELECT });
  if (!row) {
    throw new SubjectClassificationReviewError(404, "NOT_FOUND", "Subject not found.");
  }
  return row;
}

async function audit(
  action: "APPROVED" | "REJECTED" | "OVERRIDDEN" | "RELEASED",
  subject: { id: string; code: string },
  actor: ReviewActor,
  ipAddress: string | undefined,
  severity: AuditSeverity,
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
    "SubjectClassification",
    "SubjectClassification",
    `Subject classification ${action.toLowerCase()} for ${subject.code}: ${details}`,
    ipAddress,
    severity,
    subject.id,
    { subjectCode: subject.code, action, ...metadata },
  );
}

async function requireProfile(
  key: string,
  schoolYear: string,
): Promise<string> {
  const trimmed = key.trim();
  if (!trimmed) {
    throw new SubjectClassificationReviewError(
      400,
      "PROFILE_REQUIRED",
      "gradingProfileKey is required.",
    );
  }
  await assertProfileExists(trimmed, schoolYear);
  return trimmed;
}

interface AppliedApproval {
  subject: SubjectRow;
  updated: SubjectRow;
  declaredKey: string;
  activeSchoolYear: string;
  activeGradeCount: number;
  activeAssignmentCount: number;
}

/** Validate + write an approval. No recompute and no audit (see finalizeApproval). */
async function applyApproval(id: string): Promise<AppliedApproval> {
  const activeSchoolYear = await getActiveSchoolYearLabel();
  const subject = await loadSubjectRow(id);

  if (!subject.declaredGradingProfileKey) {
    throw new SubjectClassificationReviewError(
      409,
      "MISSING_DECLARED_PROFILE",
      "This subject has no declared grading profile to approve.",
    );
  }
  if (subject.classificationSource === ClassificationSource.ADMIN) {
    throw new SubjectClassificationReviewError(
      409,
      "ADMIN_OVERRIDE",
      "This subject has an admin override. Clear it before approving an ATLAS declaration.",
    );
  }

  const declaredKey = await requireProfile(subject.declaredGradingProfileKey, activeSchoolYear);
  const activeGrades = await activeGradeCount(subject.id, activeSchoolYear);

  // The admin approval is the explicit confirmation that changes the active
  // year's effective profile. Move active-year snapshots with it; historical
  // years are never touched.
  const [updated, assignmentUpdate] = await prisma.$transaction([
    prisma.subject.update({
      where: { id: subject.id },
      data: {
        gradingProfileKey: declaredKey,
        declaredGradingProfileKey: null,
        needsReview: false,
        needsReviewReason: null,
        classificationSource: ClassificationSource.ATLAS,
        classificationSyncedAt: new Date(),
      },
      select: SUBJECT_SELECT,
    }),
    prisma.classAssignment.updateMany({
      where: { subjectId: subject.id, schoolYear: activeSchoolYear },
      data: { gradingProfileKey: declaredKey },
    }),
  ]);

  return {
    subject,
    updated,
    declaredKey,
    activeSchoolYear,
    activeGradeCount: activeGrades,
    activeAssignmentCount: assignmentUpdate.count,
  };
}

async function finalizeApproval(
  applied: AppliedApproval,
  actor: ReviewActor,
  ipAddress: string | undefined,
  recompute: RecomputeSummary | null,
): Promise<ApproveResult> {
  const { subject, declaredKey, activeSchoolYear, activeGradeCount, activeAssignmentCount } = applied;

  await audit(
    "APPROVED",
    subject,
    actor,
    ipAddress,
    AuditSeverity.WARNING,
    `declared ${declaredKey} -> effective; active SY grades=${activeGradeCount}; ` +
      `active SY assignment snapshots=${activeAssignmentCount}` +
      (recompute ? `; recomputed ${recompute.updated}/${recompute.scanned}` : ""),
    {
      gradingProfileKey: declaredKey,
      activeSchoolYear,
      activeSchoolYearGradeCount: activeGradeCount,
      activeSchoolYearAssignmentCount: activeAssignmentCount,
      recompute: recompute
        ? { scanned: recompute.scanned, updated: recompute.updated }
        : null,
    },
  );

  return {
    subject: toItem(applied.updated, activeGradeCount),
    recompute,
  };
}

export async function approveSubjectClassification(
  id: string,
  actor: ReviewActor,
  ipAddress?: string,
): Promise<ApproveResult> {
  const applied = await applyApproval(id);
  const recompute =
    applied.activeGradeCount > 0
      ? await recomputeStoredGrades({ schoolYear: applied.activeSchoolYear })
      : null;
  return finalizeApproval(applied, actor, ipAddress, recompute);
}

export async function rejectSubjectClassification(
  id: string,
  actor: ReviewActor,
  ipAddress?: string,
): Promise<{ subject: SubjectClassificationItem }> {
  const activeSchoolYear = await getActiveSchoolYearLabel();
  const subject = await loadSubjectRow(id);
  const activeGrades = await activeGradeCount(subject.id, activeSchoolYear);

  const updated = await prisma.subject.update({
    where: { id: subject.id },
    data: {
      declaredGradingProfileKey: null,
      needsReview: false,
      needsReviewReason: null,
    },
  });

  await audit(
    "REJECTED",
    subject,
    actor,
    ipAddress,
    AuditSeverity.INFO,
    `declared ${subject.declaredGradingProfileKey ?? "null"} cleared; effective ${subject.gradingProfileKey ?? "null"} kept`,
    { activeSchoolYear, activeSchoolYearGradeCount: activeGrades },
  );

  return {
    subject: toItem({ ...subject, ...updated, _count: subject._count }, activeGrades),
  };
}

export async function clearSubjectClassificationOverride(
  id: string,
  actor: ReviewActor,
  ipAddress?: string,
): Promise<{ subject: SubjectClassificationItem }> {
  const activeSchoolYear = await getActiveSchoolYearLabel();
  const subject = await loadSubjectRow(id);

  if (subject.classificationSource !== ClassificationSource.ADMIN) {
    throw new SubjectClassificationReviewError(
      409,
      "NOT_ADMIN_OVERRIDE",
      "This subject does not have an admin override to release.",
    );
  }
  const activeGrades = await activeGradeCount(subject.id, activeSchoolYear);

  const updated = await prisma.subject.update({
    where: { id: subject.id },
    data: {
      classificationSource: ClassificationSource.INFERRED,
      declaredGradingProfileKey: null,
      needsReview: true,
      needsReviewReason: "MISSING_CLASSIFICATION",
    },
  });

  await audit(
    "RELEASED",
    subject,
    actor,
    ipAddress,
    AuditSeverity.CRITICAL,
    `admin override released; effective ${subject.gradingProfileKey ?? "null"} kept until ATLAS re-declares`,
    {
      activeSchoolYear,
      activeSchoolYearGradeCount: activeGrades,
      gradingProfileKey: subject.gradingProfileKey,
    },
  );

  return {
    subject: toItem({ ...subject, ...updated, _count: subject._count }, activeGrades),
  };
}

export async function overrideSubjectClassification(
  id: string,
  gradingProfileKey: string,
  actor: ReviewActor,
  ipAddress?: string,
): Promise<ApproveResult> {
  const activeSchoolYear = await getActiveSchoolYearLabel();
  const key = await requireProfile(gradingProfileKey, activeSchoolYear);
  const subject = await loadSubjectRow(id);
  const activeGrades = await activeGradeCount(subject.id, activeSchoolYear);

  // Admin override applies to the active year only; historical snapshots stay.
  const [updated, assignmentUpdate] = await prisma.$transaction([
    prisma.subject.update({
      where: { id: subject.id },
      data: {
        gradingProfileKey: key,
        declaredGradingProfileKey: null,
        needsReview: false,
        needsReviewReason: null,
        classificationSource: ClassificationSource.ADMIN,
        classificationSyncedAt: new Date(),
      },
    }),
    prisma.classAssignment.updateMany({
      where: { subjectId: subject.id, schoolYear: activeSchoolYear },
      data: { gradingProfileKey: key },
    }),
  ]);

  let recompute: RecomputeSummary | null = null;
  if (activeGrades > 0) {
    recompute = await recomputeStoredGrades({ schoolYear: activeSchoolYear });
  }

  await audit(
    "OVERRIDDEN",
    subject,
    actor,
    ipAddress,
    AuditSeverity.WARNING,
    `effective ${subject.gradingProfileKey ?? "null"} -> ${key} (admin); active SY grades=${activeGrades}; ` +
      `active SY assignment snapshots=${assignmentUpdate.count}` +
      (recompute ? `; recomputed ${recompute.updated}/${recompute.scanned}` : ""),
    {
      gradingProfileKey: key,
      activeSchoolYear,
      activeSchoolYearGradeCount: activeGrades,
      activeSchoolYearAssignmentCount: assignmentUpdate.count,
      recompute: recompute
        ? { scanned: recompute.scanned, updated: recompute.updated }
        : null,
    },
  );

  return {
    subject: toItem({ ...subject, ...updated, _count: subject._count }, activeGrades),
    recompute,
  };
}

export async function bulkApproveSubjectClassifications(
  ids: string[],
  actor: ReviewActor,
  ipAddress?: string,
): Promise<BulkApproveResult> {
  if (ids.length === 0) {
    throw new SubjectClassificationReviewError(400, "IDS_REQUIRED", "ids must not be empty.");
  }
  if (ids.length > 100) {
    throw new SubjectClassificationReviewError(
      400,
      "TOO_MANY_IDS",
      "bulk-approve accepts at most 100 ids.",
    );
  }

  const results: BulkApproveResult["results"] = [];
  const counts = { approved: 0, skipped: 0, failed: 0 };
  const appliedApprovals: Array<{ applied: AppliedApproval; resultIndex: number }> = [];

  for (const id of ids) {
    try {
      const applied = await applyApproval(id);
      counts.approved += 1;
      results.push({
        id,
        status: "APPROVED",
        gradingProfileKey: applied.declaredKey,
      });
      appliedApprovals.push({ applied, resultIndex: results.length - 1 });
    } catch (error) {
      if (error instanceof SubjectClassificationReviewError) {
        counts.skipped += 1;
        results.push({
          id,
          status: "SKIPPED",
          reason: error.code,
          message: error.message,
        });
      } else {
        counts.failed += 1;
        logger.error(`[SubjectClassificationReview] Bulk approve failed for ${id}:`, error);
        results.push({
          id,
          status: "FAILED",
          reason: "INTERNAL",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  // One recompute for the whole batch (active SY only), after every valid
  // approval has been written. Skipped ids never trigger work.
  const activeSchoolYear = appliedApprovals[0]?.applied.activeSchoolYear ?? null;
  const anyActiveGrades = appliedApprovals.some(
    (entry) => entry.applied.activeGradeCount > 0,
  );
  const recompute =
    activeSchoolYear && anyActiveGrades
      ? await recomputeStoredGrades({ schoolYear: activeSchoolYear })
      : null;

  for (const { applied, resultIndex } of appliedApprovals) {
    const finalized = await finalizeApproval(applied, actor, ipAddress, recompute);
    results[resultIndex].gradingProfileKey = finalized.subject.gradingProfileKey;
  }

  return { results, counts, recompute };
}

export interface GradingProfileOption {
  key: string;
  writtenWorkWeight: number;
  performanceTaskWeight: number;
  quarterlyAssessWeight: number;
  templateGroup: string;
  source: string;
}

export async function listGradingProfileOptions(): Promise<GradingProfileOption[]> {
  const schoolYear = await getActiveSchoolYearLabel();
  return prisma.gradingProfile.findMany({
    where: { schoolYear },
    select: {
      key: true,
      writtenWorkWeight: true,
      performanceTaskWeight: true,
      quarterlyAssessWeight: true,
      templateGroup: true,
      source: true,
    },
    orderBy: { key: "asc" },
  });
}

export async function getSubjectClassificationHealth(): Promise<SubjectClassificationHealth> {
  const [reasonGroups, sourceGroups, retired, missingProfile, total, recentHistory] =
    await Promise.all([
      prisma.subject.groupBy({
        by: ["needsReviewReason"],
        where: { needsReview: true, needsReviewReason: { not: null } },
        _count: { _all: true },
      }),
      prisma.subject.groupBy({
        by: ["classificationSource"],
        _count: { _all: true },
      }),
      prisma.subject.count({ where: { retiredAt: { not: null } } }),
      prisma.subject.count({ where: { gradingProfileKey: null } }),
      prisma.subject.count(),
      prisma.syncHistory.findMany({
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { metadata: true },
      }),
    ]);

  const byReason: Record<string, number> = {};
  for (const group of reasonGroups) {
    if (group.needsReviewReason) byReason[group.needsReviewReason] = group._count._all;
  }

  const bySource: Record<string, number> = {
    [ClassificationSource.ATLAS]: 0,
    [ClassificationSource.INFERRED]: 0,
    [ClassificationSource.ADMIN]: 0,
  };
  for (const group of sourceGroups) {
    bySource[group.classificationSource] = group._count._all;
  }

  let lastSubjectCatalogVersion: string | null = null;
  for (const row of recentHistory) {
    const metadata = row.metadata as
      | { atlas?: { subjectCatalogVersion?: unknown } }
      | null;
    const version = metadata?.atlas?.subjectCatalogVersion;
    if (typeof version === "string") {
      lastSubjectCatalogVersion = version;
      break;
    }
  }

  return {
    total,
    byReason,
    bySource,
    retired,
    missingProfile,
    lastSubjectCatalogVersion,
  };
}
