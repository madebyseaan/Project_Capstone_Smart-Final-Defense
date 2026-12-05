/**
 * enrollproSync.ts
 *
 * Syncs student and section data from EnrollPro into SMART's local DB.
 * Runs on server start and every N minutes (default 30).
 * Also manually triggerable via POST /api/admin/enrollpro-sync/run
 *
 * What it syncs:
 *  - Sections (with adviserId from EnrollPro integration v1 faculty advisory info)
 *  - Students (Student model, keyed by LRN)
 *  - Enrollments (Enrollment model, linking student ↔ section)
 *
 * Data sources — ALL NO-AUTH integration v1 endpoints:
 *  - Active SY:     GET /integration/v1/school-year
 *  - Faculty:       GET /integration/v1/faculty  (has advisorySectionId/Name directly)
 *  - Sections:      GET /integration/v1/sections (has advisingTeacher embedded)
 *  - Learners:      GET /integration/v1/learners (paginated, all enrolled)
 *
 * Read-only from EnrollPro. Only writes to SMART's smart_db.
 */

import {
  getAllIntegrationV1Sections,
  getAllIntegrationV1Learners,
  getEnrollProTeachers,
  getEnrollProSectionStudents,
  getEnrollProEosySections,
  getEnrollProEosySectionRecords,
  resolveEnrollProSchoolYear,
} from './enrollproClient';
import { ensureSchoolYearFromEnrollPro } from './schoolYearResolver';
import { prisma } from './prisma';
import { logger } from './logger';
import { resolveSyncPassword } from './syncPassword';
import bcrypt from 'bcryptjs';
import { type GradeLevel, AuditAction, AuditSeverity, type Prisma } from '@prisma/client';
import { broadcastSyncStatus } from './sseManager';
import { syncAdvisoryWorkloadEntry } from './workload';
import { resolveAdviserInheritance } from './adviserInheritance';
import { snapshotForDb, createProfileSnapshot } from './studentSnapshot';
import { createAuditLog } from './audit';
import { shouldLogCondition } from './auditThrottle';
import { isConfidentData, exceedsRatio, MAX_DEACTIVATION_RATIO } from './syncGuard';
import { carryForwardRemedialCyclesForStudents } from './remedial';
import { recordDeparture, type DepartureReason } from './departure';
import { isValidLrn, normalizeLrn, isOfficiallyEnrolled, mapGradeLevelToEnum, sanitizeSf9EligibilityStatus, sanitizeConditionalSubjectCodes, sanitizeOptionalBoolean, sanitizeOptionalNumber, sanitizeOptionalText, type Sf9EligibilityStatusValue } from './transfereeValidation';
import { normalizeProgramCode } from './programCode';
import { createHash } from 'crypto';

// ---------------------------------------------------------------------------
// Grade level mapping
// ---------------------------------------------------------------------------
function mapGradeLevel(name: string | null | undefined): GradeLevel | null {
  const n = (name ?? '').toLowerCase();
  if (n.includes('10')) return 'GRADE_10';
  if (n.includes('7'))  return 'GRADE_7';
  if (n.includes('8'))  return 'GRADE_8';
  if (n.includes('9'))  return 'GRADE_9';
  return null;
}

// ---------------------------------------------------------------------------
// EnrollPro status classification
// EnrollPro uses several variants (TRANSFERRED_OUT, TRANSFERRED_OUT_TO_ALS,
// DROPPED_OUT, OFFICIALLY_ENROLLED, GRADUATED, COMPLETED, ...). Classify by keyword so no variant
// is silently skipped. TRANSFERRED_IN means the learner is enrolled HERE.
// Returns null for statuses we should ignore entirely.
// ---------------------------------------------------------------------------
function mapEpEnrollmentStatus(raw: string | null | undefined): 'ENROLLED' | 'DROPPED' | 'TRANSFERRED' | 'GRADUATED' | null {
  const s = String(raw ?? '').toUpperCase().trim().replace(/[\s-]+/g, '_');
  if (!s) return null;
  if (s.includes('TRANSFER')) {
    return s.includes('_IN') || s.startsWith('TRANSFERRED_IN') ? 'ENROLLED' : 'TRANSFERRED';
  }
  if (s.includes('DROP')) return 'DROPPED';
  if (s.includes('GRADUAT') || s.includes('COMPLETED')) return 'GRADUATED';
  if (s.includes('ENROLL') || s === 'SECTIONED') return 'ENROLLED';
  return null;
}

