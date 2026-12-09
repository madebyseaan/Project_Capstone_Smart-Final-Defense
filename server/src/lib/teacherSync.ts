/**
 * teacherSync.ts
 *
 * Per-teacher real-time data sync triggered on login or background refresh.
 * Pulls advisory + student data from EnrollPro and teaching load from Atlas.
 *
 * Data flow (read-only from external systems):
 *   EnrollPro → advisory section + section students → SMART Students / Enrollments
 *   Atlas     → faculty-assignments (subject + section) → SMART ClassAssignments
 *   EnrollPro → teaching section students → SMART Students / Enrollments
 *
 * SMART only writes to its own smart_db. Never writes to EnrollPro or Atlas.
 * See DATA_ALIGNMENT.md for full field mapping documentation.
 */

import { prisma } from './prisma';
import { logger } from './logger';
import { isExternalDown } from './externalState';
import {
  findEnrollProTeacherByEmployeeId,
  findIntegrationV1FacultyByEmployeeId,
  getAllIntegrationV1SectionLearners,
} from './enrollproClient';
import {
  getCachedEnrollProTeachers,
  getCachedIntegrationV1Sections,
  getCachedSchoolYear,
  getCachedAtlasFaculty,
  setCachedAtlasFaculty,
  getCachedEffectiveTeachingLoad,
} from './syncCache';
import { syncAdvisoryWorkloadEntry } from './workload';
import type { GradeLevel } from '@prisma/client';
import {
  mapGradeLevel,
  resolveSubjectCode,
  normalizeSubjectLabel,
} from './atlasUtils';
import { atlasGet, ATLAS_SCHOOL_ID, resolveAtlasSchoolYear, DEFAULT_ATLAS_SCHOOL_YEAR_ID, invalidateAtlasSchoolYearCache, ATLAS_REQUEST_TIMEOUT_MS, ATLAS_REQUEST_RETRIES } from './sync/httpClient';
import { alignAtlasYearWithRuntime } from './atlasYearAlignment';
import { upsertLearner, dropStaleEnrollments, upsertSection } from './sync/utils';
import { resolveEffectiveLoadState } from './sync/effectiveLoadState';

import { getActiveSchoolYearLabel } from './schoolYearResolver';
import { isOfficiallyEnrolled } from './transfereeValidation';
import { maskId, maskEmail } from './redact';
import { getEnrollProSchoolYearId } from '../config/schoolEnv';
const DEFAULT_ENROLLPRO_SCHOOL_YEAR_ID = getEnrollProSchoolYearId();

// ---------------------------------------------------------------------------
// Section-roster enrollment filter
// ---------------------------------------------------------------------------
// EnrollPro's section roster includes learners whose enrollment application is
// still pending (PENDING_CONFIRMATION). SMART only mirrors OFFICIALLY_ENROLLED
// learners — the same rule the year-level integration feed applies. Without
// this filter, a teacher login materializes pending applications from the next
// school year as enrolled students (post-rollover phantom rosters).
function isOfficiallyEnrolledRosterRow(rec: any): boolean {
  const status =
    rec?.status ??
    rec?.enrollmentStatus ??
    rec?.learner?.status ??
    rec?.learner?.enrollmentStatus;
  // Legacy payloads may omit status; keep them (the main sync still validates).
  if (status == null || String(status).trim() === '') return true;
  return isOfficiallyEnrolled(status);
}

async function getAllOfficiallyEnrolledSectionLearners(sectionId: number): Promise<any[]> {
  const rows = await getAllIntegrationV1SectionLearners(sectionId);
  const enrolled = rows.filter(isOfficiallyEnrolledRosterRow);
  if (enrolled.length !== rows.length) {
    logger.debug(
      `[TeacherSync] Section ${sectionId}: skipped ${rows.length - enrolled.length} not-yet-enrolled roster row(s)`,
    );
  }
  return enrolled;
}

// ---------------------------------------------------------------------------
// Upsert a learner (student + enrollment) into SMART
// ---------------------------------------------------------------------------
// Main per-teacher sync
// ---------------------------------------------------------------------------

export interface TeacherSyncResult {
  employeeId: string;
  advisorySection: string | null;
  studentsFound: number;
  studentsUpserted: number;
  classAssignmentsCreated: number;
  classAssignmentsFromAtlas: number;
  errors: string[];
}

/**
 * RL-10a: a resolved school-year label is a real, non-placeholder string.
 * Per-teacher sync must fail closed instead of writing rows under a placeholder.
 */
export function isResolvedSchoolYearLabel(label: string | null | undefined): label is string {
  if (!label) return false;
  const trimmed = label.trim();
  if (!trimmed) return false;
  const lowered = trimmed.toLowerCase();
  return lowered !== 'loading...' && lowered !== 'loading' && lowered !== 'unknown' && lowered !== '(unknown)';
}

/**
 * Syncs a single teacher's data from EnrollPro + Atlas.
 * Call this after teacher login — does not block the response.
 *
 * @param smartTeacherId  SMART DB teacher.id (cuid)
 * @param employeeId      DepEd employee ID string (e.g. "3179586")
 * @param email           Teacher's email (used to match Atlas faculty)
 */
