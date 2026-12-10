/**
 * aimsScoreSync.ts — AIMS score sync (Step 5 of the unified sync cycle).
 *
 * For each ClassAssignment where aimsCourseId != null:
 *   1. GET /public/courses/:id/scores from AIMS
 *   2. Date-bin gradedAt → T1/T2/T3 using SystemSettings term end dates
 *   3. Dedup: keep latest attempt per (enrollproId, assessmentId)
 *   4. Match students by Student.enrollproId (with live fallback)
 *   5. Upsert AimsScore rows (idempotent)
 *   6. Stale sweep: remove non-imported scores absent from current pull
 *
 * Fail-soft: AIMS offline = skipped step, never breaks the sync cycle.
 */

import { Term } from '@prisma/client';
import { prisma } from './prisma';
import { logger } from './logger';
import {
  isAimsConfigured,
  getAimsPublicScores,
  AIMS_SYNC_FETCH_OPTS,
} from './aimsClient';
import { getEnrollProStudentDetail } from './enrollproClient';
import { getExternalState } from './externalState';
import { aimsPublicScoresSchema } from '../schemas/aims';
import type { AimsPublicScoresPayload } from '../schemas/aims';
import { resolveCurrentTerm } from '../routes/grades-sub/helpers';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AimsSyncResult {
  status: 'ok' | 'partial' | 'skipped' | 'offline';
  coursesSynced: number;
  scoresUpserted: number;
  unmatched: Array<{ classAssignmentId: string; enrollproId: number | null; studentName: string; studentEmail: string | null }>;
  lastSyncedAt: string | null;
  reason?: string;
  /** Rows carrying `termIndex: 4` (QUARTERS) — preserved upstream, not imported. */
  skippedUnsupportedTerm?: number;
  /** Rows whose explicit `termIndex` names a term after the live active term. */
  skippedFutureTerm?: number;
}

export interface TermEndDates {
  t1EndDate: Date | null;
  t2EndDate: Date | null;
  t3EndDate: Date | null;
}

interface CourseProcessResult {
  scoresUpserted: number;
  unmatched: Array<{ classAssignmentId: string; enrollproId: number | null; studentName: string; studentEmail: string | null }>;
  skippedUnsupportedTerm?: number;
  skippedFutureTerm?: number;
}

// ---------------------------------------------------------------------------
// Helpers (exported for unit tests)
// ---------------------------------------------------------------------------

export function binTerm(gradedAt: Date, endDates: TermEndDates): Term | null {
  if (!endDates.t1EndDate && !endDates.t2EndDate && !endDates.t3EndDate) {
    return null; // No term dates configured
  }

  if (endDates.t1EndDate && gradedAt <= endDates.t1EndDate) return 'T1';
  if (endDates.t2EndDate && gradedAt <= endDates.t2EndDate) return 'T2';
  if (endDates.t3EndDate && gradedAt <= endDates.t3EndDate) return 'T3';

  return null; // After all term end dates
}

const TERM_RANK: Record<Term, number> = { T1: 1, T2: 2, T3: 3 };

export function asTerm(value: string | null | undefined): Term | null {
  return value === 'T1' || value === 'T2' || value === 'T3' ? value : null;
}

/**
 * AIMS leaves `termIndex` null for quiz rows created before term stamping (or
 * when EnrollPro was offline at grade time). Date-binning those rows against
 * SMART's local term dates can file a current-term quiz into a *future* term —
 * e.g. a Quiz 1 graded today while EnrollPro's active term is still T1 but
 * `t1EndDate` has already passed. The live active term is authoritative: a
 * null-termIndex row may never land after it. Historical rows binned into the
 * active term or an earlier one are left untouched.
 */
export function clampToActiveTerm(term: Term | null, activeTerm?: Term | null): Term | null {
  if (!term || !activeTerm) return term;
  return TERM_RANK[term] > TERM_RANK[activeTerm] ? activeTerm : term;
}

/**
 * A row whose explicit `termIndex` (1..3) names a term after the live active
 * term is not written: the active term is authoritative, and stamping a grade
 * into a term that has not started is unrecoverable. Without a live active term
 * the row is left on the existing path (never guessed).
 */
export function isFutureExplicitTerm(
  termIndex: number | null | undefined,
  activeTerm?: Term | null,
): boolean {
  if (termIndex !== 1 && termIndex !== 2 && termIndex !== 3) return false;
  if (!activeTerm) return false;
  return TERM_RANK[`T${termIndex}` as Term] > TERM_RANK[activeTerm];
}