// ---------------------------------------------------------------------------
// Change detection — hash the fields we care about for a student record.
// Returns a short SHA-256 hex prefix (16 chars) — good enough for drift detection.
// ---------------------------------------------------------------------------
function hashStudentFields(data: {
  firstName: string;
  lastName: string;
  middleName: string | null;
  gender: string | null;
  birthDate: Date | null;
  address: string | null;
  guardianName: string | null;
  suffix?: string | null;
  guardianContact?: string | null;
  religion?: string | null;
  motherTongue?: string | null;
  barangay?: string | null;
  city?: string | null;
  province?: string | null;
  fatherName?: string | null;
  fatherContact?: string | null;
  motherName?: string | null;
  motherContact?: string | null;
}): string {
  const raw = `${data.firstName}|${data.lastName}|${data.middleName ?? ''}|${data.gender ?? ''}|${data.birthDate?.toISOString() ?? ''}|${data.address ?? ''}|${data.guardianName ?? ''}|${data.suffix ?? ''}|${data.guardianContact ?? ''}|${data.religion ?? ''}|${data.motherTongue ?? ''}|${data.barangay ?? ''}|${data.city ?? ''}|${data.province ?? ''}|${data.fatherName ?? ''}|${data.fatherContact ?? ''}|${data.motherName ?? ''}|${data.motherContact ?? ''}`;
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let syncRunning = false;
let lastSyncAt: Date | null = null;
let lastSyncResult: {
  advisoriesSynced: number;
  studentsFetched: number;
  studentsEnrolled: number;
  studentsSynced: number;
  studentsSkipped: number;
  studentsDropped: number;
  teachersMatched: number;
  errors: string[];
  rolloverBlocked: boolean;
} | null = null;

const DELTA_SYNC_ENABLED = process.env.ENROLLPRO_DELTA_SYNC_ENABLED === 'true';

// ---------------------------------------------------------------------------
// Personnel service status → departure (EnrollPro 2026-12-05 contract)
// ---------------------------------------------------------------------------

const PERMANENT_SEPARATION_STATUSES = new Set([
  'SEPARATED',
  'RETIRED_RESIGNED',
  'DROPPED_FROM_ROLLS',
  'TRANSFERRED',
]);

export function isPermanentSeparationStatus(value: unknown): boolean {
  return PERMANENT_SEPARATION_STATUSES.has(String(value ?? '').toUpperCase());
}

export function mapEpServiceReason(serviceStatus: unknown, serviceReason: unknown): DepartureReason {
  const status = String(serviceStatus ?? '').toUpperCase();
  const reason = String(serviceReason ?? '').toUpperCase();
  if (reason === 'DECEASED') return 'DECEASED';
  if (status === 'RETIRED_RESIGNED') return 'RESIGNED';
  if (status === 'TRANSFERRED') return 'TRANSFERRED';
  if (status === 'DROPPED_FROM_ROLLS') return 'LEFT';
  if (reason === 'LEFT') return 'LEFT';
  return 'OTHER';
}

export function parseServiceEffectiveDate(value: unknown): Date | null {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

export function getEnrollProSyncStatus() {
  return { syncRunning, lastSyncAt, lastSyncResult };
}

async function getLastSuccessfulSyncTimestamp(): Promise<string | undefined> {
  if (!DELTA_SYNC_ENABLED) return undefined;

  const latestSuccess = await prisma.syncHistory.findFirst({
    where: { status: 'SUCCESS' },
    orderBy: { completedAt: 'desc' },
    select: { completedAt: true },
  });

  return latestSuccess?.completedAt?.toISOString();
}

// ---------------------------------------------------------------------------
// Core sync
// ---------------------------------------------------------------------------
export async function runEnrollProSync() {
  if (syncRunning) {
    console.log('[EnrollProSync] Already running, skipping.');
    return lastSyncResult;
  }

  syncRunning = true;
  // Notify clients that sync has started
  broadcastSyncStatus({ type: 'ENROLLPRO_SYNC_STARTED', timestamp: new Date() });

  const errors: string[] = [];
  // R0a: set when the school-year rollover is blocked; the sync coordinator uses
  // it to skip dependent steps (Atlas, branding, profiles, prune) for this cycle.
  let rolloverBlocked = false;
  let advisoriesSynced = 0;
  let studentsFetched = 0;
  let studentsEnrolled = 0;
  let studentsSynced = 0;
  let studentsSkipped = 0;
  let teachersMatched = 0;

  try {
    // 1. Get active school year from EnrollPro Integration v1 (no auth)
    const settings = await prisma.systemSettings.findUnique({
      where: { id: 'main' },
      select: { currentSchoolYear: true },
    });
    const preferredLabel = process.env.ENROLLPRO_SCHOOL_YEAR_LABEL ?? settings?.currentSchoolYear;
    const resolvedSY = await resolveEnrollProSchoolYear(preferredLabel);
    const schoolYearId = resolvedSY.id;
    const schoolYearLabel = resolvedSY.yearLabel;
    logger.debug(
      `[EnrollProSync] Using school year ${schoolYearLabel} (id=${schoolYearId}) from ${resolvedSY.source}`,
    );

    // Align SMART SchoolYear record to EnrollPro (source of truth).
    // R0a: a blocked rollover throws — abort this cycle so no new-year
    // sections/enrollments are written while SMART is still on the old year.
    try {
      await ensureSchoolYearFromEnrollPro(schoolYearId, schoolYearLabel);
    } catch (rolloverErr: any) {
      rolloverBlocked = true;
      throw rolloverErr;
    }

    // 2. Fetch EnrollPro teachers + integration sections.
    // Include separated personnel so `serviceStatus` / `serviceReason` are visible;
    // the default faculty feed is active-only.
    const epTeachers = await getEnrollProTeachers({ includeInactive: true });
    const epTeacherIdToEmpId = new Map<number, string>(
      epTeachers.map((t: any) => [Number(t.id ?? t.teacherId), String(t.employeeId)])
    );
    logger.debug(`[EnrollProSync] Loaded ${epTeachers.length} teachers from EnrollPro`);

    // 3. Build & Upsert SMART teachers for all EnrollPro faculty
    const empIdToSmartTeacherId = new Map<string, string>();

    // Pre-fetch all existing users into Maps for O(1) lookup (eliminates N individual findFirst)
    const allExistingUsers = await prisma.user.findMany({
      where: { role: 'TEACHER' },
      select: { id: true, username: true, email: true },
    });
    const userByUsername = new Map(allExistingUsers.map(u => [u.username, u]));
    const userByEmail = new Map(allExistingUsers.map(u => [u.email, u]));
    logger.debug(`[EnrollProSync] Pre-fetched ${allExistingUsers.length} teacher users for O(1) lookup`);

    const usersToCreate: Array<{ username: string; email: string; password: string; role: 'TEACHER'; firstName: string; lastName: string }> = [];
    const usersToUpdate: Array<{ id: string; data: { firstName: string; lastName: string } }> = [];
    const teacherUpserts: Array<{ employeeId: string; userId: string; specialization: string | null }> = [];

    // Resolve once per cycle. When DEFAULT_SYNC_PASSWORD is unset, new accounts
    // receive a cryptographically random password (never logged) instead of the
    // legacy "password123" default.
    const syncPassword = resolveSyncPassword();
    const syncPasswordHash = await bcrypt.hash(syncPassword.password, 10);

    for (const epTeacher of epTeachers) {
      if (!epTeacher.employeeId) continue;
      try {
        const empId = String(epTeacher.employeeId).trim();
        const userEmail = epTeacher.email?.trim() || `${empId}@deped.gov.ph`;
        const firstName = epTeacher.firstName ?? '';
        const lastName = epTeacher.lastName ?? '';

        const existingUser = userByUsername.get(empId) ?? userByEmail.get(userEmail);

        // Never create a new SMART account for personnel who are already
        // permanently separated upstream. Existing accounts are kept so the
        // departure can be recorded against them.
        if (!existingUser && isPermanentSeparationStatus(epTeacher.serviceStatus)) {
          continue;
        }

        let targetUserId = existingUser?.id;
        if (!existingUser) {
          usersToCreate.push({ username: empId, email: userEmail, password: syncPasswordHash, role: 'TEACHER', firstName, lastName });
          // Placeholder — will resolve after batch create
          targetUserId = `__pending_user__${empId}`;
        } else {
          usersToUpdate.push({ id: existingUser.id, data: { firstName, lastName } });
        }

        if (targetUserId && !targetUserId.startsWith('__pending_user__')) {
          teacherUpserts.push({ employeeId: empId, userId: targetUserId, specialization: epTeacher.specialization ?? null });
        }
      } catch (tErr: any) {
        errors.push(`Teacher ${epTeacher.employeeId}: ${tErr.message}`);
      }
    }

    // Batch execute: User creates
    if (usersToCreate.length > 0) {
      try {
        const createResult = await prisma.user.createMany({ data: usersToCreate, skipDuplicates: true });
        const createdUsers = await prisma.user.findMany({
          where: { username: { in: usersToCreate.map(u => u.username) } },
          select: { id: true, username: true },
        });
        const usernameToId = new Map(createdUsers.map(u => [u.username, u.id]));

        // Resolve pending teacher upserts
        for (const upsert of teacherUpserts) {
          if (upsert.userId.startsWith('__pending_user__')) {
            const empId = upsert.userId.replace('__pending_user__', '');
            const realId = usernameToId.get(empId);
            if (realId) upsert.userId = realId;
          }
        }
        // Add newly created users to lookup Maps
        for (const u of createdUsers) {
          userByUsername.set(u.username, { id: u.id, username: u.username, email: '' });
        }
        if (createResult.count > 0 && syncPassword.source === "random") {
          logger.warn(
            `[EnrollProSync] DEFAULT_SYNC_PASSWORD is not set — ${createResult.count} new teacher account(s) received random passwords. ` +
              "Synced teachers should sign in via EnrollPro or have an admin reset their password.",
          );
        }
        logger.debug(`[EnrollProSync] Batch created ${createdUsers.length} teacher users`);
      } catch (err: any) {
        errors.push(`Batch user create failed: ${err.message}`);
      }
    }

    // Batch execute: User updates
    if (usersToUpdate.length > 0) {
      try {
        await prisma.$transaction(
          usersToUpdate.map(u => prisma.user.update({ where: { id: u.id }, data: u.data }))
        );
      } catch (err: any) {
        errors.push(`Batch user update failed: ${err.message}`);
      }
    }

    // Batch execute: Teacher upserts
    const validTeacherUpserts = teacherUpserts.filter(u => !u.userId.startsWith('__pending_user__'));
    if (validTeacherUpserts.length > 0) {
      try {
        await prisma.$transaction(
          validTeacherUpserts.map(u =>
            prisma.teacher.upsert({
              where: { employeeId: u.employeeId },
              update: { userId: u.userId, specialization: u.specialization },
              create: { employeeId: u.employeeId, userId: u.userId, specialization: u.specialization },
            })
          )
        );
        // Populate empIdToSmartTeacherId from results
        const syncedTeachers = await prisma.teacher.findMany({
          where: { employeeId: { in: validTeacherUpserts.map(u => u.employeeId) } },
          select: { id: true, employeeId: true },
        });
        for (const t of syncedTeachers) {
          empIdToSmartTeacherId.set(t.employeeId, t.id);
        }
      } catch (err: any) {
        errors.push(`Batch teacher upsert failed: ${err.message}`);
      }
    }
    logger.debug(`[EnrollProSync] Synced ${empIdToSmartTeacherId.size} SMART teachers`);

    // 3a. Explicit personnel separations from EnrollPro.
    // `serviceStatus` is the event; absence from the feed is never a departure.
    // This records the reason and effective date through the same departure
    // engine used by ATLAS and the admin action.
    const explicitSeparations = epTeachers.filter(
      (t) => t.employeeId && isPermanentSeparationStatus(t.serviceStatus),
    );
    if (explicitSeparations.length > 0) {
      const candidateEmpIds = [...new Set(explicitSeparations.map((t) => String(t.employeeId).trim()))];
      const localSeparated = await prisma.teacher.findMany({
        where: { employeeId: { in: candidateEmpIds } },
        include: { user: true },
      });
      const localByEmployeeId = new Map(localSeparated.map((t) => [t.employeeId, t]));

      for (const epTeacher of explicitSeparations) {
        const empId = String(epTeacher.employeeId).trim();
        const local = localByEmployeeId.get(empId);
        if (!local) continue;

        const reason = mapEpServiceReason(epTeacher.serviceStatus, epTeacher.serviceReason);

        // A recorded departure is never undone by this sync. If it has no
        // reason yet, enrich it; an explicit DECEASED reason wins over generic.
        if (local.user.departureEffectiveAt) {
          const shouldEnrich =
            !local.user.departureReason ||
            (reason === 'DECEASED' && local.user.departureReason !== 'DECEASED');
          if (shouldEnrich) {
            await prisma.user.update({
              where: { id: local.userId },
              data: { departureReason: reason, departureSource: 'ENROLLPRO' },
            }).catch((err: any) => {
              errors.push(`EnrollPro departure reason update failed for ${empId}: ${err.message}`);
            });
          }
          continue;
        }

        const effectiveDate = parseServiceEffectiveDate(epTeacher.serviceEffectiveDate);
        if (!effectiveDate) {
          const message = `EnrollPro separation for ${empId} has no serviceEffectiveDate — departure skipped`;
          errors.push(message);
          logger.warn(`[EnrollProSync] ${message}`);
          continue;
        }

        try {
          const result = await recordDeparture({
            teacherId: local.id,
            effectiveDate,
            reason,
            source: 'ENROLLPRO',
            actor: { id: 'enrollpro-sync', name: 'EnrollPro' },
          });
          logger.info(
            `[EnrollProSync] Departure ${reason} for ${empId} on ${effectiveDate.toISOString().slice(0, 10)} ` +
              `mode=${result.mode} archived=${result.archived} needsTeacher=${result.needsTeacher}`,
          );
        } catch (err: any) {
          if (!String(err.message).includes('DEPARTURE_ALREADY_RECORDED')) {
            errors.push(`EnrollPro departure failed for ${empId}: ${err.message}`);
            logger.warn(`[EnrollProSync] Departure failed for ${empId}: ${err.message}`);
          }
        }
      }
    }

    // 3b. Deactivate teachers no longer in EnrollPro (batch)
    // SAFEGUARD: Only deactivate if EnrollPro returned a non-empty teacher list
    // If EnrollPro is offline/error, epTeachers will be empty - don't archive anything
    const epEmpIds = new Set(epTeachers.map((t: any) => String(t.employeeId).trim()).filter(Boolean));
    const rosterHasServiceStatus = epTeachers.some((t: any) => Boolean(t.serviceStatus));

    if (epEmpIds.size === 0) {
      logger.warn(`[EnrollProSync] EnrollPro returned 0 teachers - skipping teacher deactivation to prevent false archival`);
    } else if (!rosterHasServiceStatus) {
      logger.warn(
        '[EnrollProSync] Faculty service status unavailable — skipping absence-based teacher deactivation. ' +
          'A missing teacher is not proof of separation.',
      );
    } else {
      const localTeachers = await prisma.teacher.findMany({
        where: { user: { role: 'TEACHER', status: 'ACTIVE' } },
        select: { id: true, employeeId: true, userId: true },
      });
      const deactivatedTeacherIds = localTeachers
        .filter(t => !epEmpIds.has(t.employeeId))
        .map(t => ({ userId: t.userId, teacherId: t.id }));

      if (deactivatedTeacherIds.length > 0) {
        // Ratio circuit breaker: a partial EP faculty response must never mass-suspend.
        if (exceedsRatio(deactivatedTeacherIds.length, localTeachers.length, MAX_DEACTIVATION_RATIO)) {
          const ratio = deactivatedTeacherIds.length / localTeachers.length;
          logger.warn(
            `[EnrollProSync] Teacher deactivation aborted — ratio circuit breaker: ${deactivatedTeacherIds.length}/${localTeachers.length} ` +
            `(${(ratio * 100).toFixed(1)}% > ${(MAX_DEACTIVATION_RATIO * 100).toFixed(0)}%)`,
          );
          await createAuditLog(
            AuditAction.UPDATE,
            { id: null, role: 'SYSTEM', firstName: 'EnrollPro', lastName: 'Sync' },
            'Teacher',
            'SYNC',
            `Teacher deactivation aborted by ratio circuit breaker: ${deactivatedTeacherIds.length} of ${localTeachers.length} active teachers (${(ratio * 100).toFixed(1)}%) exceeded the ${(MAX_DEACTIVATION_RATIO * 100).toFixed(0)}% threshold. No teachers suspended.`,
            undefined,
            AuditSeverity.CRITICAL,
          ).catch(() => {});
        } else {
          try {
            const userIds = deactivatedTeacherIds.map(t => t.userId);
            const teacherIds = deactivatedTeacherIds.map(t => t.teacherId);
            await prisma.$transaction([
              prisma.user.updateMany({ where: { id: { in: userIds } }, data: { status: 'SUSPENDED' } }),
              prisma.classAssignment.updateMany({
                where: { teacherId: { in: teacherIds }, isActive: true },
                data: { isActive: false, archivedAt: new Date(), archivedReason: 'Teacher removed from EnrollPro' },
              }),
            ]);
            logger.info(`[EnrollProSync] Deactivated ${deactivatedTeacherIds.length} teachers no longer in EnrollPro`);
          } catch (err: any) {
            errors.push(`Batch teacher deactivation failed: ${err.message}`);
          }
        }
      }
    } // End of epEmpIds.size > 0 check

    // 3c. Reactivate teachers who reappeared in EnrollPro (batch)
    // A recorded departure is never undone by a roster that has not caught up yet.
    const suspendedTeachers = await prisma.teacher.findMany({
      where: { user: { status: 'SUSPENDED', role: 'TEACHER', departureEffectiveAt: null } },
      select: { id: true, employeeId: true, userId: true },
    });
    const reactivatableUserIds = suspendedTeachers
      .filter(t => epEmpIds.has(t.employeeId))
      .map(t => t.userId);

    if (reactivatableUserIds.length > 0) {
      try {
        await prisma.user.updateMany({
          where: { id: { in: reactivatableUserIds } },
          data: { status: 'ACTIVE', suspendedAt: null, suspendedBy: null, suspensionReason: null },
        });
        
        // Also restore ClassAssignments for reactivated teachers
        const reactivatedTeacherIds = suspendedTeachers
          .filter(t => reactivatableUserIds.includes(t.userId))
          .map(t => t.id);
        
        if (reactivatedTeacherIds.length > 0) {
          await prisma.classAssignment.updateMany({
            where: { 
              teacherId: { in: reactivatedTeacherIds },
              isActive: false,
              archivedReason: 'Teacher removed from EnrollPro',
            },
            data: { isActive: true, archivedAt: null, archivedReason: null, successorTeacherId: null },
          });
          logger.info(`[EnrollProSync] Restored ClassAssignments for ${reactivatedTeacherIds.length} reactivated teachers`);
        }
        
        logger.info(`[EnrollProSync] Reactivated ${reactivatableUserIds.length} teachers who reappeared in EnrollPro`);
      } catch (err: any) {
        errors.push(`Batch teacher reactivation failed: ${err.message}`);
      }
    }

    // 4. Fetch ALL sections from EnrollPro integration v1 (paginated — fixes 50-section cap)
    const epSections = await getAllIntegrationV1Sections(schoolYearId);
    logger.debug(`[EnrollProSync] Loaded ${epSections.length} sections from EnrollPro`);

    // Advisership is EnrollPro's, but a departure already in effect wins: a roster
    // that still lists the resigned teacher must not re-install them as adviser.
    const todayStart = new Date();
    todayStart.setUTCHours(0, 0, 0, 0);
    const departedUserRows = await prisma.user.findMany({
      where: {
        role: 'TEACHER',
        OR: [
          { departureState: 'ACTIVE' },
          { departureEffectiveAt: { not: null, lte: todayStart } },
        ],
      },
      select: { teacher: { select: { id: true } } },
    });
    const departedAdviserTeacherIds = new Set(
      departedUserRows.map((row) => row.teacher?.id).filter((id): id is string => Boolean(id)),
    );

    // 5. Upsert ALL sections into SMART
    const epSectionKeyToSmartSectionId = new Map<string, string>();

    // Previous advisory state, so a hand-over can be recorded in the same write.
    const existingSections = await prisma.section.findMany({
      where: { schoolYear: schoolYearLabel },
      select: {
        id: true,
        name: true,
        gradeLevel: true,
        adviserId: true,
        adviserInheritedFromName: true,
        adviserInheritedFromEmployeeId: true,
        adviserInheritedAt: true,
        adviser: {
          select: {
            employeeId: true,
            user: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
    const existingSectionByKey = new Map(
      existingSections.map((row) => [`${row.name}:${row.gradeLevel}`, row]),
    );

    for (const epSection of epSections) {
      try {
        const gradeLevelName: string = epSection.gradeLevel?.name ?? '';
        const gradeLevel = mapGradeLevel(gradeLevelName);
        if (!gradeLevel) {
          errors.push(`Unknown grade level "${gradeLevelName}" for section "${epSection.name}"`);
          continue;
        }

        // Resolve adviser
        const epAdviserTeacherId = epSection.advisingTeacher?.id ?? epSection.adviser?.id ?? epSection.adviserId;
        const adviserEmployeeId = epAdviserTeacherId ? epTeacherIdToEmpId.get(Number(epAdviserTeacherId)) : (epSection.adviser?.employeeId ?? epSection.advisingTeacher?.employeeId);
        const teacherId = adviserEmployeeId ? (empIdToSmartTeacherId.get(adviserEmployeeId) ?? null) : null;
        if (teacherId) teachersMatched++;
        const adviserId = teacherId && departedAdviserTeacherIds.has(teacherId) ? null : teacherId;
        if (teacherId && !adviserId) {
          logger.warn(
            `[EnrollProSync] Section "${epSection.name}": EnrollPro still names a departed teacher as adviser — left unassigned`,
          );
        }

        const enrollproSectionId = Number(epSection.id);
        const existingSection = existingSectionByKey.get(`${epSection.name}:${gradeLevel}`);
        const inheritance = resolveAdviserInheritance({
          previous: existingSection
            ? {
                adviserId: existingSection.adviserId,
                adviserInheritedFromName: existingSection.adviserInheritedFromName,
                adviserInheritedFromEmployeeId: existingSection.adviserInheritedFromEmployeeId,
                adviserInheritedAt: existingSection.adviserInheritedAt,
              }
            : {
                adviserId: null,
                adviserInheritedFromName: null,
                adviserInheritedFromEmployeeId: null,
                adviserInheritedAt: null,
              },
          nextAdviserId: adviserId,
          previousAdviser: existingSection?.adviser
            ? {
                employeeId: existingSection.adviser.employeeId,
                firstName: existingSection.adviser.user.firstName,
                lastName: existingSection.adviser.user.lastName,
              }
            : null,
          now: new Date(),
        });

        const section = await (prisma.section as any).upsert({
          where: {
            name_gradeLevel_schoolYear: {
              name: epSection.name,
              gradeLevel,
              schoolYear: schoolYearLabel,
            },
          },
          update: {
            adviserId,
            ...(inheritance ?? {}),
            program: normalizeProgramCode(epSection.programType),
            ...(Number.isInteger(enrollproSectionId) && enrollproSectionId > 0
              ? { enrollproSectionId }
              : {}),
          },
          create: {
            name: epSection.name,
            gradeLevel,
            schoolYear: schoolYearLabel,
            adviserId,
            program: normalizeProgramCode(epSection.programType),
            ...(Number.isInteger(enrollproSectionId) && enrollproSectionId > 0
              ? { enrollproSectionId }
              : {}),
          },
        });

        // Always reconcile: one advisory row per section, including the null case
        // where EnrollPro cleared the adviser or still names a departed teacher.
        await syncAdvisoryWorkloadEntry({
          teacherId: adviserId,
          sectionId: section.id,
          schoolYear: schoolYearLabel,
        });

        const key = `${epSection.name}:${gradeLevel}`;
        epSectionKeyToSmartSectionId.set(key, section.id);
        if (epSection.advisingTeacher || epSection.adviser) advisoriesSynced++;
      } catch (err: any) {
        errors.push(`Section "${epSection.name}": ${err.message}`);
      }
    }
    logger.debug(`[EnrollProSync] Sections upserted: ${epSectionKeyToSmartSectionId.size}`);

    // 6. Fetch ALL enrolled learners
    logger.debug(`[EnrollProSync] Fetching all learners from Integration v1...`);
    let allLearners: any[] = [];
    let updatedSince: string | undefined;
    try {
      updatedSince = await getLastSuccessfulSyncTimestamp();
      if (updatedSince) {
        logger.debug(`[EnrollProSync] Delta mode enabled: updatedSince=${updatedSince}`);
      }

      try {
        allLearners = await getAllIntegrationV1Learners(schoolYearId, updatedSince);
      } catch (deltaError: any) {
        if (!updatedSince) throw deltaError;
        logger.warn(`[EnrollProSync] Delta fetch failed, retrying full pull: ${deltaError.message}`);
        updatedSince = undefined; 
        allLearners = await getAllIntegrationV1Learners(schoolYearId);
      }

      logger.debug(`[EnrollProSync] Fetched ${allLearners.length} learners`);
      studentsFetched = allLearners.length;
    } catch (err: any) {
      errors.push(`Integration v1 learners fetch failed: ${err.message}`);
    }

    // 7. Upsert each learner + their enrollment
    // Track which studentIds were synced per section so we can drop stale enrollments afterwards.
    const syncedStudentsPerSection = new Map<string, Set<string>>();

    // 7.1 Pre-fetch all existing students into a Map for O(1) lookup (reduces N queries to 1)
    const existingStudentsByLrn = new Map<string, { id: string; firstName: string; lastName: string; middleName: string | null; gender: string | null; birthDate: Date | null; address: string | null; guardianName: string | null; suffix: string | null; guardianContact?: string | null; religion?: string | null; motherTongue?: string | null; barangay?: string | null; city?: string | null; province?: string | null; fatherName?: string | null; fatherContact?: string | null; motherName?: string | null; motherContact?: string | null; ipCommunity?: boolean | null; is4PsBeneficiary?: boolean | null; disability?: string | null; isBalikAral?: boolean | null }>();
    try {
      const allExistingStudents = await prisma.student.findMany({
        select: {
          lrn: true, id: true, firstName: true, lastName: true, middleName: true,
          gender: true, birthDate: true, address: true, guardianName: true, suffix: true,
          guardianContact: true, religion: true, motherTongue: true, barangay: true,
          city: true, province: true, fatherName: true, fatherContact: true,
          motherName: true, motherContact: true, ipCommunity: true, is4PsBeneficiary: true,
          disability: true, isBalikAral: true, enrollproId: true,
        },
      });
      for (const s of allExistingStudents) {
        existingStudentsByLrn.set(s.lrn, s);
      }
      logger.debug(`[EnrollProSync] Pre-fetched ${allExistingStudents.length} existing students for O(1) lookup`);
    } catch (err: any) {
      logger.warn({ err: err.message }, 'Failed to pre-fetch existing students, falling back to per-record lookup');
    }

    // --- Batch collections for students and enrollments ---
    const newStudentsToCreate: Array<{
      lrn: string; firstName: string; middleName: string | null; lastName: string;
      suffix: string | null; gender: string | null; birthDate: Date | null;
      address: string | null; guardianName: string | null; guardianContact: string | null;
      religion: string | null; motherTongue: string | null; barangay: string | null;
      city: string | null; province: string | null; fatherName: string | null;
      fatherContact: string | null; motherName: string | null; motherContact: string | null;
      ipCommunity: boolean; is4PsBeneficiary: boolean; disability: string | null; isBalikAral: boolean;
      enrollproId: number | null;
    }> = [];
    const studentsToUpdate: Array<{ id: string; data: Record<string, any> }> = [];
    const enrollmentUpserts: Array<{
      studentId: string; sectionId: string; status: 'ENROLLED' | 'DROPPED' | 'TRANSFERRED';
    }> = [];
    const enrollmentDedupPairs: Array<{ studentId: string; currentSectionId: string }> = [];

    // Build LRN → EnrollPro student ID map from Integration v1 data
    const lrnToEpStudentId = new Map<string, number>();
    for (const record of allLearners) {
      const learner = record.learner;
      if (learner?.lrn && learner?.id) {
        lrnToEpStudentId.set(learner.lrn, Number(learner.id));
      }
    }
    logger.debug(`[EnrollProSync] Mapped ${lrnToEpStudentId.size} LRNs to EnrollPro student IDs`);

    for (const record of allLearners) {
      // EnrollPro may expose status at record level or nested on the learner/enrollment
      const epStatus = String(
        record.status ?? record.learner?.status ?? record.enrollment?.status ?? ''
      ).toUpperCase();
      const smartStatus = mapEpEnrollmentStatus(epStatus);
      if (!smartStatus) continue;

      const learner = record.learner;
      const sectionName: string = record.section?.name ?? '';
      const gradeLevelName: string = record.gradeLevel?.name ?? '';
      const gradeLevel = mapGradeLevel(gradeLevelName);

      if (!learner?.lrn || !gradeLevel) continue;

      const key = `${sectionName}:${gradeLevel}`;
      let resolvedSectionId = epSectionKeyToSmartSectionId.get(key);
      if (!resolvedSectionId) {
        try {
          const sec = await (prisma.section as any).upsert({
            where: {
              name_gradeLevel_schoolYear: {
                name: sectionName, gradeLevel, schoolYear: schoolYearLabel,
              },
            },
            update: {},
            create: { name: sectionName, gradeLevel, schoolYear: schoolYearLabel, adviserId: null },
          });
          epSectionKeyToSmartSectionId.set(key, sec.id);
          resolvedSectionId = sec.id;
        } catch (err: any) {
          logger.warn({ err: err.message, sectionName, gradeLevel }, 'Section upsert failed during learner sync');
        }
      }

      if (!resolvedSectionId) continue;

      try {
        const incomingBirthDate = learner.birthdate ? new Date(learner.birthdate) : null;
        const incomingAddress = learner.address || record.address || record.homeAddress || record.currentAddress || null;
        const incomingGuardian = learner.parentGuardianName || learner.guardianName || record.guardianName || record.parentGuardianName || record.guardianInfo || null;
        const incomingGuardianContact = learner.parentGuardianContact || learner.guardianContact || record.guardianContact || record.parentGuardianContact || null;
        const incomingReligion = learner.religion || record.religion || null;
        const incomingMotherTongue = learner.motherTongue || record.motherTongue || null;
        const incomingBarangay = learner.barangay || record.barangay || null;
        const incomingCity = learner.city || learner.municipality || record.city || record.municipality || null;
        const incomingProvince = learner.province || record.province || null;
        const incomingFatherName = learner.fatherName || learner.father?.name || record.fatherName || record.father?.name || null;
        const incomingFatherContact = learner.fatherContact || learner.father?.contact || record.fatherContact || record.father?.contact || null;
        const incomingMotherName = learner.motherName || learner.mother?.name || record.motherName || record.mother?.name || null;
        const incomingMotherContact = learner.motherContact || learner.mother?.contact || record.motherContact || record.mother?.contact || null;
        const incomingIpCommunity = learner.ipCommunity === true || String(learner.ipCommunity).toUpperCase() === 'YES' || record.ipCommunity === true;
        const incomingIs4Ps = learner.is4PsBeneficiary === true || String(learner.is4PsBeneficiary).toUpperCase() === 'YES' || record.is4PsBeneficiary === true;
        const incomingDisability = learner.disability || record.disability || null;
        const incomingIsBalikAral = learner.isBalikAral === true || String(learner.isBalikAral).toUpperCase() === 'YES' || record.isBalikAral === true;

        const incomingHash = hashStudentFields({
          firstName: learner.firstName, lastName: learner.lastName,
          middleName: learner.middleName ?? null, gender: learner.sex ?? null,
          birthDate: incomingBirthDate, address: incomingAddress,
          guardianName: incomingGuardian, suffix: learner.extensionName ?? null,
          guardianContact: incomingGuardianContact, religion: incomingReligion,
          motherTongue: incomingMotherTongue, barangay: incomingBarangay,
          city: incomingCity, province: incomingProvince,
          fatherName: incomingFatherName, fatherContact: incomingFatherContact,
          motherName: incomingMotherName, motherContact: incomingMotherContact,
        });

        const cached = existingStudentsByLrn.get(learner.lrn);
        let existing = cached ?? null;
        if (cached === undefined) {
          existing = await prisma.student.findUnique({
            where: { lrn: learner.lrn },
            select: {
              id: true, firstName: true, lastName: true, middleName: true,
              gender: true, birthDate: true, address: true, guardianName: true, suffix: true,
              enrollproId: true,
            },
          });
        }

        let studentId: string;

        if (!existing) {
          newStudentsToCreate.push({
            lrn: learner.lrn, firstName: learner.firstName ?? '',
            middleName: learner.middleName ?? null, lastName: learner.lastName ?? '',
            suffix: learner.extensionName ?? null, gender: learner.sex ?? null,
            birthDate: incomingBirthDate, address: incomingAddress,
            guardianName: incomingGuardian, guardianContact: incomingGuardianContact,
            religion: incomingReligion, motherTongue: incomingMotherTongue,
            barangay: incomingBarangay, city: incomingCity, province: incomingProvince,
            fatherName: incomingFatherName, fatherContact: incomingFatherContact,
            motherName: incomingMotherName, motherContact: incomingMotherContact,
            ipCommunity: incomingIpCommunity, is4PsBeneficiary: incomingIs4Ps,
            disability: incomingDisability, isBalikAral: incomingIsBalikAral,
            enrollproId: Number(learner.id) || null,
          });
          // Placeholder ID — will be resolved after batch create
          studentId = `__pending__${learner.lrn}`;
          studentsSynced++;
        } else {
          const existingHash = hashStudentFields({
            firstName: existing.firstName, lastName: existing.lastName,
            middleName: existing.middleName, gender: existing.gender,
            birthDate: existing.birthDate, address: existing.address,
            guardianName: existing.guardianName, suffix: existing.suffix,
            guardianContact: (existing as any).guardianContact,
            religion: (existing as any).religion,
            motherTongue: (existing as any).motherTongue,
            barangay: (existing as any).barangay, city: (existing as any).city,
            province: (existing as any).province,
            fatherName: (existing as any).fatherName,
            fatherContact: (existing as any).fatherContact,
            motherName: (existing as any).motherName,
            motherContact: (existing as any).motherContact,
          });

          if (existingHash !== incomingHash) {
            studentsToUpdate.push({
              id: existing.id,
              data: {
                firstName: learner.firstName ?? '', middleName: learner.middleName ?? null,
                lastName: learner.lastName ?? '', suffix: learner.extensionName ?? null,
                gender: learner.sex ?? null, birthDate: incomingBirthDate,
                // Only overwrite enriched fields if Integration v1 has a value — never null them out
                // (Enrichment pass fetches these from /students/:id detail endpoint)
                address: incomingAddress || existing.address,
                guardianName: incomingGuardian || existing.guardianName,
                guardianContact: incomingGuardianContact || (existing as any).guardianContact,
                religion: incomingReligion || (existing as any).religion,
                motherTongue: incomingMotherTongue || (existing as any).motherTongue,
                barangay: incomingBarangay || (existing as any).barangay,
                city: incomingCity || (existing as any).city,
                province: incomingProvince || (existing as any).province,
                fatherName: incomingFatherName || (existing as any).fatherName,
                fatherContact: incomingFatherContact || (existing as any).fatherContact,
                motherName: incomingMotherName || (existing as any).motherName,
                motherContact: incomingMotherContact || (existing as any).motherContact,
                ipCommunity: incomingIpCommunity || (existing as any).ipCommunity,
                is4PsBeneficiary: incomingIs4Ps || (existing as any).is4PsBeneficiary,
                disability: incomingDisability || (existing as any).disability,
                isBalikAral: incomingIsBalikAral || (existing as any).isBalikAral,
                // Backfill enrollproId only when currently null (don't churn on every sync)
                ...((existing as any).enrollproId == null ? { enrollproId: Number(learner.id) || null } : {}),
              },
            });
            studentsSynced++;
            existingStudentsByLrn.set(learner.lrn, {
              id: existing.id, firstName: learner.firstName ?? '',
              lastName: learner.lastName ?? '', middleName: learner.middleName ?? null,
              gender: learner.sex ?? null, birthDate: incomingBirthDate,
              address: incomingAddress, guardianName: incomingGuardian,
              suffix: learner.extensionName ?? null,
            });
          } else {
            studentsSkipped++;
          }
          studentId = existing.id;
        }

        // Collect enrollment dedup and upsert operations (batched below)
        enrollmentDedupPairs.push({ studentId, currentSectionId: resolvedSectionId });
        enrollmentUpserts.push({ studentId, sectionId: resolvedSectionId, status: smartStatus === 'GRADUATED' ? 'ENROLLED' : smartStatus });

        if (!syncedStudentsPerSection.has(resolvedSectionId)) {
          syncedStudentsPerSection.set(resolvedSectionId, new Set());
        }
        // Track will be resolved after batch create; pending IDs are skipped here
        if (!studentId.startsWith('__pending__')) {
          syncedStudentsPerSection.get(resolvedSectionId)!.add(studentId);
        }

      } catch (err: any) {
        errors.push(`Student LRN ${learner.lrn}: ${err.message}`);
      }
    }

    // --- Batch execute: Student creates ---
    if (newStudentsToCreate.length > 0) {
      try {
        await prisma.student.createMany({ data: newStudentsToCreate, skipDuplicates: true });
        // Re-fetch created students to get their IDs
        const createdLrns = newStudentsToCreate.map(s => s.lrn);
        const createdStudents = await prisma.student.findMany({
          where: { lrn: { in: createdLrns } },
          select: { id: true, lrn: true },
        });
        const lrnToId = new Map(createdStudents.map(s => [s.lrn, s.id]));

        // Resolve pending studentIds in enrollment ops and tracking
        for (const op of enrollmentUpserts) {
          if (op.studentId.startsWith('__pending__')) {
            const lrn = op.studentId.replace('__pending__', '');
            const realId = lrnToId.get(lrn);
            if (realId) op.studentId = realId;
          }
        }
        for (const op of enrollmentDedupPairs) {
          if (op.studentId.startsWith('__pending__')) {
            const lrn = op.studentId.replace('__pending__', '');
            const realId = lrnToId.get(lrn);
            if (realId) op.studentId = realId;
          }
        }
        for (const [sectionId, studentSet] of syncedStudentsPerSection) {
          const pending = [...studentSet].filter(id => id.startsWith('__pending__'));
          for (const p of pending) {
            studentSet.delete(p);
            const lrn = p.replace('__pending__', '');
            const realId = lrnToId.get(lrn);
            if (realId) studentSet.add(realId);
          }
        }

        // Update the lookup Map for this sync cycle
        for (const s of createdStudents) {
          const created = newStudentsToCreate.find(c => c.lrn === s.lrn);
          if (created) {
            existingStudentsByLrn.set(s.lrn, {
              id: s.id, firstName: created.firstName, lastName: created.lastName,
              middleName: created.middleName, gender: created.gender,
              birthDate: created.birthDate, address: created.address,
              guardianName: created.guardianName, suffix: created.suffix,
            });
          }
        }
        logger.debug(`[EnrollProSync] Batch created ${createdStudents.length} students`);
      } catch (err: any) {
        errors.push(`Batch student create failed: ${err.message}`);
      }
    }

    // --- Batch execute: Student updates ---
    if (studentsToUpdate.length > 0) {
      try {
        await prisma.$transaction(
          studentsToUpdate.map(u => prisma.student.update({ where: { id: u.id }, data: u.data }))
        );
        logger.debug(`[EnrollProSync] Batch updated ${studentsToUpdate.length} students`);
      } catch (err: any) {
        errors.push(`Batch student update failed: ${err.message}`);
      }
    }

    // --- Dedicated enrollproId backfill pass (P1-1) ---
    // Wires in the lrnToEpStudentId map for students whose profile hash didn't change
    // but whose enrollproId is still null. Runs once per sync cycle.
    {
      let backfilled = 0;
      const lrnKeys = Array.from(lrnToEpStudentId.keys());
      if (lrnKeys.length > 0) {
        const nullEpStudents = await prisma.student.findMany({
          where: { enrollproId: null, lrn: { in: lrnKeys } },
          select: { id: true, lrn: true },
        });
        for (const s of nullEpStudents) {
          const epId = lrnToEpStudentId.get(s.lrn);
          if (epId == null) continue;
          await prisma.student.update({ where: { id: s.id }, data: { enrollproId: epId } }).catch(() => {});
          backfilled++;
        }
        if (backfilled > 0) {
          logger.info(`[EnrollProSync] Backfilled enrollproId for ${backfilled} students`);
        }
      }
    }

    // --- Batch execute: Enrollment dedup (drop stale cross-section enrollments) ---
    const dedupPairs = enrollmentDedupPairs.filter(p => !p.studentId.startsWith('__pending__'));
    if (dedupPairs.length > 0) {
      try {
        // For each student, drop ENROLLED enrollments in sections other than their current one
        // Batch: collect all studentIds, query once, filter in memory, batch update
        const dedupStudentIds = [...new Set(dedupPairs.map(p => p.studentId))];
        const currentEnrollments = await prisma.enrollment.findMany({
          where: {
            studentId: { in: dedupStudentIds },
            schoolYear: schoolYearLabel,
            status: 'ENROLLED',
          },
          select: { id: true, studentId: true, sectionId: true },
        });

        const dedupPairMap = new Map(dedupPairs.map(p => [p.studentId, p.currentSectionId]));
        const staleEnrollmentIds = currentEnrollments
          .filter(e => {
            const currentSectionId = dedupPairMap.get(e.studentId);
            return currentSectionId && e.sectionId !== currentSectionId;
          })
          .map(e => e.id);

        if (staleEnrollmentIds.length > 0) {
          await prisma.enrollment.updateMany({
            where: { id: { in: staleEnrollmentIds } },
            data: { status: 'DROPPED' },
          });
          logger.debug(`[EnrollProSync] Batch dedup: dropped ${staleEnrollmentIds.length} stale enrollments`);
        }
      } catch (err: any) {
        errors.push(`Batch enrollment dedup failed: ${err.message}`);
      }
    }

    // --- Batch execute: Enrollment upserts ---
    const validUpserts = enrollmentUpserts.filter(op => !op.studentId.startsWith('__pending__'));
    if (validUpserts.length > 0) {
      try {
        await prisma.$transaction(
          validUpserts.map(op =>
            prisma.enrollment.upsert({
              where: {
                studentId_sectionId_schoolYear: {
                  studentId: op.studentId, sectionId: op.sectionId, schoolYear: schoolYearLabel,
                },
              },
              update: { status: op.status },
              create: { studentId: op.studentId, sectionId: op.sectionId, schoolYear: schoolYearLabel, status: op.status },
            })
          )
        );
        logger.debug(`[EnrollProSync] Batch upserted ${validUpserts.length} enrollments`);
      } catch (err: any) {
        errors.push(`Batch enrollment upsert failed: ${err.message}`);
      }
    }

    // --- Carry forward open remedial cycles for learners enrolled this year ---
    // PENDING → DEFERRED: the failed year stops being blocked by this learner and
    // the tracker shows the obligation under the year they are now enrolled in.
    // Idempotent, one UPDATE for the whole batch. Never fatal to the sync.
    if (validUpserts.length > 0) {
      try {
        const carried = await carryForwardRemedialCyclesForStudents({
          studentIds: [...new Set(validUpserts.map((op) => op.studentId))],
          newSchoolYear: schoolYearLabel,
        });
        if (carried > 0) {
          logger.info(`[EnrollProSync] Carried ${carried} remedial row(s) forward into SY ${schoolYearLabel}`);
        }
      } catch (err: any) {
        logger.warn(`[EnrollProSync] Remedial carry-forward skipped: ${err.message}`);
      }
    }

    // --- Snapshot: Create profile snapshots for new enrollments ---
    try {
      const snapshotBatch = validUpserts.filter(op => !op.studentId.startsWith('__pending__'));
      if (snapshotBatch.length > 0) {
        const studentIds = [...new Set(snapshotBatch.map(op => op.studentId))];
        const students = await prisma.student.findMany({
          where: { id: { in: studentIds } },
        });
        const studentMap = new Map(students.map(s => [s.id, s]));

        // Find enrollments missing snapshots (filter in code to avoid JSON null filter issue)
        const allEnrollments = await prisma.enrollment.findMany({
          where: {
            studentId: { in: studentIds },
            schoolYear: schoolYearLabel,
          },
          select: { id: true, studentId: true, profileSnapshot: true },
        });

        const needsSnapshot = allEnrollments.filter(e => !e.profileSnapshot);

        if (needsSnapshot.length > 0) {
          let snapshotCount = 0;
          await prisma.$transaction(
            needsSnapshot.map(e => {
              const student = studentMap.get(e.studentId);
              if (!student) return prisma.enrollment.update({ where: { id: 'never-match' }, data: {} });
              snapshotCount++;
              return prisma.enrollment.update({
                where: { id: e.id },
                data: { profileSnapshot: snapshotForDb(student) as any },
              });
            })
          );
          logger.debug(`[EnrollProSync] Created ${snapshotCount} enrollment profile snapshots`);
        }
      }
    } catch (err: any) {
      errors.push(`Snapshot creation failed: ${err.message}`);
    }

      // 8. Drop stale enrollments (single batch query instead of per-section)
      let studentsDropped = 0;
    
      {
        try {
          // Collect all synced student IDs across all sections
          const allSyncedStudentIds = new Set<string>();
          for (const studentSet of syncedStudentsPerSection.values()) {
            for (const sid of studentSet) allSyncedStudentIds.add(sid);
          }

          // During delta sync, also fetch the full learners feed to detect stale enrollments
          // (delta only processes changed students, so we need the full list to know who's gone)
          if (updatedSince && allSyncedStudentIds.size > 0) {
            try {
              const fullLearners = await getAllIntegrationV1Learners();
              for (const record of fullLearners) {
                const l = record.learner ?? record;
                const lrn = String(l.lrn ?? '').trim();
                if (lrn) {
                  const dbStudent = await prisma.student.findUnique({ where: { lrn }, select: { id: true } });
                  if (dbStudent) allSyncedStudentIds.add(dbStudent.id);
                }
              }
            } catch { /* non-fatal — stale check will use whatever IDs we have */ }
          }

          // Fail-closed: an empty synced set means the learners feed failed or
          // returned nothing — never treat that as "everyone left".
          if (!isConfidentData(allSyncedStudentIds.size)) {
            logger.warn('[EnrollProSync] Stale-enrollment drop skipped — 0 synced student IDs (fail-closed)');
            // One audit row per hour, not one per 5-minute cycle. The warn above
            // still fires every cycle for pm2 visibility.
            if (shouldLogCondition('enrollpro:stale-drop-skip', 60 * 60_000)) {
              await createAuditLog(
                AuditAction.UPDATE,
                { id: null, role: 'SYSTEM', firstName: 'EnrollPro', lastName: 'Sync' },
                'Enrollment',
                'SYNC',
                'Stale-enrollment drop skipped (fail-closed): EnrollPro returned 0 usable learner records for this school year. No enrollments marked TRANSFERRED.',
                undefined,
                AuditSeverity.WARNING,
              ).catch(() => {});
            }
          } else {
            // Single query: find all ENROLLED enrollments for this SY
            const allCurrentEnrollments = await prisma.enrollment.findMany({
              where: { schoolYear: schoolYearLabel, status: 'ENROLLED' },
              select: { id: true, studentId: true },
            });

            // Filter to stale enrollments (student not in synced set)
            const staleIds = allCurrentEnrollments
              .filter(e => !allSyncedStudentIds.has(e.studentId))
              .map(e => e.id);

            if (staleIds.length > 0) {
              await prisma.enrollment.updateMany({
                where: { id: { in: staleIds } },
                data: { status: 'TRANSFERRED' },
              });
              studentsDropped = staleIds.length;
              logger.debug(`[EnrollProSync] Batch dropped ${staleIds.length} stale enrollment(s)`);
            }
          }
        } catch (err: any) {
          errors.push(`Stale enrollment cleanup: ${err.message}`);
        }
      }

    // 9. Drop enrollments in orphaned sections
    if (!updatedSince) {
      const epSectionNames = new Set(epSections.map((s: any) => s.name));
      try {
        const allSmartSections = await prisma.section.findMany({
          where: { schoolYear: schoolYearLabel },
          select: { id: true, name: true },
        });
        const orphanedSections = allSmartSections.filter((s) => !epSectionNames.has(s.name));
        const orphanedSectionIds = orphanedSections.map((s) => s.id);

        if (!isConfidentData(epSections.length) && orphanedSectionIds.length > 0) {
          // Fail-closed: an empty EP sections feed must never make every SMART
          // section look orphaned (would drop enrollments + delete sections).
          logger.warn('[EnrollProSync] Orphaned-section cleanup skipped — EnrollPro returned 0 sections (fail-closed)');
          await createAuditLog(
            AuditAction.UPDATE,
            { id: null, role: 'SYSTEM', firstName: 'EnrollPro', lastName: 'Sync' },
            'Section',
            'SYNC',
            'Orphaned-section cleanup skipped (fail-closed): EnrollPro returned 0 sections for this school year. No enrollments dropped and no sections deleted.',
            undefined,
            AuditSeverity.WARNING,
          ).catch(() => {});
        } else if (orphanedSectionIds.length > 0) {
          const dropResult = await prisma.enrollment.updateMany({
            where: {
              sectionId: { in: orphanedSectionIds },
              schoolYear: schoolYearLabel,
              status: 'ENROLLED',
            },
            data: { status: 'DROPPED' },
          });
          if (dropResult.count > 0) {
            studentsDropped += dropResult.count;
          }

          for (const section of orphanedSections) {
            try {
              const [caCount, attCount] = await Promise.all([
                prisma.classAssignment.count({ where: { sectionId: section.id } }),
                prisma.attendance.count({ where: { sectionId: section.id } }),
              ]);

              if (caCount === 0 && attCount === 0) {
                await prisma.section.delete({ where: { id: section.id } });
              }
            } catch (delErr: any) {
              console.warn(`[EnrollProSync] Failed to delete orphaned section "${section.name}":`, delErr.message);
            }
          }
        }
      } catch (err: any) {
        errors.push(`Orphaned section cleanup: ${err.message}`);
      }
    }

    // Update enrollment lifecycle fields from SMART students feed
    try {
      const { getSmartStudentsFeed } = await import('./enrollproClient');
      const smartStudents = await getSmartStudentsFeed();
      logger.info(`[EnrollProSync] Lifecycle: fetched ${smartStudents.length} students from SMART feed`);
      let lifecycleUpdated = 0;
      let lifecycleSkippedNoLrn = 0;
      let lifecycleSkippedNoDbStudent = 0;
      let lifecycleSkippedNoEnrollment = 0;
      let lifecycleSkippedNoChange = 0;
      for (const student of smartStudents) {
        const lrn = student.lrn;
        if (!lrn) { lifecycleSkippedNoLrn++; continue; }
        const eosyStatus = String(student.eosyStatus ?? student.status ?? '').toUpperCase();
        const dropOutDate = student.dropOutDate ? new Date(student.dropOutDate) : null;
        const transferOutDate = student.transferOutDate ? new Date(student.transferOutDate) : null;
        const dropOutReason = student.dropOutReason ?? null;
        const schoolYearLabel = student.schoolYear?.yearLabel;
        if (!schoolYearLabel) continue;

        const dbStudent = await prisma.student.findUnique({ where: { lrn }, select: { id: true } });
        if (!dbStudent) { lifecycleSkippedNoDbStudent++; continue; }

        // Match ENROLLED and DROPPED: the stale-roster cleanup above marks
        // transferred-out learners DROPPED (they vanish from the learners feed),
        // so this pass must be able to correct that to TRANSFERRED.
        const enrollment = await prisma.enrollment.findFirst({
          where: { studentId: dbStudent.id, schoolYear: schoolYearLabel, status: { in: ['ENROLLED', 'DROPPED'] } },
          select: { id: true, dropOutDate: true, transferOutDate: true },
        });
        if (!enrollment) { lifecycleSkippedNoEnrollment++; continue; }

        const mappedStatus = mapEpEnrollmentStatus(eosyStatus);
        const updateData: Record<string, any> = {};
        if (mappedStatus === 'DROPPED') {
          updateData.status = 'DROPPED';
          if (dropOutDate && !enrollment.dropOutDate) updateData.dropOutDate = dropOutDate;
          if (dropOutReason) updateData.dropOutReason = dropOutReason;
        } else if (mappedStatus === 'TRANSFERRED') {
          updateData.status = 'TRANSFERRED';
          if (transferOutDate && !enrollment.transferOutDate) updateData.transferOutDate = transferOutDate;
        } else {
          lifecycleSkippedNoChange++;
        }

        if (Object.keys(updateData).length > 0) {
          await prisma.enrollment.update({ where: { id: enrollment.id }, data: updateData });
          lifecycleUpdated++;
        }
      }
      if (lifecycleUpdated > 0) {
        console.log(`[EnrollProSync] Lifecycle: ${lifecycleUpdated} enrollment(s) updated with drop/transfer info`);
      }
      logger.info(`[EnrollProSync] Lifecycle: ${smartStudents.length} total, ${lifecycleUpdated} updated, ${lifecycleSkippedNoLrn} no LRN, ${lifecycleSkippedNoDbStudent} no DB student, ${lifecycleSkippedNoEnrollment} no enrollment, ${lifecycleSkippedNoChange} no change`);
    } catch (err: any) {
      logger.warn(`[EnrollProSync] Lifecycle feed failed (non-fatal): ${err.message}`);
    }

    // The integration learners/SMART feeds exclude applications once they are
    // DROPPED/TRANSFERRED. Reconcile terminal EOSY records separately so those
    // learners are not invisible to SMART. Runs after the stale pass so it can
    // correct a stale TRANSFERRED back to DROPPED.
    try {
      const eosyResult = await reconcileEosyLifecycle({
        schoolYearId,
        schoolYearLabel,
      });
      if (
        eosyResult.updatedEnrollments > 0 ||
        eosyResult.createdEnrollments > 0 ||
        eosyResult.createdStudents > 0 ||
        eosyResult.errors.length > 0
      ) {
        logger.info(
          `[EnrollProSync] EOSY lifecycle: ${eosyResult.terminalRecords} terminal record(s), ` +
            `${eosyResult.updatedEnrollments} updated, ${eosyResult.createdEnrollments} enrollment(s) created, ` +
            `${eosyResult.createdStudents} student(s) created, ${eosyResult.skippedNoSection} no section, ` +
            `${eosyResult.errors.length} error(s)`,
        );
      }
      if (eosyResult.errors.length > 0) {
        logger.warn(
          `[EnrollProSync] EOSY lifecycle: ${eosyResult.errors.length} non-fatal error(s): ` +
            eosyResult.errors.slice(0, 3).join(" | "),
        );
      }
    } catch (err: any) {
      logger.warn(`[EnrollProSync] EOSY lifecycle reconcile failed (non-fatal): ${err.message}`);
    }

    studentsFetched = allLearners.length;
    studentsEnrolled = allLearners.filter((row: any) => String(row?.status ?? '').toUpperCase() === 'ENROLLED').length;

    lastSyncResult = {
      advisoriesSynced,
      studentsFetched,
      studentsEnrolled,
      studentsSynced,
      studentsSkipped,
      studentsDropped,
      teachersMatched,
      errors,
      rolloverBlocked,
    };
    lastSyncAt = new Date();
    
    try {
      await prisma.systemSettings.update({
        where: { id: 'main' },
        data: {
          lastEnrollProSync: lastSyncAt,
          currentSchoolYear: schoolYearLabel,
        }
      });
      const { invalidateSchoolYearCache } = await import("./schoolYearResolver");
      invalidateSchoolYearCache();
    } catch (err: any) {
      logger.warn({ err: err.message }, 'Failed to update system settings after sync');
    }

    logger.debug(
      `[EnrollProSync] ✓ Done: advisories=${advisoriesSynced}, learners=${studentsFetched} fetched, ` +
      `${studentsSynced} updated, ${studentsSkipped} unchanged, ${studentsDropped} dropped, ` +
      `matched=${teachersMatched}, errors=${errors.length}`
    );

    broadcastSyncStatus({
      type: 'ENROLLPRO_SYNC_COMPLETE',
      timestamp: lastSyncAt,
      result: lastSyncResult
    });

    return lastSyncResult;
  } catch (err: any) {
    console.error('[EnrollProSync] Fatal error:', err.message);
    errors.push(`Fatal: ${err.message}`);
    lastSyncResult = {
      advisoriesSynced,
      studentsFetched,
      studentsEnrolled: 0,
      studentsSynced,
      studentsSkipped,
      studentsDropped: 0,
      teachersMatched,
      errors,
      rolloverBlocked,
    };
    
    broadcastSyncStatus({
      type: 'ENROLLPRO_SYNC_FAILED',
      timestamp: new Date(),
      error: err.message
    });

    return lastSyncResult;
  } finally {
    syncRunning = false;
  }
}

// ---------------------------------------------------------------------------
// EOSY terminal-status reconciliation (fallback for feed omissions)
// ---------------------------------------------------------------------------

export interface EosyLifecycleReconcileResult {
  sectionsScanned: number;
  recordsScanned: number;
  terminalRecords: number;
  updatedEnrollments: number;
  createdEnrollments: number;
  createdStudents: number;
  skippedDraft: number;
  skippedNoLrn: number;
  skippedPendingLrn: number;
  skippedNoName: number;
  skippedNoSection: number;
  errors: string[];
}

function parseEosyDate(value: unknown): Date | null {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * EnrollPro's public integration feeds only include active applications.
 * Once a learner is DROPPED/TRANSFERRED, they disappear from those feeds, so
 * the normal sync never sees the terminal state. This pass reads the
 * authenticated EOSY records (the same source the registrar EOSY page uses)
 * and reconciles terminal statuses into SMART.
 *
 * Safe by construction:
 *  - only non-draft terminal records;
 *  - only valid 12-digit LRNs and non-pending LRNs;
 *  - only sections that already exist in SMART (never creates sections);
 *  - idempotent (updates only when status/date/reason differ);
 *  - non-fatal (errors are returned to the caller, not thrown).
 */
export async function reconcileEosyLifecycle(opts: {
  schoolYearId: number;
  schoolYearLabel: string;
  fetchSections?: (schoolYearId?: number) => Promise<any>;
  fetchRecords?: (sectionId: number) => Promise<any>;
}): Promise<EosyLifecycleReconcileResult> {
  const result: EosyLifecycleReconcileResult = {
    sectionsScanned: 0,
    recordsScanned: 0,
    terminalRecords: 0,
    updatedEnrollments: 0,
    createdEnrollments: 0,
    createdStudents: 0,
    skippedDraft: 0,
    skippedNoLrn: 0,
    skippedPendingLrn: 0,
    skippedNoName: 0,
    skippedNoSection: 0,
    errors: [],
  };

  const fetchSections = opts.fetchSections ?? getEnrollProEosySections;
  const fetchRecords = opts.fetchRecords ?? getEnrollProEosySectionRecords;

  const sectionsPayload = await fetchSections(opts.schoolYearId);
  const sections: any[] = Array.isArray(sectionsPayload)
    ? sectionsPayload
    : sectionsPayload?.sections ?? sectionsPayload?.data ?? [];

  for (const section of sections) {
    result.sectionsScanned += 1;
    const sectionId = Number(section?.id ?? section?.sectionId);
    if (!Number.isFinite(sectionId)) {
      result.errors.push(`EOSY section has no numeric id`);
      continue;
    }

    let recordsPayload: any;
    try {
      recordsPayload = await fetchRecords(sectionId);
    } catch (err: any) {
      result.errors.push(`EOSY records failed for section ${sectionId}: ${err.message}`);
      continue;
    }

    const records: any[] = Array.isArray(recordsPayload)
      ? recordsPayload
      : recordsPayload?.records ?? recordsPayload?.data ?? [];

    for (const record of records) {
      result.recordsScanned += 1;
      const application = record?.enrollmentApplication ?? {};
      const learner = application.learner ?? record?.learner ?? {};
      const rawStatus = String(record?.eosyStatus ?? application.status ?? '');
      const mapped = mapEpEnrollmentStatus(rawStatus);
      const hasDropDate = Boolean(record?.dropOutDate);
      const hasTransferDate = Boolean(record?.transferOutDate);

      if (mapped !== 'DROPPED' && mapped !== 'TRANSFERRED' && !hasDropDate && !hasTransferDate) {
        continue;
      }
      if (record?.isDraft === true) {
        result.skippedDraft += 1;
        continue;
      }

      result.terminalRecords += 1;
      const lrn = normalizeLrn(learner.lrn ?? application.lrn ?? record?.lrn);
      if (!isValidLrn(lrn)) {
        result.skippedNoLrn += 1;
        continue;
      }
      if (learner.isPendingLrnCreation === true) {
        result.skippedPendingLrn += 1;
        continue;
      }

      const firstName = String(learner.firstName ?? '').trim();
      const lastName = String(learner.lastName ?? '').trim();
      if (!firstName || !lastName) {
        result.skippedNoName += 1;
        continue;
      }

      const smartSectionName = String(section?.name ?? record?.section?.name ?? '').trim();
      const gradeLevel = mapGradeLevelToEnum(
        section?.gradeLevel ?? record?.gradeLevel ?? application.gradeLevel,
      );
      if (!smartSectionName || !gradeLevel) {
        result.skippedNoSection += 1;
        continue;
      }

      const smartSection = await prisma.section.findFirst({
        where: {
          name: smartSectionName,
          gradeLevel: gradeLevel as GradeLevel,
          schoolYear: opts.schoolYearLabel,
        },
        select: { id: true },
      });
      if (!smartSection) {
        result.skippedNoSection += 1;
        continue;
      }

      const terminalStatus: 'DROPPED' | 'TRANSFERRED' =
        mapped === 'TRANSFERRED' || (hasTransferDate && !hasDropDate)
          ? 'TRANSFERRED'
          : 'DROPPED';
      const dropOutDate = parseEosyDate(record?.dropOutDate);
      const dropOutReason = record?.dropOutReason ? String(record.dropOutReason) : null;
      const transferOutDate = parseEosyDate(record?.transferOutDate);

      let student = await prisma.student.findUnique({
        where: { lrn },
        select: { id: true },
      });

      if (!student) {
        const birthDate = parseEosyDate(learner.birthdate);
        const enrollproId = Number(learner.id);
        try {
          student = await prisma.student.create({
            data: {
              lrn,
              enrollproId: Number.isFinite(enrollproId) ? enrollproId : null,
              firstName,
              middleName: learner.middleName ?? null,
              lastName,
              suffix: learner.extensionName ?? null,
              birthDate,
              gender: learner.sex ?? null,
            },
            select: { id: true },
          });
          result.createdStudents += 1;
        } catch (err: any) {
          result.errors.push(`student create failed for LRN ${lrn}: ${err.message}`);
          continue;
        }
      }

      const existingEnrollments = await prisma.enrollment.findMany({
        where: { studentId: student.id, schoolYear: opts.schoolYearLabel },
        select: {
          id: true,
          sectionId: true,
          status: true,
          dropOutDate: true,
          dropOutReason: true,
          transferOutDate: true,
        },
      });
      const existing =
        existingEnrollments.find((row) => row.sectionId === smartSection.id) ??
        existingEnrollments.find((row) => row.status === 'ENROLLED') ??
        existingEnrollments[0];

      if (existing) {
        const updateData: Record<string, any> = {};
        if (existing.status !== terminalStatus) updateData.status = terminalStatus;
        if (terminalStatus === 'DROPPED') {
          if (
            dropOutDate &&
            (!existing.dropOutDate || existing.dropOutDate.getTime() !== dropOutDate.getTime())
          ) {
            updateData.dropOutDate = dropOutDate;
          }
          if (dropOutReason && dropOutReason !== existing.dropOutReason) {
            updateData.dropOutReason = dropOutReason;
          }
        } else if (
          transferOutDate &&
          (!existing.transferOutDate || existing.transferOutDate.getTime() !== transferOutDate.getTime())
        ) {
          updateData.transferOutDate = transferOutDate;
        }

        if (Object.keys(updateData).length > 0) {
          try {
            await prisma.enrollment.update({ where: { id: existing.id }, data: updateData });
            result.updatedEnrollments += 1;
          } catch (err: any) {
            result.errors.push(`enrollment update failed for LRN ${lrn}: ${err.message}`);
          }
        }
        continue;
      }

      const snapshotSource = {
        lrn,
        firstName,
        middleName: learner.middleName ?? null,
        lastName,
        suffix: learner.extensionName ?? null,
        birthDate: learner.birthdate ?? null,
        gender: learner.sex ?? null,
        address: null,
        barangay: null,
        city: null,
        province: null,
        guardianName: null,
        guardianContact: null,
        fatherName: null,
        fatherContact: null,
        motherName: null,
        motherContact: null,
        religion: null,
        motherTongue: null,
        ipCommunity: null,
        is4PsBeneficiary: null,
        disability: null,
        isBalikAral: null,
        previousSchool: application.previousSchool ?? null,
        lastGradeCompleted: learner.lastGradeLevel ?? null,
        transferCertNo: null,
        originatingSchoolId: null,
        previousGenAve: learner.previousGenAve ?? null,
        hasPsa: learner.hasPsaBirthCertificate ?? null,
      };

      try {
        await prisma.enrollment.create({
          data: {
            studentId: student.id,
            sectionId: smartSection.id,
            schoolYear: opts.schoolYearLabel,
            status: terminalStatus,
            dropOutDate: terminalStatus === 'DROPPED' ? dropOutDate : null,
            dropOutReason: terminalStatus === 'DROPPED' ? dropOutReason : null,
            transferOutDate: terminalStatus === 'TRANSFERRED' ? transferOutDate : null,
            profileSnapshot: createProfileSnapshot(snapshotSource) as any,
          },
        });
        result.createdEnrollments += 1;
      } catch (err: any) {
        result.errors.push(`enrollment create failed for LRN ${lrn}: ${err.message}`);
      }
    }
  }

  if (
    result.updatedEnrollments > 0 ||
    result.createdEnrollments > 0 ||
    result.createdStudents > 0
  ) {
    await createAuditLog(
      AuditAction.UPDATE,
      { id: null, role: 'SYSTEM', firstName: 'EnrollPro', lastName: 'EOSY' },
      'Enrollment',
      'SYNC',
      `EOSY lifecycle reconcile ${opts.schoolYearLabel}: ${result.updatedEnrollments} updated, ` +
        `${result.createdEnrollments} enrollment(s) created, ${result.createdStudents} student(s) created`,
      undefined,
      AuditSeverity.WARNING,
    ).catch(() => {});
  }

  return result;
}

// ---------------------------------------------------------------------------
// Transferee enrichment pass
// ---------------------------------------------------------------------------

export interface TransfereeSyncResult {
  transfereesTagged: number;
  unmatched: Array<{ lrn: string; reason: string }>;
  applicationRefsPersisted: number;
  detailsUpdated: number;
  generatedAt: string | null;
  status: "success" | "stale";
}

export interface TransfereeSyncStatus {
  at: string | null;
  generatedAt: string | null;
  status: "success" | "stale" | "never";
  tagged: number;
  unmatched: number;
}

let lastSyncTaggedLrns = new Set<string>();
let lastTransfereeSyncStatus: TransfereeSyncStatus = {
  at: null,
  generatedAt: null,
  status: "never",
  tagged: 0,
  unmatched: 0,
};

/** LRNs tagged as transferees by the most recent sync pass (module state). */
export function getSyncTaggedTransfereeLrns(): Set<string> {
  return lastSyncTaggedLrns;
}

/** Last transferee-feed outcome — retained across failures for staleness display. */
export function getTransfereeSyncStatus(): TransfereeSyncStatus {
  return lastTransfereeSyncStatus;
}

/**
 * Enrichment pass that tags transferee enrollments with transferInDate and persists the
 * transferee-details contract fields (v1.1, 2026-09-29). Runs AFTER the main EnrollPro
 * sync. Never creates Students or Enrollments, and never deletes anything.
 *
 * Validation follows the 2026-09-11 "SMART Transferee Enrollment Handoff" and the
 * 2026-09-29 v1.1 details contract:
 *  - the feed must be scoped to the resolved school year (id + label must agree);
 *  - only OFFICIALLY_ENROLLED rows with a section and a Grade 7-10 level are activated;
 *  - the LRN must be exactly 12 digits (otherwise quarantined into `unmatched`);
 *  - transferInDate is set only when currently null (registrar corrections win);
 *  - previous-school fields (school name/ID, TC no., last grade, previous average) fill
 *    nulls only — registrar-entered values are never overwritten;
 *  - eligibility/back-subject/document flags are feed-owned and refreshed when they change.
 * On any failure the last known state is retained and marked `stale`.
 */
export async function syncTransferees(): Promise<TransfereeSyncResult> {
  const result: TransfereeSyncResult = {
    transfereesTagged: 0,
    unmatched: [],
    applicationRefsPersisted: 0,
    detailsUpdated: 0,
    generatedAt: null,
    status: "success",
  };
  lastSyncTaggedLrns = new Set();

  try {
    const { getSmartTransferees } = await import('./enrollproClient');
    const { getActiveSchoolYear } = await import('./schoolYearResolver');

    const activeYear = await getActiveSchoolYear();
    const currentSY = activeYear.label;
    const enrollproSchoolYearId = activeYear.externalId ?? undefined;

    const feed = await getSmartTransferees({
      schoolYearId: enrollproSchoolYearId,
      schoolYearLabel: currentSY,
    });
    result.generatedAt = feed.generatedAt;

    logger.info(
      `[syncTransferees] Fetched ${feed.data.length} transferee records from EnrollPro ` +
      `(SY ${currentSY}${enrollproSchoolYearId ? `, EP id ${enrollproSchoolYearId}` : ''}, ` +
      `contract=${feed.contractVersion ?? 'unknown'}, generatedAt=${feed.generatedAt ?? 'n/a'})`,
    );

    for (const record of feed.data) {
      try {
        const schoolYearLabel = record.schoolYear?.yearLabel;
        if (schoolYearLabel && schoolYearLabel !== currentSY) continue;

        // The feed is expected to publish only OFFICIALLY_ENROLLED rows — skip defensively.
        if (!isOfficiallyEnrolled(record.enrollmentStatus)) continue;

        const lrn = normalizeLrn(record.lrn);
        if (!lrn) continue;

        if (!isValidLrn(lrn)) {
          result.unmatched.push({ lrn, reason: "Invalid LRN — must be exactly 12 digits" });
          continue;
        }
        if (record.isPendingLrn) {
          result.unmatched.push({ lrn, reason: "Pending LRN — skipped" });
          continue;
        }

        if (!mapGradeLevelToEnum(record.gradeLevel)) {
          result.unmatched.push({ lrn, reason: "Grade level outside Grade 7-10" });
          continue;
        }

        if (record.section?.id == null && !record.section?.name) {
          result.unmatched.push({ lrn, reason: "No official section assigned" });
          continue;
        }

        const student = await prisma.student.findUnique({
          where: { lrn },
          select: {
            id: true,
            previousSchool: true,
            originatingSchoolId: true,
            transferCertNo: true,
            lastGradeCompleted: true,
            previousGenAve: true,
            hasPsa: true,
          },
        });
        if (!student) {
          result.unmatched.push({ lrn, reason: "Student not found in SMART DB" });
          continue;
        }

        const enrollment = await prisma.enrollment.findFirst({
          where: {
            studentId: student.id,
            schoolYear: currentSY,
            status: 'ENROLLED',
          },
          orderBy: { updatedAt: 'desc' },
        });
        if (!enrollment) {
          result.unmatched.push({ lrn, reason: "No ENROLLED enrollment for current SY" });
          continue;
        }

        // Previous-school fields — fill nulls only; registrar-entered values win.
        const studentData: {
          previousSchool?: string;
          originatingSchoolId?: string;
          transferCertNo?: string;
          lastGradeCompleted?: string;
          previousGenAve?: number;
          hasPsa?: boolean;
        } = {};
        if (student.previousSchool == null) {
          const value = sanitizeOptionalText(record.previousSchoolName);
          if (value) studentData.previousSchool = value;
        }
        if (student.originatingSchoolId == null) {
          const value = sanitizeOptionalText(record.originatingSchoolId);
          if (value) studentData.originatingSchoolId = value;
        }
        if (student.transferCertNo == null) {
          const value = sanitizeOptionalText(record.transferCertificateNo);
          if (value) studentData.transferCertNo = value;
        }
        if (student.lastGradeCompleted == null) {
          const value = sanitizeOptionalText(record.lastGradeCompleted);
          if (value) studentData.lastGradeCompleted = value;
        }
        if (student.previousGenAve == null) {
          const value = sanitizeOptionalNumber(record.previousGenAve);
          if (value != null) studentData.previousGenAve = value;
        }

        // Eligibility / back subjects / document flags — feed-owned (no registrar editor),
        // refreshed only when the value actually changes.
        const enrollmentData: {
          transferInDate?: Date;
          enrollproApplicationId?: string;
          sf9EligibilityStatus?: Sf9EligibilityStatusValue;
          conditionalSubjectCodes?: string[];
          hasSf9?: boolean;
          isTemporarilyEnrolled?: boolean;
          transfereeDetailsSyncedAt?: Date;
        } = {};

        const applicationId =
          record.enrollmentApplicationId != null ? String(record.enrollmentApplicationId) : null;

        if (enrollment.transferInDate == null && record.enrolledAt) {
          const enrolledAt = new Date(record.enrolledAt);
          if (!Number.isNaN(enrolledAt.getTime())) enrollmentData.transferInDate = enrolledAt;
        }
        if (applicationId && enrollment.enrollproApplicationId !== applicationId) {
          enrollmentData.enrollproApplicationId = applicationId;
        }

        const eligibility = sanitizeSf9EligibilityStatus(record.sf9EligibilityStatus);
        if (eligibility && enrollment.sf9EligibilityStatus !== eligibility) {
          enrollmentData.sf9EligibilityStatus = eligibility;
        }

        const conditionalSubjectCodes = sanitizeConditionalSubjectCodes(record.conditionalSubjectCodes);
        if (
          conditionalSubjectCodes &&
          JSON.stringify(conditionalSubjectCodes) !== JSON.stringify(enrollment.conditionalSubjectCodes)
        ) {
          enrollmentData.conditionalSubjectCodes = conditionalSubjectCodes;
        }

        const hasSf9 = sanitizeOptionalBoolean(record.hasSf9);
        if (hasSf9 != null && enrollment.hasSf9 !== hasSf9) {
          enrollmentData.hasSf9 = hasSf9;
        }

        const hasPsa = sanitizeOptionalBoolean(record.hasPsa);
        if (hasPsa != null && student.hasPsa !== hasPsa) {
          studentData.hasPsa = hasPsa;
        }

        const isTemporarilyEnrolled = sanitizeOptionalBoolean(record.isTemporarilyEnrolled);
        if (isTemporarilyEnrolled != null && enrollment.isTemporarilyEnrolled !== isTemporarilyEnrolled) {
          enrollmentData.isTemporarilyEnrolled = isTemporarilyEnrolled;
        }

        const detailsApplied =
          Object.keys(studentData).length > 0 ||
          enrollmentData.sf9EligibilityStatus !== undefined ||
          enrollmentData.conditionalSubjectCodes !== undefined ||
          enrollmentData.hasSf9 !== undefined ||
          enrollmentData.isTemporarilyEnrolled !== undefined;
        if (detailsApplied) {
          enrollmentData.transfereeDetailsSyncedAt = new Date();
          result.detailsUpdated++;
        }

        const updates: Prisma.PrismaPromise<unknown>[] = [];
        if (Object.keys(studentData).length > 0) {
          updates.push(prisma.student.update({ where: { id: student.id }, data: studentData }));
        }
        if (Object.keys(enrollmentData).length > 0) {
          updates.push(prisma.enrollment.update({ where: { id: enrollment.id }, data: enrollmentData }));
        }
        if (updates.length > 0) {
          await prisma.$transaction(updates);
          if (enrollmentData.transferInDate) {
            result.transfereesTagged++;
            lastSyncTaggedLrns.add(lrn);
          }
          if (enrollmentData.enrollproApplicationId) result.applicationRefsPersisted++;
        }
      } catch (itemErr: any) {
        logger.warn(`[syncTransferees] Error processing LRN ${record.lrn}: ${itemErr.message}`);
      }
    }

    lastTransfereeSyncStatus = {
      at: new Date().toISOString(),
      generatedAt: result.generatedAt,
      status: "success",
      tagged: result.transfereesTagged,
      unmatched: result.unmatched.length,
    };

    logger.info(
      `[syncTransferees] Done: ${result.transfereesTagged} tagged, ` +
      `${result.applicationRefsPersisted} app refs, ${result.detailsUpdated} detail updates, ` +
      `${result.unmatched.length} unmatched`,
    );
  } catch (err: any) {
    const previous = lastTransfereeSyncStatus;
    result.status = "stale";
    lastTransfereeSyncStatus = {
      at: new Date().toISOString(),
      generatedAt: previous.generatedAt,
      status: "stale",
      tagged: previous.tagged,
      unmatched: previous.unmatched,
    };
    logger.warn(
      `[syncTransferees] Failed (non-fatal) — retained last known roster as stale: ${err.message}`,
    );
  }

  return result;
}