export async function syncTeacherOnLogin(
  smartTeacherId: string,
  employeeId: string,
  email: string,
): Promise<TeacherSyncResult> {
  const result: TeacherSyncResult = {
    employeeId,
    advisorySection: 'none',
    studentsFound: 0,
    studentsUpserted: 0,
    classAssignmentsCreated: 0,
    classAssignmentsFromAtlas: 0,
    errors: [],
  };

  // ── 1. Resolve sync school year ────────────────────────────────────────
  // Source of truth is SMART system setting (currentSchoolYear), then we
  // resolve the matching EnrollPro schoolYearId from /school-years.
  // If lookup fails, fall back to EnrollPro active SY, then static defaults.
  let schoolYearId = DEFAULT_ENROLLPRO_SCHOOL_YEAR_ID;
  let schoolYearLabel = 'loading...'; // will be set by resolver below
  try {
    const settings = await prisma.systemSettings.findUnique({ where: { id: 'main' } });
    const preferredLabel = settings?.currentSchoolYear ?? await getActiveSchoolYearLabel();
    const resolvedSY = await getCachedSchoolYear(preferredLabel);
    schoolYearId = resolvedSY.id;
    schoolYearLabel = resolvedSY.yearLabel;
    logger.debug(
      `[TeacherSync] Using school year ${schoolYearLabel} (id=${schoolYearId}) from ${resolvedSY.source}`,
    );
  } catch {
    logger.warn('[TeacherSync] Could not resolve school year from EnrollPro, using defaults');
  }

  // RL-10a: never write sections/enrollments/assignments under a placeholder
  // label. If the year could not be resolved, abort this sync instead.
  if (!isResolvedSchoolYearLabel(schoolYearLabel)) {
    result.errors.push('School year could not be resolved — teacher sync aborted (fail-closed)');
    logger.error(
      '[TeacherSync] School year unresolved — aborting sync instead of writing under a placeholder label',
    );
    return result;
  }

  // Resolve Atlas school year dynamically (runtime/context → env fallback)
  let atlasSchoolYearId = DEFAULT_ATLAS_SCHOOL_YEAR_ID;
  let atlasYearSource = 'env-fallback';
  try {
    const resolvedAtlasSY = await resolveAtlasSchoolYear(undefined, { retries: ATLAS_REQUEST_RETRIES, timeoutMs: ATLAS_REQUEST_TIMEOUT_MS });
    atlasSchoolYearId = resolvedAtlasSY.id;
    atlasYearSource = resolvedAtlasSY.source;
    logger.debug(`[TeacherSync] Using Atlas SY id=${atlasSchoolYearId} (source=${atlasYearSource})`);
  } catch {
    logger.warn('[TeacherSync] Could not resolve Atlas school year, using env default');
  }

  // Fail closed if ATLAS and EnrollPro disagree on the active year. This mirrors
  // the global sync guard and prevents a warm old-year load cache from being
  // written under the new-year label.
  let atlasYearAligned = false;
  try {
    const atlasYearAlignment = await alignAtlasYearWithRuntime(
      { id: atlasSchoolYearId, source: atlasYearSource },
      schoolYearId,
    );
    if (atlasYearAlignment.aligned) {
      atlasYearAligned = true;
      atlasSchoolYearId = atlasYearAlignment.year.id;
      atlasYearSource = atlasYearAlignment.year.source;
    } else {
      const failed = atlasYearAlignment.year ?? { id: atlasSchoolYearId, source: atlasYearSource };
      result.errors.push(
        `ATLAS active year ${failed.id} != EnrollPro active year ${schoolYearId} - teaching load not applied`,
      );
      logger.warn(
        `[TeacherSync] ATLAS year mismatch (ATLAS ${failed.id}, EnrollPro ${schoolYearId}) - ` +
        `skipping ATLAS teaching load (fail-closed)`,
      );
    }
  } catch (alignmentErr: any) {
    result.errors.push('ATLAS year alignment check failed - teaching load not applied');
    logger.warn(
      `[TeacherSync] ATLAS year alignment check failed: ${alignmentErr.message} - ` +
      `skipping ATLAS teaching load (fail-closed)`,
    );
  }

  // epTeacherId is the EnrollPro integer teacherId — used to match Atlas externalId
  let epTeacherId: number | null = null;
  let advisorySectionSmartId: string | null = null;
  let advisorySectionGradeLevel: GradeLevel | null = null;

  const resolveAdvisoryFromSections = async (): Promise<boolean> => {
    // FORCE fresh fetch on login to ensure absolute real-time section mappings
    const teachers = await getCachedEnrollProTeachers(true);
    const teacherRecord = teachers.find((t) => String(t.employeeId ?? '').trim() === String(employeeId).trim());
    if (!teacherRecord) {
      return false;
    }

    epTeacherId = Number((teacherRecord as any).teacherId ?? teacherRecord.id);
    const sections = await getCachedIntegrationV1Sections(schoolYearId, true);
    const mySections = sections
      .filter((s: any) =>
        String(s?.advisingTeacher?.employeeId ?? s?.adviser?.employeeId ?? '').trim() === String(employeeId).trim() ||
        Number(s?.advisingTeacher?.id ?? s?.adviser?.id) === Number(epTeacherId)
      );

    if (mySections.length === 0) {
      return false;
    }

    // Process all sections assigned to this teacher in EnrollPro
    // Aggregate learners into the primary SMART section (keyed by name)
    const totalLearners: any[] = [];
    
    for (const mySection of mySections) {
      const gradeLevel = mapGradeLevel(mySection.gradeLevel?.name ?? mySection.gradeLevelName ?? mySection.name);
      if (!gradeLevel) {
        result.errors.push(`Could not determine grade level for advisory section "${mySection.name}"`);
        continue;
      }

      if (!result.advisorySection) result.advisorySection = mySection.name;
      
      const section = await upsertSection(
        mySection.name,
        gradeLevel,
        schoolYearLabel,
        smartTeacherId,
        Number(mySection.id),
      );
      advisorySectionSmartId = section.id;
      advisorySectionGradeLevel = gradeLevel;

      const learners = await getAllOfficiallyEnrolledSectionLearners(Number(mySection.id));
      totalLearners.push(...learners);
      logger.debug(`[TeacherSync] Advisory "${mySection.name}" (EP id=${mySection.id}): ${learners.length} learners`);

      for (const rec of learners) {
        const learner = rec.learner ?? rec;
        try {
          const ok = await upsertLearner(learner, section.id, schoolYearLabel);
          if (ok) result.studentsUpserted++;
        } catch (err: any) {
          result.errors.push(`Advisory LRN ${learner?.lrn}: ${err.message}`);
        }
      }
    }

    result.studentsFound = totalLearners.length;

    // Drop students who are no longer in EnrollPro for this section (aggregated check)
    if (advisorySectionSmartId) {
      try {
        const dropped = await dropStaleEnrollments(advisorySectionSmartId, schoolYearLabel, totalLearners);
        if (dropped > 0) logger.debug(`[TeacherSync] Dropped ${dropped} stale enrollment(s) for "${result.advisorySection}"`);
      } catch (err: any) {
        result.errors.push(`Stale enrollment cleanup: ${err.message}`);
      }
    }

    return true;
  };

  // ── 2. EnrollPro: Get teacher record + advisory section ─────────────────
  try {
    const sectionsSynced = await resolveAdvisoryFromSections();

    if (!sectionsSynced) {
      const epFaculty = await findIntegrationV1FacultyByEmployeeId(employeeId, schoolYearId);

      if (epFaculty) {
        // Store EnrollPro teacherId — used to match Atlas faculty via externalId
        epTeacherId = epFaculty.teacherId;

        if (epFaculty.isClassAdviser && epFaculty.advisorySectionId && epFaculty.advisorySectionName) {
          // Prefer explicit grade level field; fall back to parsing section name
          const gradeLevelRaw =
            epFaculty.advisorySectionGradeLevelName ?? epFaculty.advisorySectionName;
          const gradeLevel = mapGradeLevel(gradeLevelRaw);
          result.advisorySection = epFaculty.advisorySectionName;

          logger.debug(`[TeacherSync] Advisory: ${epFaculty.advisorySectionName} gl=${gradeLevel ?? 'unknown'}`);

          if (gradeLevel) {
            // Upsert the section in SMART and mark this teacher as adviser
            const section = await upsertSection(
              epFaculty.advisorySectionName,
              gradeLevel,
              schoolYearLabel,
              smartTeacherId,
              epFaculty.advisorySectionId,
            );
            advisorySectionSmartId = section.id;
            advisorySectionGradeLevel = gradeLevel;

            const learners = await getAllOfficiallyEnrolledSectionLearners(epFaculty.advisorySectionId);
            result.studentsFound = learners.length;
            logger.debug(`[TeacherSync] Advisory "${section.name}": ${learners.length} learners`);

            for (const rec of learners) {
              const learner = rec.learner ?? rec;
              try {
                const ok = await upsertLearner(learner, section.id, schoolYearLabel);
                if (ok) result.studentsUpserted++;
              } catch (err: any) {
                result.errors.push(`Advisory LRN ${learner?.lrn}: ${err.message}`);
              }
            }

            // Drop students who are no longer in EnrollPro for this section.
            try {
              const dropped = await dropStaleEnrollments(section.id, schoolYearLabel, learners);
              if (dropped > 0) logger.debug(`[TeacherSync] Dropped ${dropped} stale enrollment(s) for "${section.name}"`);
            } catch (err: any) {
              result.errors.push(`Stale enrollment cleanup: ${err.message}`);
            }
          } else {
            result.errors.push(`Could not determine grade level for "${epFaculty.advisorySectionName}"`);
          }
        } else {
          logger.debug(`[TeacherSync] No advisory for employeeId=${maskId(employeeId)}`);
          result.errors.push('EnrollPro faculty record has no advisory assignment for current school year');
        }
      } else {
        logger.debug(`[TeacherSync] Teacher not found in EnrollPro faculty feed for employeeId=${maskId(employeeId)}`);
        result.errors.push('Teacher not found in EnrollPro integration faculty feed for current school year');
      }
    }

    // Fallback path: some EnrollPro deployments may miss teachers in
    // /integration/v1/faculty but still provide advisory in /integration/v1/sections.
    // If we still don't have an advisory after faculty lookup, use teacherId + sections feed.
    if (!advisorySectionSmartId) {
      const epTeacher = await findEnrollProTeacherByEmployeeId(employeeId);
      if (epTeacher?.id) {
        if (epTeacherId == null) {
          epTeacherId = Number(epTeacher.id);
        }

        const sections = await getCachedIntegrationV1Sections(schoolYearId);
        const mySections = sections
          .filter((s: any) => Number(s?.advisingTeacher?.id) === Number(epTeacher.id));

        if (mySections.length > 0) {
          const totalLearners: any[] = [];
          
          for (const mySection of mySections) {
            const gradeLevel =
              mapGradeLevel(mySection.gradeLevel?.name ?? mySection.gradeLevelName ?? mySection.name);

            if (gradeLevel) {
              if (!result.advisorySection) result.advisorySection = mySection.name;

              const section = await upsertSection(
                mySection.name,
                gradeLevel,
                schoolYearLabel,
                smartTeacherId,
                Number(mySection.id),
              );
              advisorySectionSmartId = section.id;
              advisorySectionGradeLevel = gradeLevel;

              const learners = await getAllOfficiallyEnrolledSectionLearners(Number(mySection.id));
              totalLearners.push(...learners);
              console.log(
                `[TeacherSync] Advisory fallback via sections: ${mySection.name} ` +
                `(EP sectionId=${mySection.id}) learners=${learners.length}`,
              );

              for (const rec of learners) {
                const learner = rec.learner ?? rec;
                try {
                  const ok = await upsertLearner(learner, section.id, schoolYearLabel);
                  if (ok) result.studentsUpserted++;
                } catch (err: any) {
                  result.errors.push(`Advisory fallback LRN ${learner?.lrn}: ${err.message}`);
                }
              }
            }
          }
          
          result.studentsFound = totalLearners.length;

          // Drop students who are no longer in EnrollPro (aggregated check)
          if (advisorySectionSmartId) {
            try {
              const dropped = await dropStaleEnrollments(advisorySectionSmartId, schoolYearLabel, totalLearners);
              if (dropped > 0) logger.debug(`[TeacherSync] Dropped ${dropped} stale enrollment(s) for "${result.advisorySection}" (fallback)`);
            } catch (err: any) {
              result.errors.push(`Stale enrollment cleanup fallback: ${err.message}`);
            }
          }
        } else {
          logger.debug(`[TeacherSync] Advisory fallback: no section found for EP teacherId=${epTeacher.id}`);
          result.errors.push('EnrollPro sections feed has no advisory section mapped to this teacher for current school year');
        }
      } else {
        logger.debug(`[TeacherSync] Advisory fallback: no EnrollPro teacher record for employeeId=${maskId(employeeId)}`);
        result.errors.push('Teacher not found in EnrollPro teachers endpoint by employee ID');
      }
    }
  } catch (err: any) {
    result.errors.push(`EnrollPro advisory sync failed: ${err.message}`);
    logger.error(`[TeacherSync] EnrollPro error: ${err.message}`);
  }

  // Keep adviser assignment in SMART aligned with current EnrollPro state.
  // A teacher should have at most one advisory section per school year.
  // IMPORTANT: Only clear OTHER advisory links if we positively confirmed a NEW one.
  // Never clear advisory links when EnrollPro lookup simply failed — that would
  // destroy ATLAS-sourced advisory assignments (set by runAtlasSync) on every login.
  try {
    if (advisorySectionSmartId) {
      // We confirmed a new advisory — clear any stale duplicates for this teacher+year.
      await prisma.section.updateMany({
        where: {
          adviserId: smartTeacherId,
          schoolYear: schoolYearLabel,
          id: { not: advisorySectionSmartId },
        } as any,
        data: { adviserId: null },
      });
    } else {
      // No advisory found in EnrollPro. Do NOT clear existing links — EnrollPro may not
      // have this teacher yet (enrollment opens June 1), or the employee ID lookup may
      // have failed due to a format mismatch. The global runAtlasSync() is the
      // authoritative cleanup mechanism for stale advisory links.
      console.log(
        `[TeacherSync] Advisory not found in EnrollPro for employeeId=${maskId(employeeId)}. ` +
        `Preserving any existing advisory links set by AtlasSync.`,
      );
    }
  } catch (err: any) {
    result.errors.push(`Advisory cleanup failed: ${err.message}`);
    logger.error(`[TeacherSync] Advisory cleanup error: ${err.message}`);
  }

  // ── 3. Atlas: Get teaching load (subject + section assignments) ─────────
  try {
    if (!process.env.ATLAS_SYSTEM_TOKEN) throw new Error('ATLAS_SYSTEM_TOKEN not set');

// Use cached Atlas faculty list if available (populated by background sync)
        // Fall back to a live fetch on cache miss so login always works.
        let atlasFaculty: any[] = getCachedAtlasFaculty() ?? [];
        if (atlasFaculty.length === 0) {
          const facultyData = await atlasGet(`/faculty?schoolId=${ATLAS_SCHOOL_ID}&includeStale=true`, ATLAS_REQUEST_RETRIES, ATLAS_REQUEST_TIMEOUT_MS);
          atlasFaculty = facultyData?.faculty ?? [];
          if (atlasFaculty.length > 0) setCachedAtlasFaculty(atlasFaculty);
        }

    // Identity resolution policy:
    // 1) Match direct employeeId (e.g. "1000018") - strongest cross-system link
    // 2) Exact Atlas contactInfo / email match to user email
    // 3) Match externalId against EnrollPro teacher ID
    // 4) Exact name match
    const cleanEmpId = String(employeeId || '').trim();
    const atlasByEmpId = cleanEmpId
      ? atlasFaculty.find((f) => String(f.employeeId ?? '').trim() === cleanEmpId)
      : undefined;
    const atlasByEmail = atlasFaculty.find(
      (f) => (f.contactInfo ?? '').toLowerCase() === email.toLowerCase() ||
             (f.email ?? '').toLowerCase() === email.toLowerCase(),
    );
    const atlasByExternalId = epTeacherId != null
      ? atlasFaculty.find((f) => Number(f.externalId) === Number(epTeacherId))
      : undefined;

    const atlasMember = atlasByEmpId ?? atlasByEmail ?? atlasByExternalId;

    if (atlasByEmpId) {
      logger.debug(`[TeacherSync] Atlas: matched via employeeId=${maskId(employeeId)} -> atlas.id=${atlasByEmpId.id}`);
    } else if (atlasByEmail) {
      logger.debug(`[TeacherSync] Atlas: matched via email id=${atlasByEmail.id}`);
    } else if (atlasByExternalId) {
      logger.debug(`[TeacherSync] Atlas: matched via externalId=${epTeacherId} -> atlas.id=${atlasByExternalId.id}`);
    }

    if (!atlasYearAligned) {
      logger.warn('[TeacherSync] ATLAS teaching load skipped - year mismatch (fail-closed)');
    } else if (!atlasMember) {
      logger.debug(`[TeacherSync] Atlas: no faculty match for employeeId=${maskId(employeeId)} email=${maskEmail(email)}`);
    } else {
      logger.debug(`[TeacherSync] Atlas: matched faculty id=${atlasMember.id}`);

      // Read from cached effective teaching load (populated by background atlasSync).
      // This is the ATLAS contract-compliant source. EMPTY = valid, no cross-year fallback.
      let effectiveLoad = getCachedEffectiveTeachingLoad(ATLAS_SCHOOL_ID, atlasSchoolYearId) ?? undefined;
      if (!effectiveLoad) {
        // Cache miss — background sync hasn't run yet for this year. Fetch live with validation.
        const { fetchEffectiveTeachingLoad } = await import('./sync/httpClient');
        let loadResult = await fetchEffectiveTeachingLoad(atlasSchoolYearId, { retries: ATLAS_REQUEST_RETRIES, timeoutMs: ATLAS_REQUEST_TIMEOUT_MS });

        // Rollover self-heal: re-resolve once if the year just went inactive.
        if (loadResult.status === 'inactive') {
          invalidateAtlasSchoolYearCache();
          const reResolved = await resolveAtlasSchoolYear(undefined, { retries: ATLAS_REQUEST_RETRIES, timeoutMs: ATLAS_REQUEST_TIMEOUT_MS });
          if (reResolved.id !== atlasSchoolYearId) {
            logger.warn(
              `[TeacherSync] ATLAS school year ${atlasSchoolYearId} inactive — re-resolved to ${reResolved.id} (source=${reResolved.source})`,
            );
            atlasSchoolYearId = reResolved.id;
            loadResult = await fetchEffectiveTeachingLoad(atlasSchoolYearId, { retries: ATLAS_REQUEST_RETRIES, timeoutMs: ATLAS_REQUEST_TIMEOUT_MS });
          }
        }

        if (loadResult.status === 'ok') {
          effectiveLoad = loadResult.data;
        } else {
          logger.warn(`[TeacherSync] Effective load fetch: ${loadResult.status} — no live data applied`);
          if (loadResult.status === 'rejected') {
            result.errors.push(`ATLAS payload rejected: ${loadResult.reason}`);
          } else if (loadResult.status === 'auth') {
            result.errors.push('ATLAS authentication failed');
          } else if (loadResult.status === 'inactive') {
            result.errors.push(`ATLAS school year ${atlasSchoolYearId} is inactive`);
          } else if (loadResult.status === 'missing') {
            result.errors.push(`ATLAS school year ${atlasSchoolYearId} not found`);
          }
        }
      }

      // Same state rule as the global ATLAS sync: a payload that reports EMPTY
      // but carries assignments is treated as POPULATED. Without this, login
      // sync and the global sync disagree about the same payload and a bad
      // ATLAS state flag silently empties the section's subject list.
      const loadStateResolution = resolveEffectiveLoadState(
        effectiveLoad?.source?.state,
        effectiveLoad?.assignments?.length ?? 0,
      );
      if (loadStateResolution.contradictory) {
        logger.warn(
          `[TeacherSync] ATLAS reported state=${loadStateResolution.rawState ?? 'UNKNOWN'} with ` +
          `${loadStateResolution.assignmentCount} assignment(s) - treating as POPULATED`,
        );
      }

      const effectiveAssignments = loadStateResolution.state === 'POPULATED'
        ? effectiveLoad?.assignments ?? []
        : [];
      const effectiveFaculty = effectiveAssignments.filter(
        (a: any) => Number(a.facultyId) === Number(atlasMember.id),
      );

      // Build ATLAS subjectId → code lookup for mapping effective assignments.
      // Archived ATLAS subjects (`isActive === false`) are not current ownership
      // and must not be re-created here after the global stale-check archives them.
      const atlasSubjectIdToCode = new Map<number, string>();
      const inactiveAtlasSubjectIds = new Set<number>();
      try {
        const atlasSubjectsData = await atlasGet(`/subjects?schoolId=${ATLAS_SCHOOL_ID}`);
        const atlasSubjs: any[] = atlasSubjectsData.subjects ?? [];
        for (const s of atlasSubjs) {
          if (s.id && s.code) atlasSubjectIdToCode.set(Number(s.id), (s.code ?? '').trim().toUpperCase());
          if (s.id && s.isActive === false) inactiveAtlasSubjectIds.add(Number(s.id));
        }
      } catch { /* non-critical */ }

      const inactiveSubjectFaculty = effectiveFaculty.filter(
        (a: any) => inactiveAtlasSubjectIds.has(Number(a.subjectId)),
      );
      if (inactiveSubjectFaculty.length > 0) {
        logger.warn(`[TeacherSync] Ignoring ${inactiveSubjectFaculty.length} archived-subject assignment(s) from ATLAS load`);
      }

      const flatAssignments: any[] = effectiveFaculty
        .filter((a: any) => !inactiveAtlasSubjectIds.has(Number(a.subjectId)))
        .map((a: any) => ({
          subjectCode: atlasSubjectIdToCode.get(Number(a.subjectId)) ?? String(a.subjectId),
          sectionId: a.sectionId,
        }));

      const desiredAssignmentPairs = new Set<string>();
      const rememberDesiredAssignment = (subjectId: string, sectionId: string) => {
        desiredAssignmentPairs.add(`${subjectId}:${sectionId}`);
      };

      // ATLAS Annual Contract: ownership comes ONLY from the effective annual snapshot.
      // Published schedule is timetable truth (dates/times/rooms) — NOT ownership truth.
      // Do NOT create ClassAssignments from published schedule entries.
      if (flatAssignments.length > 0) {
        logger.debug(`[TeacherSync] Atlas effective load: ${flatAssignments.length} subject-section assignments`);
        result.classAssignmentsFromAtlas = flatAssignments.length;

        // Trust Gate: Group by subject to detect broad over-assignment in flat payload
        const flatBySubject = new Map<string, number>();
        for (const a of flatAssignments) {
          const code = normalizeSubjectLabel(a?.subjectCode ?? a?.subject?.code);
          if (code) flatBySubject.set(code, (flatBySubject.get(code) || 0) + 1);
        }

        // Scoped EnrollPro sections only — unscoped fallback removed per contract
        const epSectionsF = await getCachedIntegrationV1Sections(schoolYearId);
        const epSectionByIdF = new Map<number, any>(epSectionsF.map((s: any) => [Number(s.id), s]));
        const allSubjectsF = await prisma.subject.findMany();
        const subjectByCodeF = new Map(allSubjectsF.map((s) => [s.code, s]));
        const allSectionsF = await prisma.section.findMany({ where: { schoolYear: schoolYearLabel } });
        const sectionByKeyF = new Map(allSectionsF.map((s) => [`${s.name.trim()}:${s.gradeLevel}`, s]));

        for (const assignment of flatAssignments) {
          const atlasCode = normalizeSubjectLabel(assignment?.subjectCode ?? assignment?.subject?.code);
          const sectionId = Number(assignment?.sectionId);
          if (!atlasCode || !Number.isFinite(sectionId)) continue;

          // Trust Gate: Cap to advisory if broad
          const MAX_SANE_SECTIONS = 10;
          if ((flatBySubject.get(atlasCode) || 0) > MAX_SANE_SECTIONS) {
            const epSection = epSectionByIdF.get(sectionId);
            const advisoryName = result.advisorySection;
            if (advisoryName && epSection?.name === advisoryName) {
              logger.debug(`[TeacherSync] Broad flat assignment for ${atlasCode} capped to advisory "${advisoryName}"`);
            } else {
              // Skip if not advisory and too broad
              continue;
            }
          }

          const epSection = epSectionByIdF.get(sectionId);
          if (!epSection) {
            // Contract: quarantine unresolvable rows, never guess
            logger.warn(
              `[TeacherSync] System ID Mismatch: ATLAS assignment sectionId=${sectionId} not found in scoped EnrollPro sections — quarantined`,
            );
            result.errors.push(`System ID Mismatch: ATLAS sectionId=${sectionId} not found in scoped EnrollPro sections — quarantined`);
            continue;
          }

          const gradeLevel = mapGradeLevel(epSection.gradeLevel?.name ?? epSection.gradeLevelName ?? epSection.name);
          if (!gradeLevel) {
            logger.debug(`[TeacherSync] Assignments: cannot map grade level for "${epSection.name}"`);
            continue;
          }

          let section = sectionByKeyF.get(`${epSection.name?.trim()}:${gradeLevel}`);
          if (!section) {
            section = await upsertSection(epSection.name, gradeLevel, schoolYearLabel, undefined, Number(epSection.id));
            if (section) sectionByKeyF.set(`${epSection.name?.trim()}:${gradeLevel}`, section);
          }
          if (!section) continue;

          const smartCode = resolveSubjectCode(atlasCode, gradeLevel);
          const subject = subjectByCodeF.get(smartCode) ?? subjectByCodeF.get(atlasCode);
          if (!subject) {
            console.warn(
              `[TeacherSync] MISSING SUBJECT MAPPING: Atlas code "${atlasCode}" ` +
              `(resolved "${smartCode}") for section "${epSection.name}" grade=${gradeLevel}. ` +
              `Skipping — add this subject to SMART to enable this assignment.`,
            );
            result.errors.push(`MISSING SUBJECT MAPPING: Atlas code "${atlasCode}" (resolved "${smartCode}") — add to SMART subjects`);
            continue;
          }

          if (subject.code.toUpperCase().startsWith('HG')) { continue; }
          const teachingMinutes = null;
          rememberDesiredAssignment(subject.id, section.id);

          try {
            await (prisma.classAssignment as any).upsert({
              where: { teacherId_subjectId_sectionId_schoolYear: { teacherId: smartTeacherId, subjectId: subject.id, sectionId: section.id, schoolYear: schoolYearLabel } },
              update: { teachingMinutes, isActive: true, archivedAt: null, archivedReason: null, successorTeacherId: null },
              create: { teacherId: smartTeacherId, subjectId: subject.id, sectionId: section.id, schoolYear: schoolYearLabel, teachingMinutes, isActive: true },
            });
            result.classAssignmentsCreated++;
          } catch { /* concurrent duplicate */ }
        }
      } else {
        logger.debug(`[TeacherSync] Atlas: no effective load assignments for this teacher`);
      }

      // IMPORTANT DATA-SAFETY POLICY:
      // Teacher login sync still never deactivates class assignments (per-teacher Atlas
      // responses are partial). Active-year reconciliation is owned by the prune engine
      // + global Atlas sync stale-check.
      if (desiredAssignmentPairs.size === 0) {
        console.log(
          `[TeacherSync] Skip stale class-assignment checks for teacherId=${smartTeacherId}: ` +
          `no concrete Atlas pairs resolved in this cycle.`,
        );
      } else {
        console.log(
          `[TeacherSync] Preserved existing assignments for teacherId=${smartTeacherId}; ` +
          `stale archival is disabled in teacher-level sync (global Atlas sync handles this).`,
        );
      }

      // ── 3.5 ATLAS advisory fallback ──────────────────────────────────────
      // If EnrollPro did not yield an advisory section (ID mismatch, enrollment not
      // open yet, teacher missing from EnrollPro), check ATLAS /faculty/advisers.
      // ATLAS is authoritative for advisory assignments and must not be ignored.
      if (!advisorySectionSmartId) {
        try {
          const advisersData = await atlasGet(
            `/faculty/advisers?schoolId=${ATLAS_SCHOOL_ID}&schoolYearId=${atlasSchoolYearId}`,
          );
          const atlasAdvisers: any[] = advisersData?.advisers ?? advisersData?.data ?? [];
          const thisAdviser = atlasAdvisers.find(
            (a: any) => String(a.facultyId ?? a.teacherId ?? '') === String(atlasMember!.id),
          );

          if (thisAdviser) {
            const sectionName: string = thisAdviser.sectionName ?? thisAdviser.advisorySectionName ?? '';
            const gradeLevelRaw: string = thisAdviser.gradeLevelName ?? thisAdviser.sectionName ?? '';
            const gradeLevel = mapGradeLevel(gradeLevelRaw);

            if (sectionName && gradeLevel) {
              console.log(
                `[TeacherSync] Advisory found via ATLAS /faculty/advisers: ` +
                `"${sectionName}" gl=${gradeLevel}`,
              );
              const section = await upsertSection(sectionName, gradeLevel, schoolYearLabel, smartTeacherId);
              advisorySectionSmartId = section.id;
              advisorySectionGradeLevel = gradeLevel;
              result.advisorySection = sectionName;

              // Try to fetch students from EnrollPro for this section by name match
              const epSectionsForAdvisory = await getCachedIntegrationV1Sections(schoolYearId);
              const matchingEpSection = epSectionsForAdvisory.find(
                (s: any) => s.name?.trim() === sectionName.trim(),
              );
              if (matchingEpSection) {
                const learners = await getAllOfficiallyEnrolledSectionLearners(Number(matchingEpSection.id));
                result.studentsFound = learners.length;
                console.log(
                  `[TeacherSync] ATLAS advisory "${sectionName}": ${learners.length} learners from EnrollPro`,
                );
                for (const rec of learners) {
                  const learner = rec.learner ?? rec;
                  try {
                    const ok = await upsertLearner(learner, section.id, schoolYearLabel);
                    if (ok) result.studentsUpserted++;
                  } catch (err: any) {
                    result.errors.push(`ATLAS advisory LRN ${learner?.lrn}: ${err.message}`);
                  }
                }
              } else {
                console.log(
                  `[TeacherSync] ATLAS advisory "${sectionName}" not found in EnrollPro sections ` +
                  `(enrollment may not be open yet, or section name mismatch)`,
                );
              }
            } else {
              console.log(
                `[TeacherSync] ATLAS adviser record has no usable section/grade for ` +
                `atlasMember.id=${atlasMember!.id}`,
              );
            }
          } else {
            console.log(
              `[TeacherSync] ATLAS /faculty/advisers: no advisory assigned for ` +
              `atlasMember.id=${atlasMember!.id}`,
            );
          }
        } catch (advErr: any) {
          logger.warn(`[TeacherSync] ATLAS advisers fallback error: ${advErr.message}`);
        }
      }

      if (advisorySectionSmartId) {
        await syncAdvisoryWorkloadEntry({
          teacherId: smartTeacherId,
          sectionId: advisorySectionSmartId,
          schoolYear: schoolYearLabel,
        });
      }
    }
  } catch (err: any) {
    result.errors.push(`Atlas sync failed: ${err.message}`);
    logger.error(`[TeacherSync] Atlas error: ${err.message}`);
  }

  // ── 4. EnrollPro: Sync students in teaching sections ───────────────────
  // Advisory sync (step 2) covers only the section the teacher advises.
  // Teachers may also teach in other sections — pull their students too.
  try {
    // Get all unique sections this teacher teaches
    const teachingAssignments = await prisma.classAssignment.findMany({
      where: { teacherId: smartTeacherId, schoolYear: schoolYearLabel },
      include: { section: true },
      distinct: ['sectionId'],
    });

    if (teachingAssignments.length > 0) {
      const epSections = await getCachedIntegrationV1Sections(schoolYearId);
      // Group EnrollPro sections by composite key (NAME:GRADE) to handle data split across multiple IDs.
      const epSectionsByKey = new Map<string, any[]>();
      for (const s of epSections) {
        const gradeLevel = mapGradeLevel(s.gradeLevel?.name ?? s.gradeLevelName ?? s.name);
        if (!gradeLevel) continue;
        const key = `${s.name?.trim()}:${gradeLevel}`;
        const list = epSectionsByKey.get(key) ?? [];
        list.push(s);
        epSectionsByKey.set(key, list);
      }

      // Cache roster lookups per EP sectionId to avoid repeated network calls.
      const rosterCache = new Map<number, any[]>();

      const getRoster = async (sectionId: number): Promise<any[]> => {
        if (rosterCache.has(sectionId)) return rosterCache.get(sectionId) ?? [];
        const learners = await getAllOfficiallyEnrolledSectionLearners(sectionId);
        rosterCache.set(sectionId, learners);
        return learners;
      };

      for (const assignment of teachingAssignments) {
        if (isExternalDown('enrollpro')) {
          logger.warn('[TeacherSync] EnrollPro marked down — aborting teaching-section roster sync (DB fallback).');
          break;
        }
        const smartSection = assignment.section;

        // Skip advisory section — already synced in step 2
        if (result.advisorySection && smartSection.name === result.advisorySection) continue;

        const compositeKey = `${smartSection.name.trim()}:${smartSection.gradeLevel}`;
        const candidates = epSectionsByKey.get(compositeKey) ?? [];
        if (candidates.length === 0) {
          logger.debug(`[TeacherSync] Teaching section "${smartSection.name}" (${smartSection.gradeLevel}) not found in EnrollPro`);
          continue;
        }

        // Aggregate learners from ALL sections with this name and grade in EnrollPro.
        const allLearnersForSection: any[] = [];
        let epSectionIdsUsed: number[] = [];

        for (const candidate of candidates) {
          const roster = await getRoster(Number(candidate.id));
          if (roster.length > 0) {
            allLearnersForSection.push(...roster);
            epSectionIdsUsed.push(Number(candidate.id));
          }
        }

        if (allLearnersForSection.length === 0 && candidates[0]) {
           // Fallback if roster fetch yielded 0 (e.g. enrollment not open yet)
           epSectionIdsUsed = [Number(candidates[0].id)];
        }

        console.log(
          `[TeacherSync] Teaching "${smartSection.name}" (${smartSection.gradeLevel}) (EP ids=[${epSectionIdsUsed.join(', ')}]): ` +
          `${allLearnersForSection.length} learners aggregated`,
        );

        for (const rec of allLearnersForSection) {
          const learner = rec.learner ?? rec;
          try {
            await upsertLearner(learner, smartSection.id, schoolYearLabel);
          } catch (err: any) {
            result.errors.push(`Teaching LRN ${learner?.lrn}: ${err.message}`);
          }
        }

        // --- HARDENING: Drop stale enrollments for this teaching section ---
        // This keeps the count accurate if students moved out of this section in EnrollPro.
        try {
          const dropped = await dropStaleEnrollments(smartSection.id, schoolYearLabel, allLearnersForSection);
          if (dropped > 0) {
            logger.debug(`[TeacherSync] Dropped ${dropped} stale enrollment(s) for teaching section "${smartSection.name}"`);
          }
        } catch (err: any) {
          result.errors.push(`Teaching section cleanup "${smartSection.name}": ${err.message}`);
        }
      }
    }
  } catch (err: any) {
    result.errors.push(`Teaching sections sync failed: ${err.message}`);
    logger.error(`[TeacherSync] Teaching sections error: ${err.message}`);
  }

  // ── 5. Advisory class assignments: ATLAS authority only ─────────────────────
  // UNIVERSAL POLICY: ATLAS is the Master of Subjects.
  // EnrollPro is the Master of People (students) only — never subjects.
  // buildSubjectCodeFromEnrollProLabel is DISABLED. No EnrollPro label inference.
  //
  // If ATLAS has assigned subjects to this advisory section they were already
  // created in Step 3. No action needed here.
  //
  // If ATLAS has no assignments yet for this advisory section, we log a note
  // but do NOT fall back to guessing from EnrollPro subject labels.
  try {
    if (advisorySectionSmartId && advisorySectionGradeLevel && result.studentsFound > 0) {

      const atlasAssignmentCount = await prisma.classAssignment.count({
        where: {
          teacherId: smartTeacherId,
          sectionId: advisorySectionSmartId,
          schoolYear: schoolYearLabel,
        },
      });

      if (atlasAssignmentCount > 0) {
        console.log(
          `[TeacherSync] Advisory section confirmed: ${atlasAssignmentCount} ATLAS assignment(s) present. ` +
          `EnrollPro label inference permanently disabled.`,
        );
      } else {
        // ATLAS has no assignments yet for this advisory section.
        // Under universal policy we do NOT fall back to EnrollPro labels.
        console.log(
          `[TeacherSync] Advisory section "${result.advisorySection}" has no ATLAS assignments yet. ` +
          `Waiting for ATLAS data — EnrollPro label inference is permanently disabled.`,
        );
        result.errors.push(
          `Advisory section "${result.advisorySection}" has no ATLAS assignment data yet. ` +
          `Ensure ATLAS has a published schedule for this teacher.`,
        );
      }
    }
  } catch (err: any) {
    result.errors.push(`Advisory assignment sync failed: ${err.message}`);
    logger.error(`[TeacherSync] Advisory assignment error: ${err.message}`);
  }

  console.log(
    `[TeacherSync] Done for ${employeeId}: ` +
    `advisory=${result.advisorySection ?? 'none'}, ` +
    `students=${result.studentsUpserted}/${result.studentsFound}, ` +
    `assignments=${result.classAssignmentsCreated} (Atlas had ${result.classAssignmentsFromAtlas}), ` +
    `errors=${result.errors.length}`,
  );

  return result;
}