/**
 * Pick the best attempt per learner/assessment.
 * AIMS defines no official attempt; its gradebook uses the highest score among
 * GRADED/RETURNED attempts. Identity is the AIMS `userId` (stable UUID), not the
 * year-scoped `enrollproId`: keying on `enrollproId` splits one learner into two
 * winners when AIMS renumbers it, and the `(classAssignment, studentId,
 * assessmentId)` unique index then makes the result last-write-wins.
 * Tie-break: latest gradedAt. `submissionId` of the winner is stored for provenance.
 */
export function dedupLatestAttempt(rows: AimsPublicScoresPayload['rows']): AimsPublicScoresPayload['rows'] {
  const byKey = new Map<string, AimsPublicScoresPayload['rows'][number]>();

  for (const row of rows) {
    if (!row.gradedAt) continue; // Skip ungraded
    const key = `${row.userId}:${row.assessmentId}`;
    const existing = byKey.get(key);

    if (!existing) {
      byKey.set(key, row);
      continue;
    }

    // Highest score wins; tie-break by gradedAt.
    if (row.score > existing.score) {
      byKey.set(key, row);
    } else if (row.score === existing.score) {
      const existingDate = new Date(existing.gradedAt!).getTime();
      const currentDate = new Date(row.gradedAt!).getTime();
      if (currentDate > existingDate) {
        byKey.set(key, row);
      }
    }
  }

  return Array.from(byKey.values());
}

// ---------------------------------------------------------------------------
// Testable inner processor (exported for lib-level tests)
// ---------------------------------------------------------------------------

/**
 * Process validated AIMS score data for a single class assignment.
 * Extracted from the sync loop so tests can inject fabricated AIMS payloads
 * without hitting the real AIMS API or running the full sync cycle.
 *
 * @param classAssignmentId - The SMART class assignment ID
 * @param validatedData - Already-validated AIMS scores payload
 * @param termEndDates - Term date boundaries for binning
 * @param epResolveCache - Per-run cache for EnrollPro student lookups (avoids N× API calls)
 * @param opts.activeTerm - Live EnrollPro active term; clamps date-binned null-termIndex rows
 */
