/**
 * subjectClassificationSync.ts — C2a ATLAS classification ingestion.
 *
 * Applies ATLAS's declared classification facts to existing Subject rows when
 * the catalog version is supported (see SUPPORTED_ATLAS_CATALOG_VERSIONS). It
 * never creates or retires subjects, never expands gradeLevels, never renames
 * subjects, and never touches grades.
 *
 * Missing/unknown catalog versions skip the new fields entirely; the version is
 * returned so the sync coordinator can persist it in SyncHistory.metadata.
 */

import {
  AuditAction,
  AuditSeverity,
  ClassificationSource,
  type Prisma,
  type PrismaClient,
  type Subject,
} from "@prisma/client";
import { createAuditLog } from "./audit";
import { logger } from "./logger";
import {
  HIGHER_PRIORITY_REVIEW_REASONS,
  PROGRAM_MISMATCH_REASON,
  isProgramMismatch,
} from "./subjectClassificationRules";
import {
  SUPPORTED_ATLAS_CATALOG_VERSIONS,
  atlasSubjectSchema,
  atlasSubjectsEnvelopeSchema,
  isSupportedAtlasCatalogVersion,
  type AtlasSubjectPayload,
} from "../schemas/atlasSubject";

const ROTATING_SCIENCE_CODES = new Set(["SCI_BIO", "SCI_CHEM", "SCI_ES"]);
const SPECIAL_REVIEW_PREFIXES = ["SPFL_", "SPJ_", "SPR_"] as const;
const ROTATING_SCIENCE_PROFILE = "CORE_2026";

export type ClassificationSkipReason = "MISSING_VERSION" | "UNKNOWN_VERSION" | "INVALID_PAYLOAD";

export interface AtlasClassificationSyncSummary {
  version: string | null;
  applied: boolean;
  reason?: ClassificationSkipReason;
  subjectsInPayload: number;
  subjectsMatched: number;
  updated: number;
  invalidSubjects: number;
  unknownProfile: number;
  missingClassification: number;
  needsReview: number;
  reclassificationPending: number;
  adminOverrideConflicts: number;
  programMismatch: number;
}

export interface ApplyClassificationOptions {
  /** School year used to validate GradingProfile keys. */
  schoolYear: string;
  now?: Date;
}

const loggedVersionWarnings = new Set<string>();

/** Test seam: version warnings are de-duplicated process-wide. */
export function resetAtlasClassificationWarningsForTests(): void {
  loggedVersionWarnings.clear();
}

function warnVersionOnce(version: string | null, message: string): void {
  const key = version ?? "(missing)";
  if (loggedVersionWarnings.has(key)) return;
  loggedVersionWarnings.add(key);
  logger.warn(message);
}

function baseSummary(
  version: string | null,
  applied: boolean,
  subjectsInPayload: number,
  reason?: ClassificationSkipReason,
): AtlasClassificationSyncSummary {
  return {
    version,
    applied,
    ...(reason ? { reason } : {}),
    subjectsInPayload,
    subjectsMatched: 0,
    updated: 0,
    invalidSubjects: 0,
    unknownProfile: 0,
    missingClassification: 0,
    needsReview: 0,
    reclassificationPending: 0,
    adminOverrideConflicts: 0,
    programMismatch: 0,
  };
}

