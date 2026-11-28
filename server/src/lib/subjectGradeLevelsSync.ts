/**
 * subjectGradeLevelsSync.ts — C2b grade-level expansion and retirement.
 *
 * ATLAS emits one subject with `gradeLevels`; SMART stores one internal row per
 * grade (`resolveSubjectCode(base, GRADE_X)`). Only a recognized
 * `subjectCatalogVersion` may create or retire rows.
 *
 * - New rows are fully classified from the same payload (no grades yet).
 * - Dropped grades set retiredAt/retiredReason; rows and history are kept.
 * - Returned grades clear retirement.
 * - Base-code rows are never created here, and existing base rows are untouched.
 * - No class assignment archival and no grade recompute.
 */

import {
  AuditAction,
  AuditSeverity,
  ClassificationSource,
  type GradeLevel,
  type Prisma,
  type PrismaClient,
  type Subject,
} from "@prisma/client";
import { createAuditLog } from "./audit";
import { logger } from "./logger";
import {
  inferSubjectTypeFromCode,
  resolveSubjectCode,
  resolveSubjectName,
} from "./atlasUtils";
import { computeDisplayName } from "./subjectDisplay";
import { validateRotationMetadata } from "./rotationMetadata";
import {
  ATLAS_SUBJECT_CATALOG_VERSION,
  type ClassificationSkipReason,
} from "./subjectClassificationSync";
import {
  atlasSubjectSchema,
  atlasSubjectsEnvelopeSchema,
  type AtlasSubjectPayload,
} from "../schemas/atlasSubject";

export const ATLAS_GRADE_REMOVED_REASON = "ATLAS_GRADE_REMOVED";

const JHS_GRADES = [7, 8, 9, 10] as const;
const ROTATING_SCIENCE_CODES = new Set(["SCI_BIO", "SCI_CHEM", "SCI_ES"]);
const SPECIAL_REVIEW_PREFIXES = ["SPFL_", "SPJ_", "SPR_"] as const;
const ROTATING_SCIENCE_PROFILE = "CORE_2026";

export interface GradeLevelsSyncSummary {
  version: string | null;
  applied: boolean;
  reason?: ClassificationSkipReason;
  created: number;
  retired: number;
  reactivated: number;
  invalidSubjects: number;
}

export interface GradeLevelsSyncOptions {
  schoolYear: string;
  now?: Date;
}

function gradeLevelFor(grade: number): GradeLevel {
  return `GRADE_${grade}` as GradeLevel;
}

function isSpecialReviewCode(code: string): boolean {
  return SPECIAL_REVIEW_PREFIXES.some((prefix) => code.toUpperCase().startsWith(prefix));
}

function baseSummary(
  version: string | null,
  applied: boolean,
  reason?: ClassificationSkipReason,
): GradeLevelsSyncSummary {
  return {
    version,
    applied,
    ...(reason ? { reason } : {}),
    created: 0,
    retired: 0,
    reactivated: 0,
    invalidSubjects: 0,
  };
}

function rotationFieldsFor(
  code: string,
  payload: AtlasSubjectPayload,
): Pick<Subject, "rotationTermGroupId" | "rotationTermRank" | "rotationOutputLabel"> | null {
  const fields = {
    code,
    rotationTermGroupId: payload.rotationTermGroupId ?? null,
    rotationTermRank: payload.rotationTermRank ?? null,
    rotationOutputLabel: payload.outputLabel ?? null,
  };
  if (!fields.rotationTermGroupId) return null;
  return validateRotationMetadata(fields).valid
    ? {
        rotationTermGroupId: fields.rotationTermGroupId,
        rotationTermRank: fields.rotationTermRank,
        rotationOutputLabel: fields.rotationOutputLabel,
      }
    : null;
}

function newSubjectClassification(
  payload: AtlasSubjectPayload,
  rotatingScience: boolean,
  specialProgram: boolean,
  profileKeys: Set<string>,
): Pick<
  Subject,
  | "gradingProfileKey"
  | "declaredGradingProfileKey"
  | "classificationSource"
  | "needsReview"
  | "needsReviewReason"