export async function processAimsCourseData(
  classAssignmentId: string,
  validatedData: AimsPublicScoresPayload,
  termEndDates: TermEndDates,
  epResolveCache?: Map<number, { id: string; enrollproId: number | null; aimsUserId: string | null } | null>,
  opts?: { activeTerm?: Term | null },
): Promise<CourseProcessResult> {
  const localCache =
    epResolveCache ?? new Map<number, { id: string; enrollproId: number | null; aimsUserId: string | null } | null>();
  const unmatched: CourseProcessResult['unmatched'] = [];
  let scoresUpserted = 0;

  // Cache course metadata for the read endpoint
  const { syncCache } = await import('./syncCache');
  syncCache.set(`aims:course:${validatedData.course.id}`, validatedData.course, 3600_000);
  syncCache.set(`aims:weights:${validatedData.course.id}`, validatedData.weights, 3600_000);

  // ⚠️ NEVER add ?termIndex= to the scores pull — our stale-sweep deletes non-imported
  // rows absent from the current pull. A term-filtered pull would wipe other terms' rows.
  // Always pull ALL rows and bin locally using termIndex (preferred) or date (fallback).

  // 4. Dedup: latest attempt per (enrollproId, assessmentId)
  const dedupedRows = dedupLatestAttempt(validatedData.rows);

  // P0-1 FIX: Build sweep key-set from ALL deduped rows, BEFORE binning.
  // Binning only decides WHERE a row lands, not whether it still exists upstream.
  const currentAssessmentIds = new Set(dedupedRows.map(r => r.assessmentId));
  let unbinnedCount = 0;
  let skippedUnsupportedTerm = 0;
  let skippedFutureTerm = 0;

  // 5. Process each deduped row
  for (const row of dedupedRows) {
    const gradedAt = row.gradedAt ? new Date(row.gradedAt) : null;
    if (!gradedAt) continue;

    // AIMS QUARTERS uses termIndex 4. SMART is 3-term today: skip the row and
    // leave it upstream. Never fall through to date binning — that would file a
    // Q4 grade under T3. The sweep key-set includes it, so existing rows stay.
    if (row.termIndex === 4) {
      skippedUnsupportedTerm++;
      continue;
    }

    // A term later than the live active term cannot be graded yet: skip the row
    // and leave it upstream. The sweep key-set includes it, so any existing row
    // stays put instead of being deleted.
    if (isFutureExplicitTerm(row.termIndex, opts?.activeTerm)) {
      skippedFutureTerm++;
      continue;
    }

    // termIndex is authoritative when present (active EP term at grade time).
    // Null = pre-feature row or EP offline at grade time → fall back to date binning.
    // Never let the fallback push the row past the live active term (stale local
    // term-end dates otherwise hide the quiz in the next term).
    const term = row.termIndex === 1 || row.termIndex === 2 || row.termIndex === 3
      ? (`T${row.termIndex}` as Term)
      : clampToActiveTerm(binTerm(gradedAt, termEndDates), opts?.activeTerm);
    if (!term) {
      unbinnedCount++;
      continue;
    }

    // Match by EnrollPro id first; then by the stable AIMS userId mapping.
    let student: { id: string; enrollproId: number | null; aimsUserId: string | null } | null = null;
    if (row.enrollproId != null) {
      student = await prisma.student.findUnique({
        where: { enrollproId: row.enrollproId },
        select: { id: true, enrollproId: true, aimsUserId: true },
      });
    }
    if (!student && row.userId) {
      student = await prisma.student.findUnique({
        where: { aimsUserId: row.userId },
        select: { id: true, enrollproId: true, aimsUserId: true },
      });
    }

    // P1-4 FIX: Live EnrollPro fallback with per-run cache.
    if (!student && row.enrollproId != null) {
      if (!localCache.has(row.enrollproId)) {
        let resolved: { id: string; enrollproId: number | null; aimsUserId: string | null } | null = null;
        try {
          const epDetail = await getEnrollProStudentDetail(row.enrollproId);
          if (epDetail?.lrn) {
            const found = await prisma.student.findUnique({
              where: { lrn: epDetail.lrn },
              select: { id: true, enrollproId: true, aimsUserId: true },
            });
            if (found) {
              await prisma.student.update({
                where: { id: found.id },
                data: { enrollproId: row.enrollproId },
              }).catch(() => {}); // Non-fatal if unique constraint fails
              resolved = found;
            }
          }
        } catch {
          // Non-fatal — student just stays unmatched
        }
        localCache.set(row.enrollproId, resolved);
      }
      const cached = localCache.get(row.enrollproId);
      if (cached) student = cached;
    }

    if (!student) {
      unmatched.push({
        classAssignmentId,
        enrollproId: row.enrollproId,
        studentName: row.studentName,
        studentEmail: row.studentEmail,
      });
      continue;
    }

    // Bind the stable AIMS userId once. A different UUID is a conflict: keep
    // the stored binding and log it, never overwrite silently.
    if (row.userId) {
      if (!student.aimsUserId) {
        await prisma.student.update({
          where: { id: student.id },
          data: { aimsUserId: row.userId },
        }).catch((err: any) => {
          logger.warn(
            `[AimsSync] Failed to bind AIMS userId for student ${student!.id}: ${err.message}`,
          );
        });
        student.aimsUserId = row.userId;
      } else if (student.aimsUserId !== row.userId) {
        logger.warn(
          `[AimsSync] AIMS userId conflict for student ${student.id}: ` +
            `stored ${student.aimsUserId}, row ${row.userId}. Keeping the stored binding.`,
        );
      }
    }

    // `enrollproId` is year-scoped; a mismatch is reported, never written back.
    if (row.enrollproId != null && student.enrollproId != null && student.enrollproId !== row.enrollproId) {
      logger.warn(
        `[AimsSync] EnrollPro id mismatch for student ${student.id}: ` +
          `stored ${student.enrollproId}, AIMS row ${row.enrollproId}. AIMS userId is authoritative.`,
      );
    }

    // 6. Upsert AimsScore
    try {
      await prisma.aimsScore.upsert({
        where: {
          classAssignmentId_studentId_assessmentId: {
            classAssignmentId,
            studentId: student.id,
            assessmentId: row.assessmentId,
          },
        },
        update: {
          term,
          assessmentTitle: row.quizTitle,
          type: row.type,
          category: row.category,
          score: row.score,
          pointsEarned: row.pointsEarned,
          maxPoints: row.maxPoints,
          isRemedial: row.isRemedial,
          attemptNumber: row.attemptNumber,
          submissionId: row.submissionId,
          gradedAt,
          syncedAt: new Date(),
        },
        create: {
          classAssignmentId,
          studentId: student.id,
          term,
          assessmentId: row.assessmentId,
          assessmentTitle: row.quizTitle,
          type: row.type,
          category: row.category,
          score: row.score,
          pointsEarned: row.pointsEarned,
          maxPoints: row.maxPoints,
          isRemedial: row.isRemedial,
          attemptNumber: row.attemptNumber,
          submissionId: row.submissionId,
          gradedAt,
        },
      });
      scoresUpserted++;
    } catch (upsertErr: any) {
      logger.warn(`[AimsSync] Upsert failed for ${row.assessmentId}/${row.enrollproId}: ${upsertErr.message}`);
    }
  }

  // 7. Stale sweep: delete non-imported scores absent from current pull
  const staleScores = await prisma.aimsScore.findMany({
    where: {
      classAssignmentId,
      assessmentId: { notIn: Array.from(currentAssessmentIds) },
      importedAt: null, // Never delete imported rows (provenance)
    },
    select: { id: true },
  });

  if (staleScores.length > 0) {
    await prisma.aimsScore.deleteMany({
      where: { id: { in: staleScores.map(s => s.id) } },
    });
    logger.debug(`[AimsSync] Swept ${staleScores.length} stale non-imported scores for ${classAssignmentId}`);
  }

  if (unbinnedCount > 0) {
    logger.debug(`[AimsSync] ${unbinnedCount} rows skipped (gradedAt outside term windows) for ${classAssignmentId}`);
  }

  if (skippedUnsupportedTerm > 0) {
    logger.warn(
      `[AimsSync] ${skippedUnsupportedTerm} termIndex=4 (QUARTERS) row(s) skipped for ${classAssignmentId} — SMART is 3-term`,
    );
  }

  if (skippedFutureTerm > 0) {
    logger.warn(
      `[AimsSync] ${skippedFutureTerm} row(s) skipped for ${classAssignmentId} — termIndex is later than the active term`,
    );
  }

  return { scoresUpserted, unmatched, skippedUnsupportedTerm, skippedFutureTerm };
}

