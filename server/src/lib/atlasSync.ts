/**
 * atlasSync.ts
 *
 * Syncs teaching loads from ATLAS into SMART's DB.
 * Called on server start and on a schedule (every 30 min by default).
 * Also callable via POST /api/admin/sync-atlas for manual trigger.
 *
 * What it syncs:
 *  - ClassAssignments (teacher â†’ subject â†’ section) from ATLAS faculty-assignments
 *
 * What it does NOT sync (separate concern):
 *  - Students/Enrollments from EnrollPro (enrollment opens June 1)
 */
import { type GradeLevel, AuditAction, AuditSeverity } from '@prisma/client';
import { prisma } from './prisma';
import { logger } from './logger';
import { createAuditLog } from './audit';
import { shouldLogCondition } from './auditThrottle';
import { getEnrollProTeachers, getAllIntegrationV1Sections, resolveEnrollProSchoolYear } from './enrollproClient';
import { syncAdvisoryWorkloadEntry } from './workload';
import { setCachedAtlasFaculty, setCachedEffectiveTeachingLoad } from './syncCache';
import { alignAtlasYearWithRuntime } from './atlasYearAlignment';
import {
  atlasGet,
  ATLAS_SCHOOL_ID,
  resolveAtlasSchoolYear,
  fetchEffectiveTeachingLoad,
  invalidateAtlasSchoolYearCache,
} from './sync/httpClient';
import {
  syncAtlasPublishedSchedule,
  getAtlasScheduleSyncState,
  type AtlasFacultyIndex,
} from './atlasScheduleSync';
import { resolveAtlasFacultyIndex } from './atlasFacultyFallback';
import {
  mapGradeLevel,
  resolveSubjectCode,
  resolveSubjectName,
  sanitizeSubjectName,
  normalizeSubjectLabel,
  inferSubjectTypeFromCode,
} from './atlasUtils';
import { computeDisplayName } from './subjectDisplay';
import { applyAtlasCovers, syncCoverPeriods, type CoverApplyEntry } from './atlasCover';
import { recordDeparture, reactivateUserAfterRehire, enrichRecordedDepartureReason } from './departure';
import { migrateAimsCourseLinksForReassignedClasses } from './aimsLinkMigration';
import {
  normalizeDepartures,
  matchDepartureClasses,
  shouldEnrichDepartureReason,
  type DepartureClassSelector,
  type DepartureReason,
} from './atlasDepartures';
import { validateRotationMetadata } from './rotationMetadata';
import {
  applyAtlasSubjectClassification,
  type AtlasClassificationSyncSummary,
} from './subjectClassificationSync';
import { isSupportedAtlasCatalogVersion } from '../schemas/atlasSubject';
import { syncSubjectGradeLevels } from './subjectGradeLevelsSync';
import { ensureAtlasClassAssignment } from './atlasClassAssignmentSync';

import { getActiveSchoolYearLabel } from './schoolYearResolver';
import { computeResolutionConfidence, exceedsRatio, MAX_ARCHIVE_RATIO } from './syncGuard';
import { resolveEffectiveLoadState } from './sync/effectiveLoadState';

/**
 * Resolve an ATLAS adviser row to a SMART section.
 * `advisedSectionId` is the EnrollPro section id (stable); the name is only a
 * fallback for older payloads.
 */
export function resolveAdviserSection<T>(params: {
  advisedSectionId: unknown;
  advisedSectionName: unknown;
  byEnrollproId: Map<number, T>;
  byName: Map<string, T>;
}): { section: T | undefined; match: 'id' | 'name' | 'none' } {
  const id = Number(params.advisedSectionId);
  if (Number.isInteger(id) && id > 0) {
    const byId = params.byEnrollproId.get(id);
    if (byId) return { section: byId, match: 'id' };
  }
  const name = String(params.advisedSectionName ?? '').trim();
  if (name) {
    const byName = params.byName.get(name);
    if (byName) return { section: byName, match: 'name' };
  }
  return { section: undefined, match: 'none' };
}

/**
 * Interpret an ATLAS `/faculty` service separation. A permanent status without
 * an explicit effective date is not actionable — return null and let the caller
 * preserve the teacher rather than guess a date.
 *
 * FIX-07a: retirement and resignation are distinct, so they are read from
 * `facultyStatusReason` (authoritative) and `facultyStatusLabel` (the combined
 * "Retired / Resigned" bucket has no other distinguishing data). Precedence is
 * DECEASED > facultyStatusReason > serviceReason LEFT > combined bucket.
 */
export function resolveAtlasServiceSeparation(faculty: {
  serviceStatus?: unknown;
  serviceReason?: unknown;
  serviceEffectiveDate?: unknown;
  serviceUntilDate?: unknown;
  facultyStatusReason?: unknown;
  facultyStatusLabel?: unknown;
}): { reason: DepartureReason; effectiveDate: Date } | null {
  const status = String(faculty.serviceStatus ?? '').toUpperCase();
  if (!['SEPARATED', 'RETIRED_RESIGNED', 'DROPPED_FROM_ROLLS'].includes(status)) return null;

  const reasonRaw = String(faculty.serviceReason ?? '').toUpperCase();
  const facultyReasonRaw = String(faculty.facultyStatusReason ?? '').toUpperCase();
  const facultyLabel = String(faculty.facultyStatusLabel ?? '').trim();

  // "Retired / Resigned", with or without spaces around the slash.
  const labelIsCombined = /^retired\s*\/\s*resigned$/i.test(facultyLabel);

  const reason: DepartureReason =
    reasonRaw === 'DECEASED'
      ? 'DECEASED'
      : facultyReasonRaw === 'RETIRED'
        ? 'RETIRED'
        : facultyReasonRaw === 'RESIGNED'
          ? 'RESIGNED'
          : reasonRaw === 'LEFT'
            ? 'LEFT'
            : labelIsCombined || status === 'RETIRED_RESIGNED'
              ? // The combined bucket has no distinguishing fact: record that,
                // never "Resigned".
                'RETIRED_OR_RESIGNED'
              : status === 'DROPPED_FROM_ROLLS'
                ? 'LEFT'
                : 'OTHER'; // SEPARATED + null/unknown reason: never infer LEFT

  // AT-R2-01/02: serviceEffectiveDate is the first day out, school-local date-only.
  // serviceUntilDate is only for ON_LEAVE, so it is never a separation date.
  const rawDate = faculty.serviceEffectiveDate;
  if (!rawDate) return null;
  const effectiveDate = new Date(String(rawDate));
  if (Number.isNaN(effectiveDate.getTime())) return null;
  return { reason, effectiveDate };
}

/**
 * ATLAS Undo (handoff 2026-12-06): a departure is reversed only when the
 * departure entry is gone **and** ownership is back with the same teacher.
 * Absence alone is never a reversal. A terminal `serviceStatus` also blocks it.
 */
export function shouldReactivateAtlasReversal(params: {
  hasLocalDeparture: boolean;
  isOwnerInLoad: boolean;
  isInAtlasDepartures: boolean;
  departureSource: unknown;
  atlasServiceStatus: unknown;
}): boolean {
  if (!params.hasLocalDeparture) return false;
  if (String(params.departureSource ?? '').toUpperCase() !== 'ATLAS') return false;
  if (!params.isOwnerInLoad) return false;
  if (params.isInAtlasDepartures) return false;
  const status = String(params.atlasServiceStatus ?? '').toUpperCase();
  return status === 'ACTIVE' || status === 'ON_LEAVE';
}

function normalizeAtlasSubjectCode(code: string | null | undefined): string {
  return (code ?? '').trim().toUpperCase();
}

// -- State ------------------------------------------------------------------
let syncRunning = false;
let lastSyncAt: Date | null = null;
let lastRotationRejectionSignature: string | null = null;
let lastSyncResult: {
  matched: number; created: number; deleted: number;
  teachersWithLoads: number; errors: string[];
  classification?: AtlasClassificationSyncSummary | null;
} | null = null;

export type AtlasTeachingLoadState =
  | 'POPULATED' | 'EMPTY' | 'UNAVAILABLE' | 'MISSING'
  | 'INACTIVE' | 'REJECTED' | 'AUTH' | 'MISMATCH' | 'UNKNOWN';

let teachingLoadHealth: {
  state: AtlasTeachingLoadState;
  atlasSchoolYearId: number | null;
  atlasSchoolYearLabel: string | null;
  atlasYearSource: string | null;
  assignmentsInPayload: number;
  assignmentsApplied: number;
  consecutiveFailures: number;
  lastError: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
} = {
  state: 'UNKNOWN',
  atlasSchoolYearId: null,
  atlasSchoolYearLabel: null,
  atlasYearSource: null,
  assignmentsInPayload: 0,
  assignmentsApplied: 0,
  consecutiveFailures: 0,
  lastError: null,
  lastCheckedAt: null,
  lastSuccessAt: null,
};

export function getAtlasTeachingLoadHealth() {
  return { ...teachingLoadHealth };
}

/**
 * Record a failed effective-load fetch. Escalates to a CRITICAL audit entry on
 * the 2nd consecutive failure â€” the admin-visible signal that teachers are
 * losing class lists (the old code only logged a warning).
 */