function isSpecialReviewCode(code: string): boolean {
  const normalized = code.toUpperCase();
  return SPECIAL_REVIEW_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/** Existing SMART rows for an ATLAS base code — exact and grade-suffixed. */
function resolveTargetSubjects(code: string, byCode: Map<string, Subject>): Subject[] {
  const normalized = code.trim().toUpperCase();
  const targets: Subject[] = [];
  const exact = byCode.get(normalized);
  if (exact) targets.push(exact);

  for (const grade of ["7", "8", "9", "10"]) {
    const suffixed = byCode.get(`${normalized}${grade}`);
    if (suffixed && !targets.some((row) => row.id === suffixed.id)) targets.push(suffixed);
  }
  return targets;
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`)
    .join(",")}}`;
}

function sameJson(a: unknown, b: unknown): boolean {
  try {
    return stableSerialize(a) === stableSerialize(b);
  } catch {
    return false;
  }
}

interface SubjectClassificationPlan {
  data: Prisma.SubjectUpdateInput;
  reason: string | null;
  needsReview: boolean;
  changes: string[];
}

function planSubjectUpdate(
  subject: Subject,
  payload: AtlasSubjectPayload,
  context: {
    isActive: boolean;
    isRotatingScience: boolean;
    isSpecialProgram: boolean;
    profileKeys: Set<string>;
    hasGrades: boolean;
    programMismatch: boolean;
    now: Date;
    rawPayload: unknown;
  },
): SubjectClassificationPlan {
  const { isActive, isRotatingScience, isSpecialProgram, profileKeys, hasGrades, now } = context;

  let effectiveKey = subject.gradingProfileKey;
  let declaredKey = subject.declaredGradingProfileKey;
  let source = subject.classificationSource;
  let needsReview = false;
  let reason: string | null = null;

  const declaredProfile = isRotatingScience
    ? ROTATING_SCIENCE_PROFILE
    : (payload.gradingProfile?.trim() || null);
  const profileKnown = declaredProfile !== null && profileKeys.has(declaredProfile);
  const differs = declaredProfile !== null && declaredProfile !== subject.gradingProfileKey;

  if (declaredProfile !== null && differs && subject.classificationSource === ClassificationSource.ADMIN) {
    // Admin owns the effective key; ATLAS can only declare a candidate.
    declaredKey = declaredProfile;
    needsReview = true;
    reason = "ADMIN_OVERRIDE";
  } else if (declaredProfile !== null && isSpecialProgram) {
    // SPFL/SPJ/SPR intentionally have no policy profile; never auto-apply one.
    declaredKey = declaredProfile;
    needsReview = true;
    reason = "SPECIAL_PROGRAM_CONFIRMATION";
  } else if (declaredProfile !== null && !profileKnown) {
    declaredKey = declaredProfile;
    needsReview = true;
    reason = "UNKNOWN_PROFILE";
  } else if (declaredProfile !== null && differs) {
    if (hasGrades) {
      declaredKey = declaredProfile;
      needsReview = true;
      reason = "RECLASSIFICATION_PENDING";
    } else {
      effectiveKey = declaredProfile;
      declaredKey = null;
      if (source !== ClassificationSource.ADMIN) source = ClassificationSource.ATLAS;
    }
  } else if (declaredProfile !== null) {
    // ATLAS agrees with the effective key.
    declaredKey = null;
    if (source !== ClassificationSource.ADMIN) source = ClassificationSource.ATLAS;
  } else {
    // No profile emitted for this subject.
    if (isSpecialProgram || isActive) {
      needsReview = true;
      reason = "MISSING_CLASSIFICATION";
    } else {
      // Archived, non-special subject with no classification: retain stored facts.
      declaredKey = subject.declaredGradingProfileKey;
    }
  }

  // SPFL/SPJ/SPR always require review, even if a profile somehow arrived.
  if (isSpecialProgram && !needsReview) {
    needsReview = true;
    reason = "MISSING_CLASSIFICATION";
  }

  // C5: a section outside the declared program list is a review flag, never a
  // block. Higher-priority classification reasons are preserved.
  if (
    context.programMismatch &&
    !(reason !== null && HIGHER_PRIORITY_REVIEW_REASONS.has(reason))
  ) {
    needsReview = true;
    reason = PROGRAM_MISMATCH_REASON;
  }

  const data: Prisma.SubjectUpdateInput = {};
  const changes: string[] = [];

  if (effectiveKey !== subject.gradingProfileKey) {
    data.gradingProfileKey = effectiveKey;
    changes.push(`gradingProfileKey ${subject.gradingProfileKey ?? "null"} -> ${effectiveKey ?? "null"}`);
  }
  if (declaredKey !== subject.declaredGradingProfileKey) {
    data.declaredGradingProfileKey = declaredKey;
    changes.push(
      `declaredGradingProfileKey ${subject.declaredGradingProfileKey ?? "null"} -> ${declaredKey ?? "null"}`,
    );
  }
  if (source !== subject.classificationSource) {
    data.classificationSource = source;
    changes.push(`classificationSource ${subject.classificationSource} -> ${source}`);
  }
  if (needsReview !== subject.needsReview) {
    data.needsReview = needsReview;
    changes.push(`needsReview ${subject.needsReview} -> ${needsReview}`);
  }
  if ((reason ?? null) !== subject.needsReviewReason) {
    data.needsReviewReason = reason;
    changes.push(`needsReviewReason ${subject.needsReviewReason ?? "null"} -> ${reason ?? "null"}`);
  }

  const programCodes = isRotatingScience
    ? []
    : payload.programCodes !== undefined && payload.programCodes !== null
      ? payload.programCodes
      : undefined;
  if (programCodes !== undefined) {
    if (JSON.stringify(subject.programCodes) !== JSON.stringify(programCodes)) {
      data.programCodes = programCodes;
      changes.push(`programCodes ${JSON.stringify(subject.programCodes)} -> ${JSON.stringify(programCodes)}`);
    }
  }

  const isCoreCurriculum = isRotatingScience
    ? true
    : payload.isCoreCurriculum !== undefined && payload.isCoreCurriculum !== null
      ? payload.isCoreCurriculum
      : undefined;
  if (isCoreCurriculum !== undefined && isCoreCurriculum !== subject.isCoreCurriculum) {
    data.isCoreCurriculum = isCoreCurriculum;
    changes.push(`isCoreCurriculum ${subject.isCoreCurriculum ?? "null"} -> ${isCoreCurriculum}`);
  }

  if (payload.learningArea) {
    if (payload.learningArea.code !== subject.learningAreaCode) {
      data.learningAreaCode = payload.learningArea.code;
      changes.push(`learningAreaCode ${subject.learningAreaCode ?? "null"} -> ${payload.learningArea.code}`);
    }
    if (payload.learningArea.label !== subject.learningAreaLabel) {
      data.learningAreaLabel = payload.learningArea.label;
      changes.push(`learningAreaLabel ${subject.learningAreaLabel ?? "null"} -> ${payload.learningArea.label}`);
    }
  }

  if (payload.componentOf !== undefined && payload.componentOf !== subject.componentOf) {
    data.componentOf = payload.componentOf;
    changes.push(`componentOf ${subject.componentOf ?? "null"} -> ${payload.componentOf ?? "null"}`);
  }
  if (payload.displayOrder !== undefined && payload.displayOrder !== subject.displayOrder) {
    data.displayOrder = payload.displayOrder;
    changes.push(`displayOrder ${subject.displayOrder ?? "null"} -> ${payload.displayOrder ?? "null"}`);
  }
  if (payload.effectiveFrom !== undefined && payload.effectiveFrom !== subject.effectiveFrom) {
    data.effectiveFrom = payload.effectiveFrom;
    changes.push(`effectiveFrom ${subject.effectiveFrom ?? "null"} -> ${payload.effectiveFrom ?? "null"}`);
  }
  if (payload.classificationUpdatedAt !== undefined && payload.classificationUpdatedAt !== null) {
    const parsed = new Date(payload.classificationUpdatedAt);
    if (!subject.classificationUpdatedAt || subject.classificationUpdatedAt.getTime() !== parsed.getTime()) {
      data.classificationUpdatedAt = parsed;
      changes.push(`classificationUpdatedAt -> ${parsed.toISOString()}`);
    }
  }

  const rawPayload = context.rawPayload as Prisma.InputJsonValue;
  if (!sameJson(subject.atlasClassification, context.rawPayload)) {
    data.atlasClassification = rawPayload;
    changes.push("atlasClassification");
  }

  if (changes.length > 0) {
    data.classificationSyncedAt = now;
  }

  return { data, reason, needsReview, changes };
}

export async function applyAtlasSubjectClassification(
  db: PrismaClient,
  payload: unknown,
  options: ApplyClassificationOptions,
): Promise<AtlasClassificationSyncSummary> {
  const envelope = atlasSubjectsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    logger.warn(
      `[AtlasClassification] Invalid /subjects envelope: ${envelope.error.issues[0]?.message ?? "unknown error"}`,
    );
    return baseSummary(null, false, 0, "INVALID_PAYLOAD");
  }

  const version = envelope.data.subjectCatalogVersion?.trim() || null;
  const subjectsInPayload = envelope.data.subjects.length;

  if (!isSupportedAtlasCatalogVersion(version)) {
    const reason: ClassificationSkipReason =
      version === null ? "MISSING_VERSION" : "UNKNOWN_VERSION";
    warnVersionOnce(
      version,
      `[AtlasClassification] subjectCatalogVersion ${version ?? "(missing)"} is not ` +
        `one of ${SUPPORTED_ATLAS_CATALOG_VERSIONS.join(", ")} — new classification fields skipped for this sync.`,
    );
    return baseSummary(version, false, subjectsInPayload, reason);
  }

  const now = options.now ?? new Date();
  const summary = baseSummary(version, true, subjectsInPayload);

  const parsedSubjects: Array<{ payload: AtlasSubjectPayload; raw: unknown }> = [];
  for (const raw of envelope.data.subjects) {
    const parsed = atlasSubjectSchema.safeParse(raw);
    if (!parsed.success) {
      summary.invalidSubjects += 1;
      continue;
    }
    parsedSubjects.push({ payload: parsed.data, raw });
  }

  const [profiles, allSubjects] = await Promise.all([
    db.gradingProfile.findMany({
      where: { schoolYear: options.schoolYear },
      select: { key: true },
    }),
    db.subject.findMany(),
  ]);
  const profileKeys = new Set(profiles.map((row) => row.key));
  const byCode = new Map(allSubjects.map((subject) => [subject.code, subject]));

  // Grade presence is per Subject, across all years. One batched query.
  const targetSubjectIds = new Set<string>();
  for (const entry of parsedSubjects) {
    for (const target of resolveTargetSubjects(entry.payload.code, byCode)) {
      targetSubjectIds.add(target.id);
    }
  }
  const gradeCountBySubject = new Map<string, number>();
  if (targetSubjectIds.size > 0) {
    const assignmentCounts = await db.classAssignment.findMany({
      where: { subjectId: { in: [...targetSubjectIds] } },
      select: { subjectId: true, _count: { select: { grades: true } } },
    });
    for (const row of assignmentCounts) {
      gradeCountBySubject.set(
        row.subjectId,
        (gradeCountBySubject.get(row.subjectId) ?? 0) + row._count.grades,
      );
    }
  }

  // C5: active-year section programs per subject, for program mismatch checks.
  const sectionProgramsBySubject = new Map<string, Set<string>>();
  if (targetSubjectIds.size > 0) {
    const activeAssignments = await db.classAssignment.findMany({
      where: { subjectId: { in: [...targetSubjectIds] }, schoolYear: options.schoolYear },
      select: { subjectId: true, section: { select: { program: true } } },
    });
    for (const row of activeAssignments) {
      const programs = sectionProgramsBySubject.get(row.subjectId) ?? new Set<string>();
      programs.add(row.section.program);
      sectionProgramsBySubject.set(row.subjectId, programs);
    }
  }

  for (const entry of parsedSubjects) {
    const payloadSubject = entry.payload;
    const targets = resolveTargetSubjects(payloadSubject.code, byCode);
    if (targets.length === 0) continue;
    summary.subjectsMatched += targets.length;

    const baseCode = payloadSubject.code.trim().toUpperCase();
    const rotatingBase = baseCode.match(/^(SCI_(?:BIO|CHEM|ES))\d{0,2}$/)?.[1] ?? baseCode;
    const isRotatingScience = ROTATING_SCIENCE_CODES.has(rotatingBase);
    const isSpecialProgram = isSpecialReviewCode(baseCode);
    const isActive = payloadSubject.isActive !== false;

    for (const target of targets) {
      const effectiveProgramCodes = isRotatingScience
        ? []
        : (payloadSubject.programCodes ?? target.programCodes);
      const plan = planSubjectUpdate(target, payloadSubject, {
        isActive,
        isRotatingScience,
        isSpecialProgram,
        profileKeys,
        hasGrades: (gradeCountBySubject.get(target.id) ?? 0) > 0,
        programMismatch:
          target.retiredAt == null &&
          isProgramMismatch(
            effectiveProgramCodes,
            sectionProgramsBySubject.get(target.id) ?? [],
          ),
        now,
        rawPayload: entry.raw,
      });

      if (plan.changes.length === 0) continue;

      await db.subject.update({ where: { id: target.id }, data: plan.data });
      summary.updated += 1;

      if (plan.reason === "UNKNOWN_PROFILE") summary.unknownProfile += 1;
      if (plan.reason === "MISSING_CLASSIFICATION") summary.missingClassification += 1;
      if (plan.reason === "RECLASSIFICATION_PENDING") summary.reclassificationPending += 1;
      if (plan.reason === "ADMIN_OVERRIDE") summary.adminOverrideConflicts += 1;
      if (plan.reason === PROGRAM_MISMATCH_REASON) summary.programMismatch += 1;
      if (plan.needsReview) summary.needsReview += 1;

      const severe =
        plan.reason === "ADMIN_OVERRIDE" ||
        plan.reason === "UNKNOWN_PROFILE" ||
        plan.reason === "RECLASSIFICATION_PENDING";

      await createAuditLog(
        AuditAction.CONFIG,
        { id: null, role: "SYSTEM", firstName: "Atlas", lastName: "Classification" },
        "Subject",
        "SubjectClassification",
        `ATLAS classification for ${target.code} (SY ${options.schoolYear}, catalog ${version}): ` +
          plan.changes.join("; ") +
          (plan.reason ? ` [needsReview=${plan.reason}]` : ""),
        undefined,
        severe ? AuditSeverity.WARNING : AuditSeverity.INFO,
        target.id,
        { subjectCode: target.code, subjectCatalogVersion: version, needsReviewReason: plan.reason },
      ).catch(() => {});
    }
  }

  return summary;
}