> {
  const declaredProfile = rotatingScience
    ? ROTATING_SCIENCE_PROFILE
    : (payload.gradingProfile?.trim() || null);
  const profileKnown = declaredProfile !== null && profileKeys.has(declaredProfile);

  if (declaredProfile !== null && specialProgram) {
    return {
      gradingProfileKey: null,
      declaredGradingProfileKey: declaredProfile,
      classificationSource: ClassificationSource.INFERRED,
      needsReview: true,
      needsReviewReason: "SPECIAL_PROGRAM_CONFIRMATION",
    };
  }
  if (declaredProfile !== null && !profileKnown) {
    return {
      gradingProfileKey: null,
      declaredGradingProfileKey: declaredProfile,
      classificationSource: ClassificationSource.INFERRED,
      needsReview: true,
      needsReviewReason: "UNKNOWN_PROFILE",
    };
  }
  if (declaredProfile !== null) {
    return {
      gradingProfileKey: declaredProfile,
      declaredGradingProfileKey: null,
      classificationSource: ClassificationSource.ATLAS,
      needsReview: false,
      needsReviewReason: null,
    };
  }
  if (specialProgram || payload.isActive !== false) {
    return {
      gradingProfileKey: null,
      declaredGradingProfileKey: null,
      classificationSource: ClassificationSource.INFERRED,
      needsReview: true,
      needsReviewReason: "MISSING_CLASSIFICATION",
    };
  }
  return {
    gradingProfileKey: null,
    declaredGradingProfileKey: null,
    classificationSource: ClassificationSource.INFERRED,
    needsReview: false,
    needsReviewReason: null,
  };
}

async function auditGradeLevelChange(
  subject: { id: string; code: string },
  action: "RETIRED" | "REACTIVATED",
  baseCode: string,
  version: string,
): Promise<void> {
  await createAuditLog(
    AuditAction.CONFIG,
    { id: null, role: "SYSTEM", firstName: "Atlas", lastName: "GradeLevels" },
    "Subject",
    "SubjectClassification",
    action === "RETIRED"
      ? `ATLAS gradeLevels removed ${subject.code} (base ${baseCode}); row retired, history kept.`
      : `ATLAS gradeLevels restored ${subject.code} (base ${baseCode}); retirement cleared.`,
    undefined,
    action === "RETIRED" ? AuditSeverity.WARNING : AuditSeverity.INFO,
    subject.id,
    { subjectCode: subject.code, baseCode, action, subjectCatalogVersion: version },
  ).catch(() => {});
}