function markTeachingLoadFailure(
  state: Exclude<AtlasTeachingLoadState, 'POPULATED' | 'EMPTY' | 'UNKNOWN'>,
  atlasSchoolYearId: number,
  atlasYearSource: string,
  message: string,
): void {
  const consecutiveFailures = teachingLoadHealth.consecutiveFailures + 1;
  teachingLoadHealth = {
    ...teachingLoadHealth,
    state,
    atlasSchoolYearId,
    atlasYearSource,
    consecutiveFailures,
    lastError: message,
    lastCheckedAt: new Date().toISOString(),
  };

  if (consecutiveFailures === 2) {
    void createAuditLog(
      AuditAction.UPDATE,
      { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
      'ClassAssignment',
      'SYNC',
      `ATLAS teaching load failing for ${consecutiveFailures} consecutive sync cycles ` +
      `(schoolYearId=${atlasSchoolYearId}, source=${atlasYearSource}): ${message}. ` +
      `Teachers will show no classes until this recovers.`,
      undefined,
      AuditSeverity.CRITICAL,
    ).catch(() => {});
  }
}

function markTeachingLoadSuccess(
  state: 'POPULATED' | 'EMPTY',
  atlasSchoolYearId: number,
  atlasYearSource: string,
  assignmentsInPayload: number,
): void {
  const previousFailures = teachingLoadHealth.consecutiveFailures;
  teachingLoadHealth = {
    ...teachingLoadHealth,
    state,
    atlasSchoolYearId,
    atlasYearSource,
    assignmentsInPayload,
    consecutiveFailures: 0,
    lastError: null,
    lastCheckedAt: new Date().toISOString(),
    lastSuccessAt: new Date().toISOString(),
  };

  if (previousFailures >= 2) {
    void createAuditLog(
      AuditAction.UPDATE,
      { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
      'ClassAssignment',
      'SYNC',
      `ATLAS teaching load recovered after ${previousFailures} failed cycle(s) ` +
      `(schoolYearId=${atlasSchoolYearId}, state=${state}, assignments=${assignmentsInPayload}).`,
      undefined,
      AuditSeverity.INFO,
    ).catch(() => {});
  }
}

// -- Schedule sync state ----------------------------------------------------
// Published-schedule fetch/persist state lives in atlasScheduleSync.ts
// (term-aware contract pin 70a51608). Re-exported here for getSyncStatus().

export { getAtlasScheduleSyncState };
export type { AtlasScheduleSyncState } from './atlasScheduleSync';

// -- Core sync logic --------------------------------------------------------
export async function runAtlasSync(): Promise<typeof lastSyncResult> {
  if (syncRunning) {
    console.log('[AtlasSync] Already running, skipping.');
    return lastSyncResult;
  }

  syncRunning = true;
  const errors: string[] = [];
  let matched = 0, created = 0;
  const deleted = 0, teachersWithLoads = 0;
  let classificationSummary: AtlasClassificationSyncSummary | null = null;

  try {
    const atlasToken = process.env.ATLAS_SYSTEM_TOKEN;
    if (!atlasToken) {
      throw new Error('ATLAS_SYSTEM_TOKEN not set in environment');
    }

    const settings = await prisma.systemSettings.findUnique({
      where: { id: 'main' },
      select: { currentSchoolYear: true, atlasAppliedScope: true },
    });
    const preferredLabel = settings?.currentSchoolYear ?? await getActiveSchoolYearLabel();
    const resolvedSY = await resolveEnrollProSchoolYear(preferredLabel);
    const enrollProSchoolYearId = resolvedSY.id;
    const schoolYearLabel = resolvedSY.yearLabel;

    // Restart resilience: seed discovery with the last ATLAS year SMART applied
    // (persisted as "{schoolId}:{schoolYearId}" in atlasAppliedScope).
    const appliedScopeYearId = Number((settings?.atlasAppliedScope ?? '').split(':')[1]);
    const atlasSeedYearId = Number.isFinite(appliedScopeYearId) && appliedScopeYearId > 0
      ? appliedScopeYearId
      : null;

    const resolvedAtlasSY = await resolveAtlasSchoolYear(atlasSeedYearId);
    let atlasSchoolYearId = resolvedAtlasSY.id;
    let atlasYearSource: string = resolvedAtlasSY.source;
    teachingLoadHealth.atlasSchoolYearLabel = schoolYearLabel;
    logger.debug(
      `[AtlasSync] Using EnrollPro SY ${schoolYearLabel} (id=${enrollProSchoolYearId}, source=${resolvedSY.source}) and Atlas SY id=${atlasSchoolYearId} (source=${atlasYearSource})`,
    );

    // Partial-rollover guard: ATLAS mirrors EnrollPro's numeric year id, so a
    // mismatch means one side has rolled and the other has not. Applying now
    // would file next year's load under the wrong label â€” fail closed instead.
    const assertYearAlignment = async (atlasId: number): Promise<void> => {
      if (atlasId === enrollProSchoolYearId) return;

      const alignment = await alignAtlasYearWithRuntime(
        { id: atlasId, source: atlasYearSource },
        enrollProSchoolYearId,
      );

      if (!alignment.aligned) {
        const failed = alignment.year ?? { id: atlasId, source: atlasYearSource };
        const message =
          `ATLAS active year ${failed.id} != EnrollPro active year ${enrollProSchoolYearId} - ` +
          `partial rollover; teaching load not applied`;
        markTeachingLoadFailure('MISMATCH', failed.id, failed.source, message);
        throw new Error(message);
      }

      if (alignment.refreshed) {
        logger.warn(
          `[AtlasSync] Stale ATLAS year ${atlasId} (source=${atlasYearSource}) - ` +
          `re-resolved to ${alignment.year.id} (source=${alignment.year.source})`,
        );
        atlasSchoolYearId = alignment.year.id;
        atlasYearSource = alignment.year.source;
      }
    };
    await assertYearAlignment(atlasSchoolYearId);

    // Label â†” id consistency: the SMART label already has an EnrollPro numeric id
    // in SchoolYear.externalId. If they disagree, a stale env/local fallback is in
    // play (e.g. EnrollPro offline mid-rollover) and writes would be mislabeled.
    const labelRow = await prisma.schoolYear.findUnique({
      where: { label: schoolYearLabel },
      select: { externalId: true },
    });
    if (labelRow?.externalId != null && labelRow.externalId !== enrollProSchoolYearId) {
      const message =
        `School year ${schoolYearLabel} maps to EnrollPro id ${labelRow.externalId}, ` +
        `but active EnrollPro id resolved to ${enrollProSchoolYearId} â€” refusing to write mislabeled load`;
      markTeachingLoadFailure('MISMATCH', atlasSchoolYearId, atlasYearSource, message);
      throw new Error(message);
    }

    // 1. Get all faculty from ATLAS (with graceful degradation).
    // `includeStale=true` is required: a teacher missing from the default feed is
    // a sync gap, not a resignation, and their classes must stay intact.
    let atlasFaculty: any[] = [];
    try {
      const facultyData = await atlasGet(`/faculty?schoolId=${ATLAS_SCHOOL_ID}&includeStale=true`);
      atlasFaculty = facultyData.faculty ?? [];
      // Populate the in-memory cache so teacherSync reads from cache on teacher login
      if (atlasFaculty.length > 0) setCachedAtlasFaculty(atlasFaculty);
    } catch (err: any) {
      const msg = `Faculty fetch failed: ${err.message}`;
      errors.push(msg);
      logger.warn(`[AtlasSync] ${msg} â€” continuing with cached/empty faculty`);
    }

    // 2. Build SMART teacher lookups and EnrollPro teacher-id mapping.
    // Atlas externalId is tied to the EnrollPro teacher record id, not the employeeId string.
    const smartTeachers = await prisma.teacher.findMany({
      include: { user: { select: { email: true } } },
    });
    const enrollProTeachers = await getEnrollProTeachers();

    const facultyResolution = await resolveAtlasFacultyIndex({
      atlasFaculty,
      smartTeachers: smartTeachers.map((teacher) => ({
        id: teacher.id,
        employeeId: teacher.employeeId,
        email: teacher.user?.email ?? null,
      })),
      enrollProTeachers: enrollProTeachers.map((teacher) => ({
        id: teacher.id,
        employeeId: String(teacher.employeeId ?? ''),
      })),
      atlasSchoolYearId,
    });
    matched = facultyResolution.matched;
    const facultyIndex: AtlasFacultyIndex = facultyResolution.index;
    // Missing from the feed is not a departure (contract 2026-12-05). Stale
    // teachers keep their classes and contribute no load rows until they return.
    const staleTeacherIds = new Set(facultyResolution.staleTeacherIds);

    // Teachers whose departure is already in effect. Their assignments are never
    // reactivated by the feed. A SCHEDULED (future) departure is not in effect yet,
    // so that teacher keeps teaching until the date arrives.
    const todayMidnight = new Date();
    todayMidnight.setUTCHours(0, 0, 0, 0);
    const departedRows = await prisma.user.findMany({
      where: {
        role: 'TEACHER',
        OR: [
          { departureState: 'ACTIVE' },
          { departureEffectiveAt: { not: null, lte: todayMidnight } },
        ],
      },
      select: {
        id: true,
        departureState: true,
        departureEffectiveAt: true,
        departureReason: true,
        teacher: { select: { id: true, employeeId: true } },
      },
    });
    const departedByTeacherId = new Map<
      string,
      { userId: string; departureReason: string | null; employeeId: string }
    >();
    for (const row of departedRows) {
      if (!row.teacher?.id) continue;
      departedByTeacherId.set(row.teacher.id, {
        userId: row.id,
        departureReason: row.departureReason,
        employeeId: row.teacher.employeeId,
      });
    }
    const departedTeacherIds = new Set(departedByTeacherId.keys());

    // 2.6 Explicit ATLAS service separations (fallback when EnrollPro is unavailable).
    // `/faculty` exposes SEPARATED + serviceReason; departures[] remains RESIGNED|LEFT.
    // A separation without an effective date is preserved, never guessed.
    try {
      let serviceSeparationsApplied = 0;
      let serviceSeparationsScheduled = 0;
      let serviceSeparationsAlready = 0;
      let serviceSeparationsEnriched = 0;
      let serviceSeparationsNoDate = 0;
      for (const faculty of atlasFaculty) {
        const status = String(faculty.serviceStatus ?? '').toUpperCase();
        if (!['SEPARATED', 'RETIRED_RESIGNED', 'DROPPED_FROM_ROLLS'].includes(status)) continue;
        const atlasId = Number(faculty.id ?? faculty.atlasId);
        if (!Number.isFinite(atlasId)) continue;
        const smartTeacherId = facultyIndex.byAtlasId.get(atlasId);
        if (!smartTeacherId) continue;

        const separation = resolveAtlasServiceSeparation(faculty);
        if (!separation) {
          serviceSeparationsNoDate++;
          logger.warn(
            `[AtlasSync] ${status} for ATLAS faculty ${atlasId} has no serviceEffectiveDate — departure skipped`,
          );
          continue;
        }

        // FIX-07a2: an already-departed teacher can still have a generic stored
        // reason (legacy RESIGNED). Enrich only the reason/source; every other
        // field stays untouched. Never create a second departure.
        const departed = departedByTeacherId.get(smartTeacherId);
        if (departed) {
          if (!shouldEnrichDepartureReason(departed.departureReason, separation.reason)) continue;
          try {
            const result = await enrichRecordedDepartureReason({
              userId: departed.userId,
              reason: separation.reason,
              employeeId: departed.employeeId,
            });
            if (result.enriched) {
              departed.departureReason = separation.reason;
              serviceSeparationsEnriched++;
            }
          } catch (err: any) {
            errors.push(
              `ATLAS departure reason enrichment failed for faculty ${atlasId}: ${err.message}`,
            );
            logger.warn(
              `[AtlasSync] Departure reason enrichment failed for faculty ${atlasId}: ${err.message}`,
            );
          }
          continue;
        }

        try {
          const result = await recordDeparture({
            teacherId: smartTeacherId,
            effectiveDate: separation.effectiveDate,
            reason: separation.reason,
            source: 'ATLAS',
            actor: { id: 'atlas-sync', name: 'ATLAS' },
          });
          if (result.mode === 'applied') {
            departedTeacherIds.add(smartTeacherId);
            serviceSeparationsApplied++;
          } else {
            serviceSeparationsScheduled++;
          }
        } catch (err: any) {
          if (String(err.message).includes('DEPARTURE_ALREADY_RECORDED')) {
            serviceSeparationsAlready++;
          } else {
            errors.push(`ATLAS service separation failed for faculty ${atlasId}: ${err.message}`);
            logger.warn(`[AtlasSync] Service separation failed for faculty ${atlasId}: ${err.message}`);
          }
        }
      }
      if (
        serviceSeparationsApplied ||
        serviceSeparationsScheduled ||
        serviceSeparationsAlready ||
        serviceSeparationsEnriched ||
        serviceSeparationsNoDate
      ) {
        logger.info(
          `[AtlasSync] Service separations: applied=${serviceSeparationsApplied}, ` +
            `scheduled=${serviceSeparationsScheduled}, ` +
            `already=${serviceSeparationsAlready}, ` +
            `enriched=${serviceSeparationsEnriched}, noDate=${serviceSeparationsNoDate}`,
        );
      }
    } catch (err: any) {
      errors.push(`ATLAS service separation pass failed: ${err.message}`);
      logger.warn(`[AtlasSync] Service separation pass failed: ${err.message}`);
    }

    // ATLAS employmentStatus is NOT a departure signal (contract 2026-12-01).
    // The signal is the top-level `departures` list on the effective feed, handled
    // below. A teacher missing from /faculty is "missing from feed", never resigned.
    const prefetchedActivePayload = facultyResolution.prefetchedActivePayload;
    errors.push(...facultyResolution.errors);
    logger.info(
      `[AtlasSync] Faculty index source=${facultyResolution.source} candidates=${facultyResolution.candidates} ` +
      `matched=${facultyResolution.matched} (externalId=${facultyResolution.matchedByExternalId}, ` +
      `employeeId=${facultyResolution.matchedByEmployeeId}, email=${facultyResolution.matchedByEmail})`,
    );

    // 3.1 Build EnrollPro sectionId â†’ section details map for ATLAS assignments
    // Contract: scoped sections only â€” unscoped fallback removed from ownership path.
    // If no scoped sections exist, the effective load rows will be quarantined (no guess).
    let epSectionById = new Map<number, any>();
    try {
      const epSections = await getAllIntegrationV1Sections(enrollProSchoolYearId);
      epSectionById = new Map(epSections.map((s: any) => [Number(s.id), s]));

      if (epSections.length === 0) {
        console.warn(
          `[AtlasSync] No EnrollPro sections for schoolYearId=${enrollProSchoolYearId} â€” effective load rows without scoped section match will be quarantined`,
        );
      } else {
        logger.debug(`[AtlasSync] Loaded ${epSections.length} scoped EnrollPro sections for ownership mapping`);
      }
    } catch (err: any) {
      errors.push(`EnrollPro sections lookup failed: ${err.message}`);
    }

    // 4. Build subject code â†’ SMART subject map
    // 4.1 First, fetch complete subject definitions from ATLAS.
    // IMPORTANT: Do NOT overwrite existing subject names â€” SMART names are authoritative.
    // Atlas often sends abbreviated names (e.g. "Sci Bio" instead of "Science - Biology").
    // Only create brand-new subjects that don't already exist in any form (raw or grade-suffixed).
    // Rotation metadata (rotationTermGroupId, rotationTermRank, rotationOutputLabel) IS always
    // kept up-to-date from Atlas since names are not affected.
    try {
      const atlasSubjectsData = await atlasGet(`/subjects?schoolId=${ATLAS_SCHOOL_ID}`);
      const atlasSubjects: any[] = atlasSubjectsData.subjects ?? [];
      const atlasCatalogVersion = (atlasSubjectsData as { subjectCatalogVersion?: unknown })
        .subjectCatalogVersion;
      const gradeLevelsAware = isSupportedAtlasCatalogVersion(atlasCatalogVersion);
      // Pre-load existing subjects to check for grade-suffixed duplicates
      const existingSubjects = await prisma.subject.findMany({ select: { code: true } });
      const existingCodes = new Set(existingSubjects.map(s => s.code));
      let subjectsCreated = 0;
      let rotationUpdated = 0;
      const rotationRejected: string[] = [];
      const acceptedRotationData = (
        targetCode: string,
        data: { rotationTermGroupId: string | null; rotationTermRank: number | null; rotationOutputLabel: string | null },
      ): { rotationTermGroupId: string; rotationTermRank: number | null; rotationOutputLabel: string | null } | null => {
        if (!data.rotationTermGroupId) return null;
        const validation = validateRotationMetadata({ code: targetCode, ...data });
        if (!validation.valid) {
          rotationRejected.push(`${targetCode}:${validation.reason}`);
          return null;
        }
        return {
          rotationTermGroupId: data.rotationTermGroupId,
          rotationTermRank: data.rotationTermRank,
          rotationOutputLabel: data.rotationOutputLabel,
        };
      };
      for (const atlasSubj of atlasSubjects) {
        if (!atlasSubj.code || !atlasSubj.name) continue;
        if (atlasSubj.isActive === false) continue;
        const code = normalizeAtlasSubjectCode(atlasSubj.code);

        // Extract rotation metadata from Atlas subject
        const rotationTermGroupId: string | null = atlasSubj.rotationTermGroupId ?? null;
        const rotationTermRank: number | null = atlasSubj.rotationTermRank ?? null;
        const rotationOutputLabel: string | null = atlasSubj.outputLabel ?? null;
        const rotationData = { rotationTermGroupId, rotationTermRank, rotationOutputLabel };

        // Check if a grade-suffixed version already exists (e.g. SCI_BIO7 exists, don't create SCI_BIO)
        const hasGradeSuffixed = ['7', '8', '9', '10'].some(g => existingCodes.has(code + g));
        if (hasGradeSuffixed) {
          // Propagate rotation fields to all grade-suffixed variants that exist in SMART
          if (rotationTermGroupId) {
            let propagated = false;
            for (const g of ['7', '8', '9', '10']) {
              const suffixedCode = code + g;
              if (existingCodes.has(suffixedCode)) {
                const data = acceptedRotationData(suffixedCode, rotationData);
                if (!data) continue;
                await prisma.subject.update({
                  where: { code: suffixedCode },
                  data,
                }).catch(() => { /* subject may not exist */ });
                propagated = true;
              }
            }
            if (propagated) rotationUpdated++;
          }
          continue;
        }

        if (existingCodes.has(code)) {
          // Subject already exists â€” do NOT overwrite its name (SMART names are authoritative)
          // But DO update rotation fields from Atlas (these are Atlas-authoritative)
          if (rotationTermGroupId) {
            const data = acceptedRotationData(code, rotationData);
            if (data) {
              await prisma.subject.update({
                where: { code },
                data,
              }).catch(() => { /* ignore if missing */ });
              rotationUpdated++;
            }
          }
          continue;
        }

        // C2b: when ATLAS declares gradeLevels with a recognized catalog
        // version, grade-specific rows are created by the expansion pass below.
        // Never create the base-code row in that case.
        const hasGradeLevels =
          gradeLevelsAware &&
          Array.isArray(atlasSubj.gradeLevels) &&
          atlasSubj.gradeLevels.length > 0;
        if (hasGradeLevels) continue;

        // Brand new subject â€” create it with proper display name (not ATLAS abbreviation)
        const properName = resolveSubjectName(code);
        const inferredType = inferSubjectTypeFromCode(code);
        const createRotationData = acceptedRotationData(code, rotationData);
        await prisma.subject.create({
          data: { code, name: properName, displayName: computeDisplayName(code, properName), type: inferredType, ...(createRotationData ?? {}) },
        }).catch(() => { /* already exists via race condition */ });
        existingCodes.add(code);
        subjectsCreated++;
      }
      if (rotationRejected.length > 0) {
        const signature = rotationRejected.slice().sort().join("; ");
        if (signature !== lastRotationRejectionSignature) {
          lastRotationRejectionSignature = signature;
          logger.warn(`[AtlasSync] Rejected ${rotationRejected.length} invalid rotation metadata entr${rotationRejected.length === 1 ? "y" : "ies"}: ${signature}`);
          await createAuditLog(
            AuditAction.UPDATE,
            { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
            'Subject',
            'SYNC',
            `Atlas rotation metadata rejected (inconsistent subject family): ${signature}`,
            undefined,
            AuditSeverity.WARNING,
          ).catch(() => {});
        } else {
          logger.debug(`[AtlasSync] Rotation metadata still rejected: ${signature}`);
        }
      } else {
        lastRotationRejectionSignature = null;
      }

      // C2b: ensure one internal row per declared grade, retire dropped grades,
      // and reactivate returned grades. Runs before classification so the new
      // rows are classified in the same sync. No base-code rows.
      try {
        const gradeLevelsSummary = await syncSubjectGradeLevels(prisma, atlasSubjectsData, {
          schoolYear: schoolYearLabel,
        });
        logger.debug(
          `[AtlasSync] Grade levels: version=${gradeLevelsSummary.version ?? 'missing'}, ` +
            `applied=${gradeLevelsSummary.applied}, created=${gradeLevelsSummary.created}, ` +
            `retired=${gradeLevelsSummary.retired}, reactivated=${gradeLevelsSummary.reactivated}`,
        );
      } catch (gradeLevelsErr) {
        const message =
          gradeLevelsErr instanceof Error ? gradeLevelsErr.message : String(gradeLevelsErr);
        errors.push(`Subject grade-level sync failed: ${message}`);
        logger.warn(`[AtlasSync] Subject grade-level sync failed: ${message}`);
      }

      // C2a: consume the classification contract. Only a recognized
      // subjectCatalogVersion applies fields; otherwise this is a no-op and the
      // version is surfaced to SyncHistory metadata by the coordinator.
      try {
        classificationSummary = await applyAtlasSubjectClassification(
          prisma,
          atlasSubjectsData,
          { schoolYear: schoolYearLabel },
        );
        logger.debug(
          `[AtlasSync] Subject classification: version=${classificationSummary.version ?? 'missing'}, ` +
            `applied=${classificationSummary.applied}, updated=${classificationSummary.updated}, ` +
            `needsReview=${classificationSummary.needsReview}`,
        );
      } catch (classificationErr: any) {
        errors.push(`Subject classification sync failed: ${classificationErr.message}`);
        logger.warn(`[AtlasSync] Subject classification ingest failed: ${classificationErr.message}`);
      }

      logger.debug(`[AtlasSync] Processed ${atlasSubjects.length} Atlas subjects, created ${subjectsCreated} new, rotation-updated ${rotationUpdated}`);
    } catch (err: any) {
      logger.warn(`[AtlasSync] Failed to fetch subjects from ATLAS: ${err.message}`);
    }


    const allSubjects = await prisma.subject.findMany();
    const subjectByCode = new Map(allSubjects.map(s => [s.code, s]));

    // 4.5 Batch-fix any bad subject names that slipped through previous syncs
    const subjectNameFixes: Array<{ id: string; name: string; displayName: string }> = [];
    for (const subj of allSubjects) {
      const fixedName = sanitizeSubjectName(subj.name, subj.code);
      if (fixedName !== subj.name) {
        subjectNameFixes.push({ id: subj.id, name: fixedName, displayName: computeDisplayName(subj.code, fixedName) });
        subj.name = fixedName;
      }
    }
    if (subjectNameFixes.length > 0) {
      try {
        await prisma.$transaction(
          subjectNameFixes.map(f => prisma.subject.update({ where: { id: f.id }, data: { name: f.name, displayName: f.displayName } }))
        );
        logger.debug(`[AtlasSync] Batch fixed ${subjectNameFixes.length} subject names`);
      } catch (err: any) {
        logger.warn(`[AtlasSync] Batch subject name fix failed: ${err.message}`);
      }
    }

    // 5. Fetch teaching loads via ATLAS Effective Annual Endpoint (ATLAS Contract)
    // Single call replaces per-faculty fetching. EMPTY state = valid, no fallback to prior years.
    const loads: Array<{
      smartTeacherId: string;
      subjectCode: string;
      sectionName: string;
      gradeLevel: GradeLevel;
      /** Raw ATLAS `coveredBy`; parsed by lib/atlasCover.ts. */
      coveredBy: unknown;
      /** Pass-through only (Phase 1A never acts on it). */
      role: string | null;
    }> = [];
    const desiredAssignmentPairs = new Set<string>();
    // ALL Atlas-matched teacher IDs (for stale-check scope â€” not just those with resolved loads)
    const allAtlasMatchedTeacherIds = Array.from(facultyIndex.byAtlasId.values());
    let effectiveLoadState: 'EMPTY' | 'POPULATED' | 'UNAVAILABLE' | 'REJECTED' = 'UNAVAILABLE';
    let effectiveAssignmentsCount = 0;

    // Build ATLAS subjectId â†’ code lookup from already-fetched atlasSubjects.
    // `isActive === false` means the subject was archived in ATLAS; its stale
    // teaching-load rows must not be treated as current ownership.
    const atlasSubjectIdToCode = new Map<number, string>();
    const inactiveAtlasSubjectIds = new Set<number>();
    try {
      const atlasSubjectsData = await atlasGet(`/subjects?schoolId=${ATLAS_SCHOOL_ID}`);
      const atlasSubjects: any[] = atlasSubjectsData.subjects ?? [];
      for (const s of atlasSubjects) {
        if (s.id && s.code) atlasSubjectIdToCode.set(Number(s.id), normalizeAtlasSubjectCode(s.code));
        if (s.id && s.isActive === false) inactiveAtlasSubjectIds.add(Number(s.id));
      }
    } catch { /* non-critical â€” will use ID as fallback */ }

    // 5.1 Fetch effective annual teaching load (single call, validated per contract)
    let effectiveResult = await fetchEffectiveTeachingLoad(atlasSchoolYearId);

    // Rollover self-heal: if the resolved year just went inactive, drop the cache,
    // re-resolve the now-active year once, and refetch. This keeps annual ATLAS
    // rollovers automatic even when /runtime/context is unavailable.
    if (effectiveResult.status === 'inactive') {
      invalidateAtlasSchoolYearCache();
      const reResolved = await resolveAtlasSchoolYear();
      if (reResolved.id !== atlasSchoolYearId) {
        logger.warn(
          `[AtlasSync] ATLAS school year ${atlasSchoolYearId} is no longer active â€” re-resolved to ${reResolved.id} (source=${reResolved.source})`,
        );
        atlasSchoolYearId = reResolved.id;
        atlasYearSource = reResolved.source;
        await assertYearAlignment(atlasSchoolYearId);
        effectiveResult = await fetchEffectiveTeachingLoad(atlasSchoolYearId);
      }
    }

    if (effectiveResult.status === 'ok') {
      const effectiveLoad = effectiveResult.data;
      // Cache the response for consumption by teacherSync and teacherDashboardComposer
      setCachedEffectiveTeachingLoad(ATLAS_SCHOOL_ID, atlasSchoolYearId, effectiveLoad);

      // Guardrail: ATLAS can publish EMPTY state together with a populated
      // assignment list (observed 2026-12-07 for SY 2026-2027: state=EMPTY with
      // 128 assignments). Acting on the flag alone mass-archives a full year.
      // The assignment list is the published ownership data, so it wins; state
      // and archive decisions are always derived from this resolution.
      const loadStateResolution = resolveEffectiveLoadState(
        effectiveLoad.source.state,
        effectiveLoad.assignments.length,
      );
      effectiveLoadState = loadStateResolution.state;
      effectiveAssignmentsCount = effectiveLoad.assignments.length;
      markTeachingLoadSuccess(
        loadStateResolution.state,
        atlasSchoolYearId,
        atlasYearSource,
        effectiveLoad.assignments.length,
      );

      if (loadStateResolution.contradictory) {
        const message =
          `ATLAS reported state=${loadStateResolution.rawState ?? 'UNKNOWN'} but published ` +
          `${effectiveLoad.assignments.length} assignment(s) ` +
          `(schoolYearId=${atlasSchoolYearId}, version=${effectiveLoad.source.version}). ` +
          'Treating the load as POPULATED; no assignments archived.';
        logger.error(`[AtlasSync] ${message}`);
        if (shouldLogCondition('atlas:empty-state-contradiction', 60 * 60_000)) {
          await createAuditLog(
            AuditAction.UPDATE,
            { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
            'ClassAssignment',
            'SYNC',
            message,
            undefined,
            AuditSeverity.CRITICAL,
          ).catch(() => {});
        }
      }

      logger.info(
        `[AtlasSync] Effective teaching load: state=${loadStateResolution.state}` +
        `${loadStateResolution.contradictory ? ` (ATLAS raw state=${loadStateResolution.rawState ?? 'UNKNOWN'})` : ''}, ` +
        `assignments=${effectiveLoad.assignments.length}, version=${effectiveLoad.source.version}`,
      );

      if (loadStateResolution.state === 'EMPTY') {
        // Contract: EMPTY is valid current-year truth. No fallback to prior years.
        // All current-year ClassAssignments for Atlas-matched teachers are stale.
        logger.info('[AtlasSync] Teaching load state is EMPTY â€” all current-year assignments for Atlas-matched teachers will be archived.');
      } else {
        // POPULATED: map effective assignments to SMART teacher loads
        let inactiveSubjectLoadRows = 0;
        let staleTeacherLoadRows = 0;
        const inactiveSubjectIdsInLoad = new Set<number>();
        for (const assignment of effectiveLoad.assignments) {
          const smartTeacherId = facultyIndex.byAtlasId.get(assignment.facultyId);
          if (!smartTeacherId) continue;
          if (staleTeacherIds.has(smartTeacherId)) {
            staleTeacherLoadRows++;
            continue;
          }

          const subjectId = Number(assignment.subjectId);
          if (inactiveAtlasSubjectIds.has(subjectId)) {
            inactiveSubjectLoadRows++;
            inactiveSubjectIdsInLoad.add(subjectId);
            continue;
          }

          const subjectCode = atlasSubjectIdToCode.get(subjectId)
            ?? normalizeAtlasSubjectCode(String(assignment.subjectId));
          const sectionId = Number(assignment.sectionId);
          if (!Number.isFinite(sectionId)) continue;

          const epSection = epSectionById.get(sectionId);
          if (!epSection?.name) {
            errors.push(`ATLAS sectionId=${sectionId} not found in EnrollPro sections`);
            continue;
          }
          const gradeLevel = mapGradeLevel(epSection.gradeLevel?.name ?? epSection.gradeLevelName ?? epSection.name);
          if (gradeLevel) {
            loads.push({
              smartTeacherId,
              subjectCode,
              sectionName: epSection.name,
              gradeLevel,
              coveredBy: assignment.coveredBy ?? null,
              role: assignment.role ?? null,
            });
          }
        }
        if (inactiveSubjectLoadRows > 0) {
          const codes = [...inactiveSubjectIdsInLoad]
            .map((id) => atlasSubjectIdToCode.get(id) ?? String(id))
            .sort();
          logger.warn(
            `[AtlasSync] Excluding ${inactiveSubjectLoadRows} teaching-load row(s) for archived ATLAS subject(s): ${codes.join(', ')}`,
          );
        }
        if (staleTeacherLoadRows > 0) {
          logger.warn(
            `[AtlasSync] Skipped ${staleTeacherLoadRows} teaching-load row(s) for ${staleTeacherIds.size} teacher(s) marked stale in ATLAS — classes preserved`,
          );
        }
      }
    } else if (effectiveResult.status === 'rejected') {
      // Contract: fail closed â€” keep prior scoped version, do not apply current ownership.
      errors.push(`ATLAS payload rejected: ${effectiveResult.reason}`);
      logger.warn(`[AtlasSync] Effective teaching load rejected: ${effectiveResult.reason}`);
      markTeachingLoadFailure('REJECTED', atlasSchoolYearId, atlasYearSource, effectiveResult.reason);
      await createAuditLog(
        AuditAction.UPDATE,
        { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
        'ClassAssignment',
        'SYNC',
        `ATLAS payload rejected â€” keeping prior version: ${effectiveResult.reason}`,
        undefined,
        AuditSeverity.WARNING,
      ).catch(() => {});
    } else if (effectiveResult.status === 'inactive') {
      // Fail closed: the requested year is no longer ATLAS's active year.
      const message = `ATLAS school year ${atlasSchoolYearId} is inactive â€” no ownership applied`;
      errors.push(message);
      logger.warn(`[AtlasSync] ${message} (source=${atlasYearSource})`);
      markTeachingLoadFailure('INACTIVE', atlasSchoolYearId, atlasYearSource, message);
    } else if (effectiveResult.status === 'missing') {
      // Fail closed: the requested year id does not exist in ATLAS (stale env pin).
      const message = `ATLAS school year ${atlasSchoolYearId} not found in ATLAS â€” check ATLAS_SCHOOL_YEAR_ID`;
      errors.push(message);
      logger.warn(`[AtlasSync] ${message} (source=${atlasYearSource})`);
      markTeachingLoadFailure('MISSING', atlasSchoolYearId, atlasYearSource, message);
    } else if (effectiveResult.status === 'auth') {
      // Contract: fail closed on 401/403; surface integration alert
      errors.push('ATLAS authentication failed (401/403) â€” token rejected or expired');
      logger.error('[AtlasSync] ATLAS auth failure â€” integration alert');
      markTeachingLoadFailure('AUTH', atlasSchoolYearId, atlasYearSource, 'ATLAS authentication failed (401/403)');
      await createAuditLog(
        AuditAction.UPDATE,
        { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
        'ClassAssignment',
        'SYNC',
        'ATLAS authentication failed (401/403) â€” token rejected or expired. No assignment changes applied.',
        undefined,
        AuditSeverity.CRITICAL,
      ).catch(() => {});
    } else {
      // unreachable
      const message = `Failed to fetch effective teaching load from ATLAS (schoolYearId=${atlasSchoolYearId}, source=${atlasYearSource})`;
      errors.push(message);
      logger.warn(`[AtlasSync] ${message}`);
      markTeachingLoadFailure('UNAVAILABLE', atlasSchoolYearId, atlasYearSource, message);
    }

    // Pre-resolve desired assignment pairs from effective loads (for stale-check)
    const allSectionsPre = await prisma.section.findMany({ where: { schoolYear: schoolYearLabel } });
    const sectionByKeyPre = new Map(allSectionsPre.map(s => [`${s.name.trim()}:${s.gradeLevel}`, s]));
    for (const load of loads) {
      const section = sectionByKeyPre.get(`${load.sectionName.trim()}:${load.gradeLevel}`);
      if (!section) continue;
      const smartSubjectCode = resolveSubjectCode(load.subjectCode, section.gradeLevel);
      const subject = subjectByCode.get(smartSubjectCode);
      if (subject && subject.retiredAt == null) {
        desiredAssignmentPairs.add(`${load.smartTeacherId}:${subject.id}:${section.id}`);
      }
    }

    // 5.3 ATLAS `departures[]` — explicit employment events.
    // ATLAS owns the fact (reason, effective date, per-class receiver). SMART owns
    // the consequences. SCHEDULED stores the date; ACTIVE applies it now. Nothing
    // is inferred from a teacher disappearing from the feed, and a malformed entry
    // is skipped rather than guessed.
    let parsedDepartures: ReturnType<typeof normalizeDepartures> | null = null;
    if (effectiveResult.status === 'ok') {
      parsedDepartures = normalizeDepartures((effectiveResult.data as any).departures);
      for (const skipped of parsedDepartures.skipped) {
        logger.warn(`[AtlasDeparture] skipped malformed entry: ${skipped}`);
      }

      for (const departure of parsedDepartures.normalized) {
        const smartTeacherId =
          (departure.atlasFacultyId != null ? facultyIndex.byAtlasId.get(departure.atlasFacultyId) : undefined) ??
          (departure.facultyExternalId ? facultyIndex.byExternalId.get(Number(departure.facultyExternalId)) : undefined);
        if (!smartTeacherId) {
          logger.warn(
            `[AtlasDeparture] no SMART teacher for ATLAS faculty ${departure.atlasFacultyId ?? departure.facultyExternalId} — not applied`,
          );
          continue;
        }

        const owner = await prisma.teacher.findUnique({
          where: { id: smartTeacherId },
          select: {
            employeeId: true,
            user: { select: { departureEffectiveAt: true, departureReason: true } },
          },
        });
        if (!owner) continue;
        if (owner.user.departureEffectiveAt) {
          logger.info(
            `[AtlasDeparture] ${owner.employeeId} already recorded (${owner.user.departureReason ?? 'OTHER'}) — left untouched`,
          );
          continue;
        }

        const teachingClasses = await prisma.classAssignment.findMany({
          where: { teacherId: smartTeacherId, schoolYear: schoolYearLabel, isActive: true },
          select: {
            id: true,
            subjectId: true,
            sectionId: true,
            subject: { select: { code: true } },
            section: { select: { name: true, gradeLevel: true } },
          },
        });

        let unresolvedSelectors = 0;
        const selectors: DepartureClassSelector[] = [];
        for (const entry of departure.classes) {
          const epSection = entry.sectionId != null ? epSectionById.get(entry.sectionId) : null;
          const sectionGradeLevel = epSection
            ? mapGradeLevel(epSection.gradeLevel?.name ?? epSection.gradeLevelName ?? epSection.name)
            : null;
          const section = epSection?.name && sectionGradeLevel
            ? sectionByKeyPre.get(`${String(epSection.name).trim()}:${sectionGradeLevel}`)
            : null;
          const atlasCode = entry.subjectId != null ? atlasSubjectIdToCode.get(entry.subjectId) : undefined;
          const effectiveGradeLevel = section?.gradeLevel ?? sectionGradeLevel;
          const subject = atlasCode && effectiveGradeLevel
            ? subjectByCode.get(resolveSubjectCode(atlasCode, effectiveGradeLevel))
            : undefined;

          // A field ATLAS named but SMART could not resolve must NOT broaden the
          // selector: that would hand over a whole section by mistake.
          if ((entry.subjectId != null && !subject) || (entry.sectionId != null && !section)) {
            unresolvedSelectors++;
            continue;
          }

          const mappedSuccessor =
            (entry.toFacultyId != null ? facultyIndex.byAtlasId.get(entry.toFacultyId) : undefined) ??
            (entry.toFacultyExternalId ? facultyIndex.byExternalId.get(Number(entry.toFacultyExternalId)) : undefined) ??
            null;

          selectors.push({
            subjectId: subject?.id ?? null,
            sectionId: section?.id ?? null,
            // A teacher cannot succeed themselves.
            successorTeacherId: mappedSuccessor === smartTeacherId ? null : mappedSuccessor,
          });
        }
        if (unresolvedSelectors > 0) {
          logger.warn(
            `[AtlasDeparture] ${owner.employeeId}: ${unresolvedSelectors} class selector(s) did not resolve to a SMART class; those classes will be archived without a successor`,
          );
        }
        if (unresolvedSelectors > 0) {
          logger.warn(
            `[AtlasDeparture] ${owner.employeeId}: ${unresolvedSelectors} class selector(s) did not resolve to a SMART class; those classes will be archived without a successor`,
          );
        }

        const successors = matchDepartureClasses(
          selectors,
          teachingClasses.map((row) => ({
            classAssignmentId: row.id,
            subjectId: row.subjectId,
            sectionId: row.sectionId,
          })),
        );

        try {
          const result = await recordDeparture({
            teacherId: smartTeacherId,
            effectiveDate: departure.effectiveDate,
            reason: departure.reason,
            state: departure.state,
            source: 'ATLAS',
            successors: successors.map((row) => ({
              classAssignmentId: row.classAssignmentId,
              successorTeacherId: row.successorTeacherId,
            })),
            actor: { id: 'atlas-sync', name: 'ATLAS' },
          });

          if (result.mode === 'applied') {
            departedTeacherIds.add(smartTeacherId);
            for (const row of successors) {
              if (row.successorTeacherId) {
                desiredAssignmentPairs.add(`${row.successorTeacherId}:${row.subjectId}:${row.sectionId}`);
              }
            }
          }

          logger.info(
            `[AtlasDeparture] ${owner.employeeId} ${departure.reason} on ${departure.effectiveDate.toISOString().slice(0, 10)} ` +
              `state=${departure.state} mode=${result.mode}: archived=${result.archived} ` +
              `assigned=${result.assigned} needsTeacher=${result.needsTeacher}`,
          );
        } catch (error: any) {
          logger.warn(`[AtlasDeparture] failed for ${owner.employeeId}: ${error.message}`);
          errors.push(`ATLAS departure failed for ${owner.employeeId}: ${error.message}`);
        }
      }
    }

    // 5.4 ATLAS Undo: departure gone AND ownership restored with the same teacher.
    // Absence from `departures[]` alone is never a reversal (handoff 2026-12-06).
    if (parsedDepartures && effectiveResult.status === 'ok' && parsedDepartures.skipped.length > 0) {
      logger.warn(
        '[AtlasSync] Departure reversal skipped this cycle — the departures payload had malformed entries',
      );
    }
    if (
      parsedDepartures &&
      effectiveResult.status === 'ok' &&
      effectiveLoadState === 'POPULATED' &&
      parsedDepartures.skipped.length === 0
    ) {
      const atlasDepartureTeacherIds = new Set<string>();
      for (const departure of parsedDepartures.normalized) {
        const id =
          (departure.atlasFacultyId != null ? facultyIndex.byAtlasId.get(departure.atlasFacultyId) : undefined) ??
          (departure.facultyExternalId ? facultyIndex.byExternalId.get(Number(departure.facultyExternalId)) : undefined);
        if (id) atlasDepartureTeacherIds.add(id);
      }

      const restoredOwnerIds = new Set(
        [...desiredAssignmentPairs].map((pair) => pair.split(':')[0]),
      );

      const atlasStatusBySmartTeacherId = new Map<string, string>();
      for (const faculty of atlasFaculty) {
        const smartId = facultyIndex.byAtlasId.get(Number(faculty.id));
        if (smartId) {
          atlasStatusBySmartTeacherId.set(smartId, String(faculty.serviceStatus ?? '').toUpperCase());
        }
      }

      const departureCandidates = await prisma.user.findMany({
        where: { role: 'TEACHER', departureEffectiveAt: { not: null } },
        select: {
          id: true,
          departureState: true,
          departureEffectiveAt: true,
          departureSource: true,
          teacher: { select: { id: true, employeeId: true } },
        },
      });

      for (const local of departureCandidates) {
        const teacherId = local.teacher?.id;
        if (!teacherId) continue;

        const shouldReactivate = shouldReactivateAtlasReversal({
          hasLocalDeparture: Boolean(local.departureEffectiveAt || local.departureState === 'ACTIVE'),
          departureSource: local.departureSource,
          isOwnerInLoad: restoredOwnerIds.has(teacherId),
          isInAtlasDepartures: atlasDepartureTeacherIds.has(teacherId),
          atlasServiceStatus: atlasStatusBySmartTeacherId.get(teacherId),
        });
        if (!shouldReactivate) continue;

        try {
          const result = await reactivateUserAfterRehire({
            userId: local.id,
            source: 'ATLAS',
            actor: { id: 'atlas-sync', name: 'ATLAS' },
          });
          if (result.reactivated) {
            departedTeacherIds.delete(teacherId);
            logger.info(
              `[AtlasSync] Departure reversal reactivated ${local.teacher?.employeeId ?? teacherId} — ` +
                `departure gone and ownership restored`,
            );
          }
        } catch (error: any) {
          errors.push(
            `ATLAS departure reversal failed for ${local.teacher?.employeeId ?? teacherId}: ${error.message}`,
          );
          logger.warn(
            `[AtlasSync] Departure reversal failed for ${local.teacher?.employeeId ?? teacherId}: ${error.message}`,
          );
        }
      }
    }

    // 6. Upsert loads from effective endpoint into ClassAssignment
    // Run BEFORE stale-check so desiredAssignmentPairs is fully populated
    // (includes pairs from newly-created subjects that weren't in subjectByCode at pre-resolve time).
    const allSections = allSectionsPre;
    const sectionByKey = sectionByKeyPre;

    let hgLoadsSkipped = 0;
    let retiredLoadsSkipped = 0;
    let departedLoadsSkipped = 0;
    // Cover state is applied after the ownership upserts, per resolved assignment.
    const coverEntries: CoverApplyEntry[] = [];

    // Idempotency guard: check if this POPULATED version was already applied
    const currentScope = `${ATLAS_SCHOOL_ID}:${atlasSchoolYearId}`;
    let skipUpserts = false;
    if (effectiveLoadState === 'POPULATED' && effectiveResult.status === 'ok') {
      try {
        const settingsRow = await prisma.systemSettings.findUnique({
          where: { id: 'main' },
          select: { atlasAppliedVersion: true, atlasAppliedScope: true },
        });
        if (
          settingsRow?.atlasAppliedVersion === effectiveResult.data.source.version &&
          settingsRow?.atlasAppliedScope === currentScope
        ) {
          skipUpserts = true;
          logger.info(
            `[AtlasSync] Version ${settingsRow.atlasAppliedVersion} already applied for scope ${currentScope} â€” skipping upserts (stale-check still runs)`,
          );
        }
      } catch { /* non-critical â€” proceed with upserts */ }
    }

    for (const load of loads) {
      // A departed teacher's ownership rows must never be recreated by the feed.
      if (departedTeacherIds.has(load.smartTeacherId)) {
        departedLoadsSkipped++;
        continue;
      }

      const section = sectionByKey.get(`${load.sectionName.trim()}:${load.gradeLevel}`);
      if (!section) continue;

      const smartSubjectCode = resolveSubjectCode(load.subjectCode, section.gradeLevel);
      if (smartSubjectCode.toUpperCase().startsWith('HG')) { hgLoadsSkipped++; continue; }

      let subject = subjectByCode.get(smartSubjectCode);

      if (!subject) {
        const autoName = resolveSubjectName(smartSubjectCode, section.gradeLevel);
        subject = await prisma.subject.upsert({
          where: { code: smartSubjectCode },
          update: {},
          create: { code: smartSubjectCode, name: autoName, displayName: computeDisplayName(smartSubjectCode, autoName), type: inferSubjectTypeFromCode(smartSubjectCode) },
        });
        subjectByCode.set(smartSubjectCode, subject);
        logger.debug(`[AtlasSync] Auto-created subject "${smartSubjectCode}" ("${autoName}")`);
      }

      if (subject.retiredAt != null) {
        // Keep any existing assignment untouched; never assign or reactivate a
        // retired subject. Stale-check also preserves these rows.
        retiredLoadsSkipped++;
        continue;
      }

      const desiredKey = `${load.smartTeacherId}:${subject.id}:${section.id}`;
      desiredAssignmentPairs.add(desiredKey);
      coverEntries.push({
        teacherId: load.smartTeacherId,
        subjectId: subject.id,
        sectionId: section.id,
        coveredBy: load.coveredBy,
      });

      if (!skipUpserts) {
        try {
          await ensureAtlasClassAssignment(prisma, {
            teacherId: load.smartTeacherId,
            subjectId: subject.id,
            sectionId: section.id,
            schoolYear: schoolYearLabel,
            subjectRetiredAt: subject.retiredAt,
            gradingProfileKey: subject.gradingProfileKey,
            departedTeacherIds,
          });
          created++;
        } catch (err: any) {
          logger.warn({ err: err.message, teacherId: load.smartTeacherId, subjectCode: load.subjectCode, sectionName: load.sectionName }, 'Class assignment upsert failed');
        }
      }
    }

    // 6.4 Temporary cover from ATLAS `coveredBy` (Phase 1A).
    // Runs even when the ownership version was already applied: a cover change
    // may arrive without an ownership change, and the comparison never writes
    // an identical payload (no updatedAt churn). Never archives, never touches
    // grades or locks.
    if (effectiveLoadState === 'POPULATED' && effectiveResult.status === 'ok' && coverEntries.length > 0) {
      try {
        await applyAtlasCovers(prisma, {
          schoolYear: schoolYearLabel,
          entries: coverEntries,
          atlasIdToTeacherId: facultyIndex.byAtlasId,
        });
        const periods = await syncCoverPeriods(prisma, {
          schoolYear: schoolYearLabel,
          entries: coverEntries,
          atlasIdToTeacherId: facultyIndex.byAtlasId,
        });
        if (periods.opened > 0 || periods.closed > 0) {
          logger.info(`[AtlasCover] cover periods opened=${periods.opened} closed=${periods.closed}`);
        }
      } catch (err: any) {
        logger.warn(`[AtlasCover] cover sync failed (non-fatal): ${err.message}`);
      }
    }

    // Persist applied version for idempotency (contract acceptance #3)
    if (effectiveLoadState === 'POPULATED' && effectiveResult.status === 'ok' && !skipUpserts) {
      try {
        await prisma.systemSettings.update({
          where: { id: 'main' },
          data: {
            atlasAppliedVersion: effectiveResult.data.source.version,
            atlasAppliedScope: currentScope,
            atlasAppliedAt: new Date(),
          },
        });
      } catch (err: any) {
        logger.warn(`[AtlasSync] Failed to persist applied version: ${err.message}`);
      }
    }

    // 6.5 Stale-check: archive assignments not in the effective load
    // Runs AFTER upserts so desiredAssignmentPairs includes all resolved loads.
    // Scope: ALL Atlas-matched teachers (not just those with resolved loads this cycle).
    // When effective load is EMPTY, archive ALL current-year assignments for Atlas-matched teachers.
    // When POPULATED, archive assignments not in the desired set.
    if (allAtlasMatchedTeacherIds.length > 0) {

      // EMPTY-load safety guard: require two consecutive EMPTY cycles
      let proceedWithArchive = true;

      // Defense in depth: the EMPTY branch is only valid when ATLAS actually
      // published zero assignments. A contradictory payload (state=EMPTY with
      // assignments) must never trigger the mass-archive even if the
      // normalization above is bypassed by a future code path.
      const isEmptyLoadTruth = effectiveLoadState === 'EMPTY' && effectiveAssignmentsCount === 0;
      if (effectiveLoadState === 'EMPTY' && !isEmptyLoadTruth) {
        proceedWithArchive = false;
        logger.error(
          `[AtlasSync] Blocked EMPTY-load archive: state=EMPTY with ${effectiveAssignmentsCount} assignment(s). No assignments archived.`,
        );
      }

      // Fail-closed POPULATED guard (incident 2026-09-10): if ATLAS reported a
      // load but we could not resolve it against EnrollPro sections, the desired
      // set is untrustworthy â€” never archive based on it.
      if (effectiveLoadState === 'POPULATED') {
        const confidence = computeResolutionConfidence({
          state: effectiveLoadState,
          resolvedCount: loads.length,
          totalAssignments: effectiveAssignmentsCount,
          epSectionsAvailable: epSectionById.size > 0,
        });
        if (!confidence.confident) {
          proceedWithArchive = false;
          logger.warn(
            `[AtlasSync] Archive skipped â€” EnrollPro sections unresolvable (fail-closed). ` +
            `coverage=${(confidence.coverage * 100).toFixed(1)}% resolved=${loads.length}/${effectiveAssignmentsCount} epSections=${epSectionById.size}`,
          );
          if (shouldLogCondition('atlas:stale-check-skip', 60 * 60_000)) {
            await createAuditLog(
              AuditAction.UPDATE,
              { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
              'ClassAssignment',
              'SYNC',
              `Atlas stale-check skipped (fail-closed): ATLAS load=${effectiveAssignmentsCount} rows but only ${loads.length} resolved to EnrollPro sections (coverage ${(confidence.coverage * 100).toFixed(1)}%, EP sections=${epSectionById.size}). No assignments archived.`,
              undefined,
              AuditSeverity.WARNING,
            ).catch(() => {});
          }
        }
      }

      if (isEmptyLoadTruth) {
        const settingsRow = await prisma.systemSettings.findUnique({
          where: { id: 'main' },
          select: { atlasEmptyLoadSeenAt: true },
        });
        const seenAt = settingsRow?.atlasEmptyLoadSeenAt;
        const now = new Date();
        if (!seenAt) {
          // First EMPTY observation â€” defer archiving
          await prisma.systemSettings.update({
            where: { id: 'main' },
            data: { atlasEmptyLoadSeenAt: now },
          });
          logger.warn('[AtlasSync] EMPTY teaching load â€” first observation; archiving deferred until confirmed on next cycle.');
          await createAuditLog(
            AuditAction.UPDATE,
            { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
            'SystemSettings',
            'SYNC',
            'Atlas reports EMPTY teaching load â€” first observation; archiving deferred until confirmed on next cycle.',
            undefined,
            AuditSeverity.WARNING,
          ).catch(() => {});
          proceedWithArchive = false;
        } else if (now.getTime() - seenAt.getTime() < 20 * 60 * 1000) {
          // Same cycle (within 20 min) â€” defer
          logger.warn('[AtlasSync] EMPTY load seen again but within 20 min of first observation â€” deferring.');
          proceedWithArchive = false;
        } else {
          // Second consecutive EMPTY â€” proceed, then clear flag
          logger.info('[AtlasSync] EMPTY load confirmed on second cycle â€” proceeding with mass-archive.');
          await prisma.systemSettings.update({
            where: { id: 'main' },
            data: { atlasEmptyLoadSeenAt: null },
          });
        }
      } else if (effectiveLoadState === 'POPULATED') {
        // POPULATED clears the EMPTY flag
        await prisma.systemSettings.update({
          where: { id: 'main' },
          data: { atlasEmptyLoadSeenAt: null },
        }).catch(() => {});
      }

      // Build subjectId:sectionId â†’ teacherId map from desired pairs for reassignment detection
      const desiredSubjectSectionToTeacher = new Map<string, string>();
      for (const pair of desiredAssignmentPairs) {
        const [tid, sid, secId] = pair.split(':');
        const ssKey = `${sid}:${secId}`;
        if (!desiredSubjectSectionToTeacher.has(ssKey)) {
          desiredSubjectSectionToTeacher.set(ssKey, tid);
        }
      }

      const currentAssignments = await prisma.classAssignment.findMany({
        where: {
          teacherId: { in: allAtlasMatchedTeacherIds },
          schoolYear: schoolYearLabel,
        },
        select: {
          id: true,
          teacherId: true,
          subjectId: true,
          sectionId: true,
          isActive: true,
          source: true,
          subject: { select: { retiredAt: true } },
        },
      });

      const archiveIds: string[] = [];
      const reactivateIds: string[] = [];
      let preservedMissingCount = 0;
      // Map: assignmentId â†’ { isReassignment, successorTeacherId }
      const archiveMeta = new Map<string, { isReassignment: boolean; successorTeacherId: string | null }>();

      for (const assignment of currentAssignments) {
        // Retired subjects keep their existing assignments: never archive or
        // reactivate them here (retirement is a catalog fact, not ownership).
        if (assignment.subject.retiredAt != null) {
          preservedMissingCount++;
          continue;
        }

        // Missing from feed is not a departure: preserve classes for teachers
        // ATLAS marks stale until a complete feed returns (contract 2026-12-05).
        if (staleTeacherIds.has(assignment.teacherId)) {
          preservedMissingCount++;
          continue;
        }

        // A departure is an explicit event: the feed neither reactivates the
        // departed owner's class nor overwrites the TEACHER_DEPARTED archive.
        if (departedTeacherIds.has(assignment.teacherId)) {
          preservedMissingCount++;
          continue;
        }

        // MANUAL assignments are protected from Atlas stale-check
        if (assignment.source === 'MANUAL') {
          preservedMissingCount++;
          continue;
        }

        const key = `${assignment.teacherId}:${assignment.subjectId}:${assignment.sectionId}`;
        const shouldBeActive = desiredAssignmentPairs.has(key);

        if (shouldBeActive) {
          // Assignment is in the effective load â€” reactivate if it was archived
          if (!assignment.isActive) {
            reactivateIds.push(assignment.id);
          }
        } else {
          // Assignment is NOT in the effective load â€” stale
          if (!proceedWithArchive) continue;

          // Check for reassignment: same subject+section under a different teacher
          const ssKey = `${assignment.subjectId}:${assignment.sectionId}`;
          const successorTeacherId = desiredSubjectSectionToTeacher.get(ssKey) ?? null;
          const isReassignment = successorTeacherId !== null && successorTeacherId !== assignment.teacherId;

          if (isEmptyLoadTruth) {
            archiveIds.push(assignment.id);
            archiveMeta.set(assignment.id, { isReassignment, successorTeacherId });
          } else if (effectiveLoadState === 'POPULATED' && assignment.isActive) {
            archiveIds.push(assignment.id);
            archiveMeta.set(assignment.id, { isReassignment, successorTeacherId });
          } else {
            preservedMissingCount++;
          }
        }
      }

      // Ratio circuit breaker (POPULATED only): if the stale-check wants to
      // archive a large fraction of current assignments, treat the source data
      // as untrustworthy and abort. EMPTY is handled by its two-cycle guard.
      if (
        effectiveLoadState === 'POPULATED' &&
        archiveIds.length > 0 &&
        exceedsRatio(archiveIds.length, currentAssignments.length, MAX_ARCHIVE_RATIO)
      ) {
        const ratio = archiveIds.length / currentAssignments.length;
        logger.warn(
          `[AtlasSync] Archive aborted â€” ratio circuit breaker: ${archiveIds.length}/${currentAssignments.length} ` +
          `(${(ratio * 100).toFixed(1)}% > ${(MAX_ARCHIVE_RATIO * 100).toFixed(0)}%)`,
        );
        await createAuditLog(
          AuditAction.UPDATE,
          { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
          'ClassAssignment',
          'SYNC',
          `Atlas stale-check aborted by ratio circuit breaker: ${archiveIds.length} of ${currentAssignments.length} assignments (${(ratio * 100).toFixed(1)}%) exceeded the ${(MAX_ARCHIVE_RATIO * 100).toFixed(0)}% threshold. No assignments archived.`,
          undefined,
          AuditSeverity.CRITICAL,
        ).catch(() => {});
        archiveIds.length = 0;
        archiveMeta.clear();
      }

      // Soft-archive ALL stale assignments (no more hard deletes)
      let softArchivedCount = 0;
      if (archiveIds.length > 0) {
        try {
          const withGradeCounts = await prisma.classAssignment.findMany({
            where: { id: { in: archiveIds } },
            select: { id: true, _count: { select: { grades: true } } },
          });
          const gradesMap = new Map(withGradeCounts.map(c => [c.id, c._count.grades]));

          for (const aid of archiveIds) {
            const meta = archiveMeta.get(aid);
            const hasGrades = (gradesMap.get(aid) ?? 0) > 0;
            let reason: string;
            let successorTid: string | null = null;

            if (meta?.isReassignment) {
              reason = 'ATLAS_REASSIGNED';
              successorTid = meta.successorTeacherId;
            } else if (hasGrades) {
              reason = 'ATLAS_STALE_WITH_GRADES';
            } else {
              reason = 'ATLAS_STALE_NO_GRADES';
            }

            await prisma.classAssignment.update({
              where: { id: aid },
              data: {
                isActive: false,
                archivedAt: new Date(),
                archivedReason: reason,
                successorTeacherId: successorTid,
              },
            });
          }
          softArchivedCount = archiveIds.length;

          // Alert admins via audit log with human-readable details
          try {
            const archivedAssignments = await prisma.classAssignment.findMany({
              where: { id: { in: archiveIds } },
              select: {
                id: true,
                archivedReason: true,
                subject: { select: { name: true, code: true } },
                section: { select: { name: true, gradeLevel: true } },
                teacher: { select: { user: { select: { firstName: true, lastName: true } } } },
              },
            });
            const details = archivedAssignments.map(a =>
              `${a.subject.name} (${a.section.name}) â€” ${a.teacher.user.firstName} ${a.teacher.user.lastName} [${a.archivedReason}]`
            ).join('; ');
            await createAuditLog(
              AuditAction.UPDATE,
              { id: null, role: 'SYSTEM', firstName: 'Atlas', lastName: 'Sync' },
              'ClassAssignment',
              'SYNC',
              `Atlas sync archived ${archiveIds.length} stale assignment(s): ${details}`,
              undefined,
              AuditSeverity.WARNING,
              undefined,
              { assignmentIds: archiveIds, schoolYear: schoolYearLabel, effectiveLoadState },
            );
          } catch (auditErr: any) {
            logger.warn(`[AtlasSync] Audit log for soft-archive failed (non-fatal): ${auditErr.message}`);
          }

          console.log(
            `[AtlasSync] Soft-archived ${softArchivedCount} stale ClassAssignment(s) ` +
            `(effectiveLoadState=${effectiveLoadState}, schoolYear=${schoolYearLabel})`,
          );
        } catch (err: any) {
          logger.warn(`[AtlasSync] Batch archive failed: ${err.message}`);
        }
      }

      // Batch reactivation â€” also clear successorTeacherId on reactivation
      if (reactivateIds.length > 0) {
        try {
          await prisma.classAssignment.updateMany({
            where: { id: { in: reactivateIds } },
            data: { isActive: true, archivedAt: null, archivedReason: null, successorTeacherId: null },
          });
        } catch (err: any) {
          logger.warn(`[AtlasSync] Batch reactivation failed: ${err.message}`);
        }
      }

      if (archiveIds.length > 0 || reactivateIds.length > 0 || preservedMissingCount > 0) {
        console.log(
          `[AtlasSync] Stale-check: softArchived=${softArchivedCount}, reactivated=${reactivateIds.length}, preserved=${preservedMissingCount}.`,
        );
      }
    }

    // 6.7 AIMS course link follows the class across a teacher reassignment.
    // The departure path moves it inside recordDeparture; this covers an
    // ordinary (non-departure) ATLAS reassignment.
    try {
      await migrateAimsCourseLinksForReassignedClasses(schoolYearLabel);
    } catch (err: any) {
      errors.push(`AIMS link migration failed: ${err.message}`);
      logger.warn(`[AtlasSync] AIMS link migration failed: ${err.message}`);
    }

    // 5.2 + 6.6 ATLAS term-aware published schedule (contract pin 70a51608):
    // explicit per-term fetch + ScheduleEntry persistence + companion contract
    // state (AtlasCrosswalk, revisionMarker change detection, specialEvents).
    const scheduleOutcome = await syncAtlasPublishedSchedule({
      schoolYearLabel,
      atlasSchoolYearId,
      facultyIndex,
      epSectionById,
      sectionByKey,
      subjectByCode,
      prefetchedActivePayload,
    });
    errors.push(...scheduleOutcome.errors);

    // 7. Sync section advisers from ATLAS /faculty/advisers
    try {
      const advisersData = await atlasGet(`/faculty/advisers?schoolId=${ATLAS_SCHOOL_ID}&schoolYearId=${atlasSchoolYearId}`);
      const atlasAdvisers: any[] = advisersData.advisers ?? [];
      const facultyEmailById = new Map<number, string>(atlasFaculty.map(f => [f.id, (f.contactInfo ?? '').toLowerCase()]));
      const emailToTeacherIdForAdviser = new Map<string, string>();
      const teacherUsers = await prisma.user.findMany({ where: { role: 'TEACHER' }, include: { teacher: { select: { id: true } } } });
      for (const u of teacherUsers) {
        if (u.teacher?.id && u.email) emailToTeacherIdForAdviser.set(u.email.toLowerCase(), u.teacher.id);
      }
      const sectionsByName = new Map(allSections.map(s => [s.name, s]));
      const sectionsByEnrollproId = new Map(
        allSections
          .filter((s) => s.enrollproSectionId != null)
          .map((s) => [s.enrollproSectionId as number, s]),
      );
      let advisersByStableId = 0;
      let advisersByName = 0;
      let advisersUnmatched = 0;
      for (const adviser of atlasAdvisers) {
        const email = facultyEmailById.get(adviser.id) ?? '';
        const tid =
          facultyIndex.byAtlasId.get(Number(adviser.id)) ??
          emailToTeacherIdForAdviser.get(email);
        const advisedSectionId = Number(adviser.advisedSectionId);
        const resolved = resolveAdviserSection({
          advisedSectionId,
          advisedSectionName: adviser.advisedSectionName,
          byEnrollproId: sectionsByEnrollproId,
          byName: sectionsByName,
        });
        const sec = resolved.section;
        if (resolved.match === 'id') advisersByStableId++;
        else if (resolved.match === 'name') advisersByName++;
        else advisersUnmatched++;
        if (tid && sec && !departedTeacherIds.has(tid)) {
          // EnrollPro owns the advisory assignment (see adviserInheritance.ts).
          // ATLAS may only fill a gap — overwriting here makes the advisory
          // flip between the two systems on every sync cycle.
          if (sec.adviserId === null) {
            await prisma.section.update({ where: { id: sec.id }, data: { adviserId: tid } });
            await syncAdvisoryWorkloadEntry({ teacherId: tid, sectionId: sec.id, schoolYear: schoolYearLabel });
          } else if (sec.adviserId !== tid) {
            logger.warn(
              `[AtlasSync] Advisory disagreement for "${sec.name}": SMART/EnrollPro=${sec.adviserId}, ATLAS=${tid} — keeping EnrollPro's assignment`,
            );
          }
        }
      }
      logger.debug(
        `[AtlasSync] Advisers synced: ${atlasAdvisers.length} from ATLAS ` +
          `(stableId=${advisersByStableId}, nameFallback=${advisersByName}, unmatched=${advisersUnmatched})`,
      );
    } catch (advErr: any) {
      logger.warn('[AtlasSync] Adviser sync failed:', advErr.message);
    }

    if (hgLoadsSkipped > 0) logger.info(`[AtlasSync] Skipped ${hgLoadsSkipped} Homeroom Guidance loads (HG is a location, not a subject)`);
    if (retiredLoadsSkipped > 0) logger.info(`[AtlasSync] Skipped ${retiredLoadsSkipped} load row(s) for retired subjects (existing assignments preserved)`);
    if (departedLoadsSkipped > 0) logger.info(`[AtlasSync] Skipped ${departedLoadsSkipped} load row(s) for departed teachers (departure is explicit)`);
    // Applied = resolved ownership pairs present in SMART for the current year.
    // `created` only counts upserts this cycle and is 0 on idempotent re-runs,
    // which would wrongly read as "nothing applied" in the health panel.
    teachingLoadHealth = {
      ...teachingLoadHealth,
      assignmentsApplied: effectiveLoadState === 'POPULATED' ? loads.length : 0,
    };
    lastSyncResult = { matched, created, deleted, teachersWithLoads, errors, classification: classificationSummary };
    lastSyncAt = new Date();
    logger.debug(`[AtlasSync] âœ” Done: matched=${matched}, created=${created}, deleted=${deleted}, teachers=${teachersWithLoads}, errors=${errors.length}`);
  } catch (err: any) {
    console.error('[AtlasSync] âœ— Sync failed:', err.message);
    errors.push(err.message);
    lastSyncResult = { matched, created, deleted, teachersWithLoads, errors, classification: classificationSummary };
  } finally {
    syncRunning = false;
  }

  return lastSyncResult;
}

export function getSyncStatus() {
  return {
    running: syncRunning,
    lastSyncAt: lastSyncAt?.toISOString() ?? null,
    result: lastSyncResult,
    teachingLoad: getAtlasTeachingLoadHealth(),
    schedule: getAtlasScheduleSyncState(),
  };
}

// NOTE: Scheduling is now handled by syncCoordinator.ts.
// Call runAtlasSync() directly; do not add a scheduler here.