// ---------------------------------------------------------------------------
// Single-course sync (P2-1: fire-and-forget from link route)
// ---------------------------------------------------------------------------

/**
 * Sync AIMS scores for a single class assignment.
 * Used by the link route to trigger an immediate per-course sync
 * without spinning the entire unified cycle.
 */
export async function syncAimsScoresForAssignment(classAssignmentId: string): Promise<CourseProcessResult> {
  if (!isAimsConfigured()) {
    return { scoresUpserted: 0, unmatched: [] };
  }

  const assignment = await prisma.classAssignment.findUnique({
    where: { id: classAssignmentId },
    select: { aimsCourseId: true },
  });
  if (!assignment?.aimsCourseId) {
    return { scoresUpserted: 0, unmatched: [] };
  }

  const scoresData = await getAimsPublicScores(assignment.aimsCourseId);
  if (!scoresData) return { scoresUpserted: 0, unmatched: [] };

  const parsed = aimsPublicScoresSchema.safeParse(scoresData);
  if (!parsed.success) return { scoresUpserted: 0, unmatched: [] };

  const settings = await prisma.systemSettings.findUnique({
    where: { id: 'main' },
    select: { t1EndDate: true, t2EndDate: true, t3EndDate: true },
  });

  const termEndDates: TermEndDates = {
    t1EndDate: settings?.t1EndDate ?? null,
    t2EndDate: settings?.t2EndDate ?? null,
    t3EndDate: settings?.t3EndDate ?? null,
  };

  const activeTerm = asTerm(await resolveCurrentTerm().catch(() => null));
  return processAimsCourseData(classAssignmentId, parsed.data, termEndDates, undefined, { activeTerm });
}

// ---------------------------------------------------------------------------
// Full sync cycle (all linked courses)
// ---------------------------------------------------------------------------