export async function syncSubjectGradeLevels(
  db: PrismaClient,
  payload: unknown,
  options: GradeLevelsSyncOptions,
): Promise<GradeLevelsSyncSummary> {
  const envelope = atlasSubjectsEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    return baseSummary(null, false, "INVALID_PAYLOAD");
  }

  const version = envelope.data.subjectCatalogVersion?.trim() || null;
  if (version !== ATLAS_SUBJECT_CATALOG_VERSION) {
    const reason: ClassificationSkipReason =
      version === null ? "MISSING_VERSION" : "UNKNOWN_VERSION";
    return baseSummary(version, false, reason);
  }

  const now = options.now ?? new Date();
  const summary = baseSummary(version, true);

  const parsed: Array<{ payload: AtlasSubjectPayload; raw: unknown }> = [];
  for (const raw of envelope.data.subjects) {
    const result = atlasSubjectSchema.safeParse(raw);
    if (!result.success) {
      summary.invalidSubjects += 1;
      continue;
    }
    parsed.push({ payload: result.data, raw });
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

  for (const { payload: subjectPayload, raw } of parsed) {
    const gradeLevels = subjectPayload.gradeLevels;
    if (!gradeLevels || gradeLevels.length === 0) continue;
    if (subjectPayload.isActive === false) continue;

    const baseCode = subjectPayload.code.trim().toUpperCase();
    const grades = [...new Set(gradeLevels)]
      .filter((grade) => (JHS_GRADES as readonly number[]).includes(grade))
      .sort((a, b) => a - b);
    if (grades.length === 0) continue;

    const rotatingScience =
      ROTATING_SCIENCE_CODES.has(baseCode) ||
      ROTATING_SCIENCE_CODES.has(baseCode.replace(/^(SCI_(?:BIO|CHEM|ES))\d{0,2}$/, "$1"));
    const specialProgram = isSpecialReviewCode(baseCode);

    // All internal codes that belong to this ATLAS subject family.
    const familyCodes = new Set<string>();
    for (const grade of JHS_GRADES) {
      familyCodes.add(resolveSubjectCode(baseCode, gradeLevelFor(grade)));
    }

    // Codes for the grades ATLAS currently lists.
    const expectedCodes = new Set<string>();
    const gradeByCode = new Map<string, number>();
    for (const grade of grades) {
      const code = resolveSubjectCode(baseCode, gradeLevelFor(grade));
      expectedCodes.add(code);
      gradeByCode.set(code, grade);
    }

    const baseRow = byCode.get(baseCode);
    const type = baseRow?.type ?? inferSubjectTypeFromCode(baseCode);
    const classification = newSubjectClassification(
      subjectPayload,
      rotatingScience,
      specialProgram,
      profileKeys,
    );

    for (const code of expectedCodes) {
      const grade = gradeByCode.get(code) ?? 7;
      const existing = byCode.get(code);

      if (!existing) {
        const gradeLevel = gradeLevelFor(grade);
        const name = resolveSubjectName(code, gradeLevel);
        const rotation = rotationFieldsFor(code, subjectPayload);
        const hasBaseOverrides =
          baseRow != null &&
          baseRow.writtenWorkWeight !== null &&
          baseRow.perfTaskWeight !== null &&
          baseRow.quarterlyAssessWeight !== null;
        try {
          const created = await db.subject.create({
            data: {
              code,
              name,
              displayName: computeDisplayName(code, name),
              type,
              ...(rotation ?? {}),
              isNonPromotional:
                baseRow?.isNonPromotional ?? code.toUpperCase().startsWith("HG"),
              ...(hasBaseOverrides
                ? {
                    writtenWorkWeight: baseRow.writtenWorkWeight,
                    perfTaskWeight: baseRow.perfTaskWeight,
                    quarterlyAssessWeight: baseRow.quarterlyAssessWeight,
                  }
                : {}),
              programCodes: rotatingScience ? [] : (subjectPayload.programCodes ?? []),
              isCoreCurriculum: rotatingScience
                ? true
                : (subjectPayload.isCoreCurriculum ?? null),
              learningAreaCode: subjectPayload.learningArea?.code ?? null,
              learningAreaLabel: subjectPayload.learningArea?.label ?? null,
              componentOf: subjectPayload.componentOf ?? null,
              displayOrder: subjectPayload.displayOrder ?? null,
              effectiveFrom: subjectPayload.effectiveFrom ?? null,
              classificationUpdatedAt: subjectPayload.classificationUpdatedAt
                ? new Date(subjectPayload.classificationUpdatedAt)
                : null,
              classificationSyncedAt: now,
              atlasClassification: raw as Prisma.InputJsonValue,
              ...classification,
            },
          });
          byCode.set(code, created);
          summary.created += 1;
        } catch (error) {
          // A concurrent sync may have created the row; it is handled next cycle.
          logger.warn(`[AtlasGradeLevels] Could not create ${code}: ${error instanceof Error ? error.message : error}`);
        }
        continue;
      }

      if (existing.retiredAt !== null) {
        await db.subject.update({
          where: { id: existing.id },
          data: { retiredAt: null, retiredReason: null },
        });
        summary.reactivated += 1;
        await auditGradeLevelChange(existing, "REACTIVATED", baseCode, version);
      }
    }

    for (const code of familyCodes) {
      if (expectedCodes.has(code)) continue;
      const existing = byCode.get(code);
      if (!existing || existing.retiredAt !== null) continue;

      await db.subject.update({
        where: { id: existing.id },
        data: { retiredAt: now, retiredReason: ATLAS_GRADE_REMOVED_REASON },
      });
      summary.retired += 1;
      await auditGradeLevelChange(existing, "RETIRED", baseCode, version);
    }
  }

  return summary;
}