export async function runAimsScoreSync(): Promise<AimsSyncResult> {
  if (!isAimsConfigured()) {
    return { status: 'skipped', coursesSynced: 0, scoresUpserted: 0, unmatched: [], lastSyncedAt: null, reason: 'not-configured' };
  }

  // Fail-soft skip: when AIMS is known down, do not pay a timeout per course every
  // cycle. One probe is allowed per retry window so recovery is detected.
  const aimsRetryMs = parseInt(process.env.AIMS_RETRY_MS ?? '300000', 10);
  const aimsState = getExternalState('aims');
  if (aimsState.status === 'down' && Date.now() - aimsState.lastCheckAt < aimsRetryMs) {
    return { status: 'offline', coursesSynced: 0, scoresUpserted: 0, unmatched: [], lastSyncedAt: null, reason: 'aims-down-skip' };
  }

  const allUnmatched: AimsSyncResult['unmatched'] = [];
  let coursesSynced = 0;
  let scoresUpserted = 0;
  let skippedUnsupportedTerm = 0;
  let skippedFutureTerm = 0;

  try {
    // 1. Find all linked class assignments
    const linkedAssignments = await prisma.classAssignment.findMany({
      where: { aimsCourseId: { not: null } },
      include: {
        section: { select: { name: true } },
        subject: { select: { name: true } },
      },
    });

    if (linkedAssignments.length === 0) {
      return { status: 'skipped', coursesSynced: 0, scoresUpserted: 0, unmatched: [], lastSyncedAt: null, reason: 'no-linked-courses' };
    }

    // 2. Read term end dates from SystemSettings
    const settings = await prisma.systemSettings.findUnique({
      where: { id: 'main' },
      select: { t1EndDate: true, t2EndDate: true, t3EndDate: true },
    });

    const termEndDates: TermEndDates = {
      t1EndDate: settings?.t1EndDate ?? null,
      t2EndDate: settings?.t2EndDate ?? null,
      t3EndDate: settings?.t3EndDate ?? null,
    };

    // P1-4: Per-run cache shared across all courses (avoids repeated EP calls)
    const epResolveCache = new Map<number, { id: string; enrollproId: number | null; aimsUserId: string | null } | null>();

    // Live active term — clamps null-termIndex rows so they never land in a
    // future term when SMART's local term dates lag EnrollPro.
    const activeTerm = asTerm(await resolveCurrentTerm().catch(() => null));

    // 3. Process each linked assignment
    for (const assignment of linkedAssignments) {
      if (getExternalState('aims').status === 'down') {
        logger.debug('[AimsSync] AIMS marked down — skipping remaining courses this cycle');
        break;
      }
      const courseId = assignment.aimsCourseId!;
      const classAssignmentId = assignment.id;

      try {
        const scoresData = await getAimsPublicScores(courseId, AIMS_SYNC_FETCH_OPTS);

        if (!scoresData) {
          logger.warn(`[AimsSync] Course ${courseId} returned null (404 or error) for assignment ${classAssignmentId}`);
          continue;
        }

        // Validate response
        const parsed = aimsPublicScoresSchema.safeParse(scoresData);
        if (!parsed.success) {
          logger.warn(`[AimsSync] Invalid scores response for course ${courseId}: ${parsed.error.issues.map(i => i.message).join('; ')}`);
          continue;
        }

        const result = await processAimsCourseData(classAssignmentId, parsed.data, termEndDates, epResolveCache, { activeTerm });
        scoresUpserted += result.scoresUpserted;
        skippedUnsupportedTerm += result.skippedUnsupportedTerm ?? 0;
        skippedFutureTerm += result.skippedFutureTerm ?? 0;
        allUnmatched.push(...result.unmatched);
        coursesSynced++;
      } catch (courseErr: any) {
        logger.warn(`[AimsSync] Failed for course ${courseId} (assignment ${classAssignmentId}): ${courseErr.message}`);
        // Continue to next course — per-course isolation
      }
    }

    const lastSyncedAt = new Date().toISOString();

    return {
      status: coursesSynced > 0 ? (allUnmatched.length > 0 ? 'partial' : 'ok') : 'offline',
      coursesSynced,
      scoresUpserted,
      skippedUnsupportedTerm,
      skippedFutureTerm,
      unmatched: allUnmatched,
      lastSyncedAt,
    };
  } catch (err: any) {
    logger.error('[AimsSync] Fatal error:', err.message);
    return {
      status: 'offline',
      coursesSynced,
      scoresUpserted,
      skippedUnsupportedTerm,
      skippedFutureTerm,
      unmatched: allUnmatched,
      lastSyncedAt: null,
    };
  }
}
