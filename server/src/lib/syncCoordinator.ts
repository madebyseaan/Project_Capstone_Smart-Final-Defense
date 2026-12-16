/**
 * syncCoordinator.ts
 *
 * Unified sync coordinator — the SINGLE entry point for all background sync.
 * Replaces the previous triple-scheduler pattern that caused race conditions
 * and inconsistent data.
 *
 * Responsibilities:
 *  1. Runs EnrollPro sync → Atlas sync → Branding sync in correct order
 *  2. Maintains a global lock (no overlapping runs)
 *  3. Broadcasts SSE events so frontend auto-refreshes
 *  4. Exposes status/result for admin dashboard
 *  5. Supports immediate trigger (webhook, manual admin action)
 *
 * Call startUnifiedSyncScheduler() once on server boot. That's it.
 */

import { runEnrollProSync, syncTransferees, getEnrollProSyncStatus } from './enrollproSync';
import { runAtlasSync, getSyncStatus as getAtlasSyncStatus } from './atlasSync';
import {
  syncAtlasAssignmentChanges,
  type AtlasLoadHistorySummary,
} from './atlasAssignmentChanges';
import type { AtlasClassificationSyncSummary } from './subjectClassificationSync';
import { syncEnrollProBranding } from './enrollproBrandingSync';
import { runStudentProfileSync } from './studentProfileSync';
import { runPruneFromLiveSources } from './prune';
import { broadcastSyncStatus } from './sseManager';
import { prisma } from './prisma';
import { invalidatePrefix, warmEosyCaches } from './syncCache';
import { runWithSyncTimeout } from './enrollproClient';
import { setExternalRecoveryHandler } from './externalState';
import { broadcastSseEvent } from './sseManager';
import { getAtlasBaseUrl, getEnrollProBaseUrl } from '../config/services';

// ---------------------------------------------------------------------------
// P2-2: EnrollPro recovery guard.
// The moment EnrollPro is reachable again, drop scope caches (school year) and
// trigger an immediate sync — SMART must never keep serving a stale scope after
// EnrollPro comes back (rollover safety invariant I3).
// ---------------------------------------------------------------------------
setExternalRecoveryHandler((system) => {
  if (system !== 'enrollpro') return;
  invalidatePrefix('enrollpro:schoolYear:');
  broadcastSseEvent('DEPENDENCY_RECONNECTED', {
    system: 'enrollpro',
    timestamp: new Date().toISOString(),
  });
  triggerImmediateSync('enrollpro-reconnect');
});
import { logger } from './logger';
import { runAimsScoreSync, type AimsSyncResult } from './aimsScoreSync';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------
const DEFAULT_INTERVAL_MS = 300000; // 5 minutes
const SYNC_INTERVAL_MS = parseInt(process.env.SYNC_INTERVAL_MS ?? '', 10) || 
                       (parseInt(process.env.SYNC_INTERVAL_MINUTES ?? '', 10) * 60 * 1000) || 
                       DEFAULT_INTERVAL_MS;

const SYNC_INTERVAL_MINUTES = Math.round(SYNC_INTERVAL_MS / 60000);
const BRANDING_SYNC_EVERY_N_CYCLES = parseInt(process.env.BRANDING_SYNC_EVERY_N_CYCLES ?? '12', 10); // 12 × 5min = 60min
const STUDENT_PROFILE_SYNC_EVERY_N_CYCLES = parseInt(process.env.STUDENT_PROFILE_SYNC_EVERY_N_CYCLES ?? '12', 10); // 12 × 5min = 60min
const INITIAL_DELAY_MS = parseInt(process.env.SYNC_INITIAL_DELAY_MS ?? '5000', 10); // 5s after boot
const CIRCUIT_BREAKER_FAILURE_THRESHOLD = parseInt(process.env.SYNC_CIRCUIT_BREAKER_FAILURE_THRESHOLD ?? '3', 10);
const CIRCUIT_BREAKER_COOLDOWN_MS = parseInt(process.env.SYNC_CIRCUIT_BREAKER_COOLDOWN_MS ?? '300000', 10);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
let syncRunning = false;
let syncCycleCount = 0;
let lastFullSyncAt: Date | null = null;
let lastSyncResult: UnifiedSyncResult | null = null;
let _schedulerTimer: NodeJS.Timeout | null = null;
let consecutiveCriticalFailures = 0;
let circuitOpenedAt: Date | null = null;
let circuitOpenReason: string | null = null;
let lastDependencyHealth: DependencyHealthSnapshot | null = null;

export interface UnifiedSyncResult {
  timestamp: string;
  durationMs: number;
  enrollpro: {
    advisoriesSynced: number;
    studentsFetched: number;
    studentsSynced: number;
    studentsSkipped: number;
    studentsDropped: number;
    teachersMatched: number;
    errors: string[];
    /** R0a: true when the school-year rollover was blocked this cycle. */
    rolloverBlocked?: boolean;
  } | null;
  atlas: {
    matched: number;
    created: number;
    deleted: number;
    teachersWithLoads: number;
    errors: string[];
    /** C2a classification ingest result (version + counters). */
    classification?: AtlasClassificationSyncSummary | null;
    /** FIX-07b read-only ATLAS load change history poll summary. */
    loadHistory?: AtlasLoadHistorySummary | null;
  } | null;
  transferees?: {
    tagged: number;
    unmatched: Array<{ lrn: string; reason: string }>;
    applicationRefsPersisted?: number;
    detailsUpdated?: number;
    generatedAt?: string | null;
    status?: "success" | "stale";
  } | null;
  branding: boolean;
  aims?: AimsSyncResult | null;
  error?: string;
  /** True when the cycle did not run (already running, circuit open, both offline). */
  skipped?: boolean;
  /** One dependency was offline; the cycle ran the healthy subset only. */
  partial?: boolean;
  partialReason?: string | null;
}

/**
 * Human-readable reason for a partial cycle, or null when both dependencies
 * are online. Kept pure so the dashboards/tests can rely on one definition.
 */
export function syncPartialReason(epOffline: boolean, atlasOffline: boolean): string | null {
  if (epOffline && atlasOffline) return "EnrollPro and ATLAS offline";
  if (epOffline) return "EnrollPro offline";
  if (atlasOffline) return "ATLAS offline";
  return null;
}

export interface DependencyHealth {
  name: string;
  url: string;
  online: boolean;
  httpStatus: number | null;
  latencyMs: number;
  error?: string;
}

export interface DependencyHealthSnapshot {
  checkedAt: string;
  enrollpro: DependencyHealth;
  atlas: DependencyHealth;
}

// ---------------------------------------------------------------------------
// Core sync cycle
// ---------------------------------------------------------------------------

/**
 * Runs a full sync cycle in the correct dependency order:
 *   1. EnrollPro (teachers, sections, students, enrollments)
 *   2. Atlas (teaching load — depends on sections from step 1)
 *   3. Branding (independent, only every Nth cycle)
 *
 * Safe to call from anywhere — will skip if already running.
 */
export interface UnifiedSyncOptions {
  forceBranding?: boolean;
  /**
   * Run every step whose normal cadence is "every Nth cycle" (branding,
   * student profiles). Used by the admin global sync so one click refreshes
   * the whole system instead of waiting for the hourly slots.
   */
  forceFull?: boolean;
  source?: string;
  /** Extra context persisted to SyncHistory (e.g. inbound webhook payload). */
  metadata?: Record<string, unknown>;
}

/**
 * The currently reserved cycle. `syncRunning` is only set after the dependency
 * probe, so two callers could otherwise both start while the first one is still
 * probing. The reservation closes that window.
 */
let activeCycle: Promise<UnifiedSyncResult> | null = null;

export async function runUnifiedSync(options?: UnifiedSyncOptions): Promise<UnifiedSyncResult> {
  const source = options?.source ?? 'scheduled';

  if (activeCycle) {
    console.log('[SyncCoordinator] Sync already running, skipping.');
    const skippedAt = new Date();
    const skippedResult: UnifiedSyncResult = {
      ...(lastSyncResult ?? buildEmptyResult('skipped — already running')),
      skipped: true,
      error: 'skipped — already running',
    };
    await persistSyncHistory({
      source,
      status: 'SKIPPED',
      startedAt: skippedAt,
      completedAt: skippedAt,
      result: skippedResult,
      metadata: { reason: 'already-running' },
    });
    return skippedResult;
  }

  const cycle = runUnifiedSyncCycle(options);
  activeCycle = cycle;
  try {
    return await cycle;
  } finally {
    if (activeCycle === cycle) activeCycle = null;
  }
}

async function runUnifiedSyncCycle(options?: UnifiedSyncOptions): Promise<UnifiedSyncResult> {
  const source = options?.source ?? 'scheduled';

  if (syncRunning) {
    console.log('[SyncCoordinator] Sync already running, skipping.');
    const skippedResult: UnifiedSyncResult = {
      ...(lastSyncResult ?? buildEmptyResult('skipped — already running')),
      skipped: true,
      error: 'skipped — already running',
    };
    await persistSyncHistory({
      source,
      status: 'SKIPPED',
      startedAt: new Date(),
      completedAt: new Date(),
      result: skippedResult,
      metadata: { reason: 'already-running' },
    });
    return skippedResult;
  }

  if (isCircuitOpen()) {
    const skippedAt = new Date();
    const skippedResult = {
      ...buildEmptyResult(`skipped — circuit breaker open (${circuitOpenReason ?? 'critical dependency unavailable'})`),
      skipped: true,
    };
    lastSyncResult = skippedResult;

    broadcastSyncStatus({
      type: 'SYNC_SKIPPED',
      source,
      timestamp: skippedAt.toISOString(),
      reason: skippedResult.error,
    });

    await persistSyncHistory({
      source,
      status: 'SKIPPED',
      startedAt: skippedAt,
      completedAt: skippedAt,
      result: skippedResult,
      metadata: {
        reason: 'circuit-open',
        circuitOpenedAt: circuitOpenedAt?.toISOString() ?? null,
        consecutiveCriticalFailures,
        lastDependencyHealth,
      },
    });

    return skippedResult;
  }

  const dependencySnapshot = await checkCriticalDependencies();
  lastDependencyHealth = dependencySnapshot;

  const epOffline = !dependencySnapshot.enrollpro.online;
  const atlasOffline = !dependencySnapshot.atlas.online;
  const bothOffline = epOffline && atlasOffline;
  const partialReason = syncPartialReason(epOffline, atlasOffline);
  const partial = partialReason !== null;

  // Both offline → skip entire cycle (critical failure)
  if (bothOffline) {
    consecutiveCriticalFailures += 1;
    const skippedAt = new Date();
    const reason = `skipped — both dependencies offline (EnrollPro: offline, Atlas: offline)`;
    const skippedResult = { ...buildEmptyResult(reason), skipped: true };
    lastSyncResult = skippedResult;

    if (consecutiveCriticalFailures >= CIRCUIT_BREAKER_FAILURE_THRESHOLD) {
      circuitOpenedAt = new Date();
      circuitOpenReason = reason;
      console.warn(
        `[SyncCoordinator] Circuit breaker opened after ${consecutiveCriticalFailures} failed dependency checks. Cooldown: ${CIRCUIT_BREAKER_COOLDOWN_MS}ms.`,
      );
    }

    broadcastSyncStatus({
      type: 'SYNC_SKIPPED',
      source,
      timestamp: skippedAt.toISOString(),
      reason,
      dependencies: dependencySnapshot,
    });

    await persistSyncHistory({
      source,
      status: 'SKIPPED',
      startedAt: skippedAt,
      completedAt: skippedAt,
      result: skippedResult,
      metadata: {
        reason: 'both-offline',
        dependencySnapshot,
        consecutiveCriticalFailures,
        circuitOpenedAt: circuitOpenedAt?.toISOString() ?? null,
      },
    });

    return skippedResult;
  }

  // Exactly one offline → partial sync (not a critical failure)
  if (epOffline || atlasOffline) {
    const offlineSource = epOffline ? 'EnrollPro' : 'Atlas';
    logger.warn(`[SyncCoordinator] Partial sync — ${offlineSource} offline. Running healthy dependency only.`);
    // Do NOT increment consecutiveCriticalFailures — partial service is not a critical failure
  }

  consecutiveCriticalFailures = 0;
  circuitOpenedAt = null;
  circuitOpenReason = null;

  syncRunning = true;
  syncCycleCount++;
  const startedAt = new Date();
  const startTime = Date.now();

  logger.debug(`[SyncCoordinator] Sync cycle #${syncCycleCount} started (${source}) ${new Date().toISOString()}`);

  // Broadcast start event to SSE clients
  broadcastSyncStatus({
    type: 'SYNC_STARTED',
    source,
    timestamp: new Date().toISOString(),
  });

  let enrollproResult: UnifiedSyncResult['enrollpro'] = null;
  let atlasResult: UnifiedSyncResult['atlas'] = null;
  let loadHistoryResult: AtlasLoadHistorySummary | null = null;
  // Per-source cache invalidation flags (P0-2): only refresh caches for steps
  // that actually ran. Skipped/partial cycles keep last-known-good data.
  let epStepRan = false;
  let atlasStepRan = false;
  let transfereeResult: UnifiedSyncResult['transferees'] = null;
  let brandingSynced = false;
  let aimsResult: AimsSyncResult | null = null;
  let error: string | undefined;

  try {
    // ── Step 1: EnrollPro Sync ──────────────────────────────────────────
    // Must run first — Atlas depends on sections and teachers from EnrollPro.
    // Skipped when EnrollPro is offline (partial sync mode).
    if (!epOffline) {
      try {
        logger.debug('[SyncCoordinator] Step 1/5: EnrollPro sync...');
        const epResult = await runWithSyncTimeout(() => runEnrollProSync());
        if (epResult) {
          epStepRan = true;
          enrollproResult = {
            advisoriesSynced: epResult.advisoriesSynced,
            studentsFetched: epResult.studentsFetched,
            studentsSynced: epResult.studentsSynced,
            studentsSkipped: epResult.studentsSkipped,
            studentsDropped: epResult.studentsDropped,
            teachersMatched: epResult.teachersMatched,
            errors: epResult.errors,
            rolloverBlocked: epResult.rolloverBlocked,
          };
        }
      } catch (err: any) {
        logger.error('[SyncCoordinator] EnrollPro sync failed:', err.message);
        enrollproResult = {
          advisoriesSynced: 0,
          studentsFetched: 0,
          studentsSynced: 0,
          studentsSkipped: 0,
          studentsDropped: 0,
          teachersMatched: 0,
          errors: [err.message],
        };
      }
    } else {
      logger.debug('[SyncCoordinator] Step 1/5: EnrollPro sync skipped (offline)');
    }

    // R0a: when the school-year rollover is blocked, SMART and EnrollPro disagree
    // on the active year. Fail closed: skip every dependent step for this cycle.
    const rolloverBlocked = Boolean(enrollproResult?.rolloverBlocked);
    if (rolloverBlocked) {
      // Surface the blocked rollover as a failed cycle (not SUCCESS). Otherwise
      // System Health/dashboards show green while SMART silently stays on the
      // outgoing year — exactly how a pending remedial went unnoticed.
      error =
        enrollproResult?.errors.find((e) => /rollover/i.test(e)) ??
        'School-year rollover blocked — active year reverted. Resolve the blocker shown in Rollover Status.';
      logger.warn(
        '[SyncCoordinator] School-year rollover blocked — skipping prune, transferees, Atlas, branding and student-profile sync this cycle',
      );
    }

    // ── Step 1b: Auto-prune (SSOT enforcement) ──────────────────────────
    // Runs after successful EnrollPro sync. Fire-and-forget with error logging.
    if (!epOffline && enrollproResult && !rolloverBlocked && enrollproResult.errors.length === 0) {
      try {
        const pruneResult = await runWithSyncTimeout(() => runPruneFromLiveSources());
        if (!pruneResult.aborted) {
          logger.info(
            `[SyncCoordinator] Prune completed: suspended=${pruneResult.phases.teachersSuspended}, ` +
            `deleted=${pruneResult.phases.teachersDeleted}, sections=${pruneResult.phases.sectionsDeleted}, ` +
            `students=${pruneResult.phases.studentsDeleted}`,
          );
        } else {
          logger.warn(`[SyncCoordinator] Prune aborted: ${pruneResult.abortReason}`);
        }
      } catch (err: any) {
        logger.error('[SyncCoordinator] Prune failed (non-fatal):', err.message);
      }
    }

    // ── Step 1c: Transferee enrichment pass ─────────────────────────────
    // Runs after EnrollPro sync. Fail-soft — never breaks the cycle.
    if (!epOffline && !rolloverBlocked) {
      try {
        const transfereeResultData = await runWithSyncTimeout(() => syncTransferees());
        transfereeResult = {
          tagged: transfereeResultData.transfereesTagged,
          unmatched: transfereeResultData.unmatched,
          applicationRefsPersisted: transfereeResultData.applicationRefsPersisted,
          detailsUpdated: transfereeResultData.detailsUpdated,
          generatedAt: transfereeResultData.generatedAt,
          status: transfereeResultData.status,
        };
        if (transfereeResultData.transfereesTagged > 0) {
          logger.info(
            `[SyncCoordinator] Transferee pass: ${transfereeResultData.transfereesTagged} tagged, ${transfereeResultData.unmatched.length} unmatched`,
          );
        }
      } catch (err: any) {
        logger.error('[SyncCoordinator] Transferee sync failed (non-fatal):', err.message);
      }
    } else if (rolloverBlocked) {
      logger.debug('[SyncCoordinator] Step 1c: Transferee sync skipped (rollover blocked)');
    } else {
      logger.debug('[SyncCoordinator] Step 1c: Transferee sync skipped (EnrollPro offline)');
    }

    // ── Step 2: Atlas Sync ──────────────────────────────────────────────
    // Teaching load — depends on EnrollPro sections for ownership resolution.
    // Skipped when Atlas is offline, AND when EnrollPro is offline (partial
    // sync mode). Running Atlas alone during an EP outage is exactly what
    // caused the 2026-09-10 mass-archive incident: ATLAS returned a load but
    // no row could be resolved to an EP section, so the desired set was empty.
    if (rolloverBlocked) {
      logger.warn('[SyncCoordinator] Step 2/5: Atlas sync skipped — school-year rollover blocked (fail-closed)');
    } else if (!atlasOffline && !epOffline) {
      try {
        logger.debug('[SyncCoordinator] Step 2/5: Atlas sync...');
        const atResult = await runWithSyncTimeout(() => runAtlasSync());
        if (atResult) {
          atlasStepRan = true;
          atlasResult = {
            matched: atResult.matched,
            created: atResult.created,
            deleted: atResult.deleted,
            teachersWithLoads: atResult.teachersWithLoads,
            errors: atResult.errors,
            classification: atResult.classification ?? null,
          };
        }
      } catch (err: any) {
        logger.error('[SyncCoordinator] Atlas sync failed:', err.message);
        atlasResult = { matched: 0, created: 0, deleted: 0, teachersWithLoads: 0, errors: [err.message] };
      }
    } else if (atlasOffline) {
      logger.debug('[SyncCoordinator] Step 2/5: Atlas sync skipped (offline)');
    } else {
      logger.warn(
        '[SyncCoordinator] Step 2/5: Atlas sync skipped — EnrollPro offline (Atlas ownership depends on EnrollPro sections; fail-closed)',
      );
    }

    // ── Step 2b: ATLAS load change history (read-only, fail-soft) ───────
    // FIX-07b: stores change-feed rows + discrepancies only. Never mutates
    // ownership, grades, enrollments, schedules, or covers. ATLAS/EnrollPro
    // errors leave the cursor at the last committed page and never fail the cycle.
    if (!rolloverBlocked && !atlasOffline && !epOffline) {
      try {
        loadHistoryResult = await runWithSyncTimeout(() => syncAtlasAssignmentChanges());
      } catch (err: any) {
        logger.error('[SyncCoordinator] Atlas load history sync failed (non-fatal):', err.message);
      }
    } else {
      logger.debug(
        '[SyncCoordinator] Step 2b: Atlas load history skipped (ATLAS/EnrollPro offline or rollover blocked)',
      );
    }
    if (atlasResult) atlasResult.loadHistory = loadHistoryResult;

    // ── Step 3: Branding Sync (low frequency) ───────────────────────────
    // Only runs every Nth cycle unless forced. Depends on EnrollPro.
    if (!epOffline && !rolloverBlocked) {
      const shouldSyncBranding =
        options?.forceBranding || options?.forceFull || (syncCycleCount % BRANDING_SYNC_EVERY_N_CYCLES === 0);
      if (shouldSyncBranding) {
        try {
          logger.debug('[SyncCoordinator] Step 3/5: Branding sync...');
          await runWithSyncTimeout(() => syncEnrollProBranding());
          brandingSynced = true;
        } catch (err: any) {
          logger.error('[SyncCoordinator] Branding sync failed:', err.message);
        }
      } else {
        logger.debug(`[SyncCoordinator] Step 3/5: Branding sync skipped (next at cycle #${Math.ceil(syncCycleCount / BRANDING_SYNC_EVERY_N_CYCLES) * BRANDING_SYNC_EVERY_N_CYCLES})`);
      }
    } else if (rolloverBlocked) {
      logger.debug('[SyncCoordinator] Step 3/5: Branding sync skipped (rollover blocked)');
    } else {
      logger.debug('[SyncCoordinator] Step 3/5: Branding sync skipped (EnrollPro offline)');
    }

    // ── Step 4: Student Profile Sync (hourly) ──────────────────────────
    // Enriches student profile fields from EnrollPro. Runs every Nth cycle.
    if (!epOffline && !rolloverBlocked) {
      const shouldSyncStudentProfiles =
        options?.forceFull || syncCycleCount % STUDENT_PROFILE_SYNC_EVERY_N_CYCLES === 0;
      if (shouldSyncStudentProfiles) {
        try {
          logger.debug('[SyncCoordinator] Step 4/5: Student profile sync...');
          const profileResult = await runWithSyncTimeout(() => runStudentProfileSync());
          if (profileResult.errors.length > 0) {
            logger.warn(`[SyncCoordinator] Student profile sync had ${profileResult.errors.length} errors`);
          }
        } catch (err: any) {
          logger.error('[SyncCoordinator] Student profile sync failed:', err.message);
        }
      } else {
        logger.debug(`[SyncCoordinator] Step 4/5: Student profile sync skipped (next at cycle #${Math.ceil(syncCycleCount / STUDENT_PROFILE_SYNC_EVERY_N_CYCLES) * STUDENT_PROFILE_SYNC_EVERY_N_CYCLES})`);
      }
    } else if (rolloverBlocked) {
      logger.debug('[SyncCoordinator] Step 4/5: Student profile sync skipped (rollover blocked)');
    } else {
      logger.debug('[SyncCoordinator] Step 4/5: Student profile sync skipped (EnrollPro offline)');
    }

    // ── Step 5: AIMS Score Sync (non-critical, fail-soft) ──────────────
    // Pulls per-student assessment scores from AIMS LMS for linked courses.
    // Runs every cycle. AIMS offline = skipped step, never breaks the cycle.
    try {
      logger.debug('[SyncCoordinator] Step 5/5: AIMS score sync...');
      aimsResult = await runWithSyncTimeout(() => runAimsScoreSync());
      if (aimsResult.status === 'ok' || aimsResult.status === 'partial') {
        logger.info(
          `[SyncCoordinator] AIMS sync: ${aimsResult.coursesSynced} courses, ${aimsResult.scoresUpserted} scores, ${aimsResult.unmatched.length} unmatched`,
        );
      } else if (aimsResult.reason) {
        logger.debug(`[SyncCoordinator] AIMS sync: ${aimsResult.status} (${aimsResult.reason})`);
      }
    } catch (err: any) {
      logger.error('[SyncCoordinator] AIMS sync failed (non-fatal):', err.message);
      aimsResult = { status: 'offline', coursesSynced: 0, scoresUpserted: 0, unmatched: [], lastSyncedAt: null };
    }

  } catch (err: any) {
    error = err.message;
    logger.error('[SyncCoordinator] Fatal error:', err.message);
  } finally {
    syncRunning = false;
    // Per-source invalidation (P0-2): refresh only what actually synced.
    // Skipped/partial cycles keep last-known-good data for offline resilience.
    if (epStepRan) {
      // EOSY caches are read-only derivatives that the sync does not update;
      // wiping them every cycle forces slow live refetches on page mount.
      invalidatePrefix('enrollpro:', ['enrollpro:eosy:']);
      void warmEosyCaches();
    }
    if (atlasStepRan) invalidatePrefix('atlas:');
    // 'aims:' keys are TTL-managed and never flushed by sync cycles.
  }

  const durationMs = Date.now() - startTime;
  lastFullSyncAt = new Date();

  lastSyncResult = {
    timestamp: lastFullSyncAt.toISOString(),
    durationMs,
    enrollpro: enrollproResult,
    atlas: atlasResult,
    transferees: transfereeResult,
    branding: brandingSynced,
    aims: aimsResult,
    partial,
    partialReason,
    ...(error ? { error } : {}),
  };

  logger.info(
    `[SyncCoordinator] ✔ Sync cycle #${syncCycleCount} complete in ${durationMs}ms | ` +
    `EnrollPro: ${enrollproResult?.studentsFetched ?? 0} learners, ${enrollproResult?.advisoriesSynced ?? 0} advisories | ` +
    `ATLAS: ${atlasResult?.matched ?? 0} teachers matched | ` +
    `Branding: ${brandingSynced ? 'synced' : 'skipped'}`
  );

  // Broadcast completion to all SSE clients
  broadcastSyncStatus({
    type: 'SYNC_COMPLETE',
    source,
    timestamp: lastFullSyncAt.toISOString(),
    durationMs,
    dependencies: dependencySnapshot,
    partial,
    partialReason,
    ...(options?.metadata ? { metadata: options.metadata } : {}),
    ...(error ? { error } : {}),
    result: {
      enrollpro: enrollproResult ? {
        studentsFetched: enrollproResult.studentsFetched,
        studentsUpdated: enrollproResult.studentsSynced,
        studentsUnchanged: enrollproResult.studentsSkipped,
        studentsDropped: enrollproResult.studentsDropped,
        advisories: enrollproResult.advisoriesSynced,
        errors: enrollproResult.errors.length,
      } : null,
      atlas: atlasResult ? {
        created: atlasResult.created,
        matched: atlasResult.matched,
        errors: atlasResult.errors.length,
      } : null,
      aims: aimsResult ? {
        status: aimsResult.status,
        coursesSynced: aimsResult.coursesSynced,
        scoresUpserted: aimsResult.scoresUpserted,
        unmatched: aimsResult.unmatched.length,
      } : null,
    },
  });

  await persistSyncHistory({
    source,
    status: error ? 'FAILED' : 'SUCCESS',
    startedAt,
    completedAt: lastFullSyncAt,
    result: lastSyncResult,
    metadata: {
      ...buildSyncHistoryMetadata({
        optionsMetadata: options?.metadata,
        cycle: syncCycleCount,
        dependencySnapshot,
        atlas: atlasResult,
      }),
      partial,
      partialReason,
    },
  });

  return lastSyncResult;
}

/**
 * Trigger an immediate sync cycle (from webhook or manual admin action).
 * Non-blocking — returns immediately if sync is already running.
 *
 * Debounced: page-load triggers (registrar/teacher) fire constantly, and during
 * an outage each one logged a "partial sync" warning every ~15s. Manual triggers
 * and the EnrollPro reconnect guard are always allowed through.
 */
let lastImmediateTriggerAt = 0;
const IMMEDIATE_TRIGGER_MIN_GAP_MS = parseInt(process.env.SYNC_TRIGGER_MIN_GAP_MS ?? '60000', 10);
const ALWAYS_ALLOWED_SOURCES = new Set(['manual', 'enrollpro-reconnect']);

export function triggerImmediateSync(source = 'manual'): void {
  const now = Date.now();
  if (!ALWAYS_ALLOWED_SOURCES.has(source) && now - lastImmediateTriggerAt < IMMEDIATE_TRIGGER_MIN_GAP_MS) {
    return;
  }
  lastImmediateTriggerAt = now;
  runUnifiedSync({ source, forceBranding: false }).catch((err) => {
    console.error(`[SyncCoordinator] Triggered sync (${source}) failed:`, err);
  });
}

/** How long a manual global sync waits for an in-flight cycle before giving up. */
const MANUAL_SYNC_WAIT_TIMEOUT_MS = parseInt(
  process.env.SYNC_MANUAL_WAIT_TIMEOUT_MS ?? '120000',
  10,
);

/**
 * Manual "Sync All" from the admin UI.
 *
 * A plain `runUnifiedSync` call is skipped while the scheduler holds the lock,
 * which made the button report success without refreshing anything — the admin
 * only saw their change after the next scheduled cycle (up to 5 minutes later).
 * Instead, wait for the in-flight cycle to finish, then run a forced full cycle
 * so one click refreshes EnrollPro, ATLAS (including on-leave covers), AIMS,
 * branding and student profiles.
 */
export async function runGlobalSyncNow(options?: {
  source?: string;
  waitTimeoutMs?: number;
}): Promise<{ result: UnifiedSyncResult; waitedMs: number; waitedForRunningCycle: boolean }> {
  const waitStartedAt = Date.now();
  const deadline = waitStartedAt + (options?.waitTimeoutMs ?? MANUAL_SYNC_WAIT_TIMEOUT_MS);
  let waitedForRunningCycle = false;

  // Wait on the reservation, not `syncRunning`: a cycle that is still probing
  // dependencies has not set `syncRunning` yet but is already reserved.
  while (activeCycle && Date.now() < deadline) {
    waitedForRunningCycle = true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const waitedMs = Date.now() - waitStartedAt;
  if (activeCycle) {
    logger.warn(
      `[SyncCoordinator] Manual global sync still found a running cycle after ${waitedMs}ms — attempt anyway.`,
    );
  }

  const result = await runUnifiedSync({
    source: options?.source ?? 'admin-manual-global',
    forceBranding: true,
    forceFull: true,
    metadata: waitedForRunningCycle ? { waitedForRunningCycleMs: waitedMs } : undefined,
  });

  return { result, waitedMs, waitedForRunningCycle };
}

// ---------------------------------------------------------------------------
// Scheduler
// ---------------------------------------------------------------------------

/**
 * Start the unified sync scheduler. Call ONCE on server boot.
 * Replaces startAtlasSyncScheduler, startEnrollProSyncScheduler,
 * startEnrollProBrandingSyncScheduler, and the autoSync setInterval.
 *
 * Uses a self-rescheduling pattern instead of setInterval to prevent
 * timer-drift storms after machine sleep (setInterval fires all missed
 * ticks at once on wake, hammering external services and DB).
 */
export function startUnifiedSyncScheduler(): void {
  if (_schedulerTimer) {
    console.warn('[SyncCoordinator] Scheduler already running, ignoring duplicate start.');
    return;
  }

  const intervalMs = SYNC_INTERVAL_MINUTES * 60 * 1000;

  console.log(
    `[SyncCoordinator] Scheduler started — syncing every ${SYNC_INTERVAL_MINUTES} min. ` +
    `Branding every ${BRANDING_SYNC_EVERY_N_CYCLES * SYNC_INTERVAL_MINUTES} min. ` +
    `First sync in ${INITIAL_DELAY_MS / 1000}s.`
  );

  // First sync after a short delay (let DB connections settle)
  setTimeout(() => {
    runUnifiedSync({ source: 'boot', forceBranding: true }).catch((err) => {
      console.error('[SyncCoordinator] Boot sync failed:', err);
    });
  }, INITIAL_DELAY_MS);

  // Self-rescheduling loop — avoids setInterval drift storms
  let lastRunAt = Date.now();
  const scheduleNext = () => {
    _schedulerTimer = setTimeout(() => {
      const now = Date.now();
      const elapsed = now - lastRunAt;

      // If more than 2× the interval has elapsed, the machine likely
      // slept and woke — skip this catch-up tick to avoid hammering.
      if (elapsed > intervalMs * 2) {
        console.warn(
          `[SyncCoordinator] Timer drift detected (${Math.round(elapsed / 1000)}s since last run). ` +
          `Skipping catch-up tick to avoid overload.`
        );
      }

      lastRunAt = now;
      runUnifiedSync({ source: 'scheduled' }).catch((err) => {
        console.error('[SyncCoordinator] Scheduled sync failed:', err);
      });

      scheduleNext();
    }, intervalMs) as unknown as NodeJS.Timeout;
  };

  scheduleNext();
}

/**
 * Stop the scheduler (for graceful shutdown or testing).
 */
export function stopUnifiedSyncScheduler(): void {
  if (_schedulerTimer) {
    clearTimeout(_schedulerTimer);
    _schedulerTimer = null;
    console.log('[SyncCoordinator] Scheduler stopped.');
  }
}

// ---------------------------------------------------------------------------
// Status accessors
// ---------------------------------------------------------------------------

export function getUnifiedSyncStatus() {
  return {
    running: syncRunning || activeCycle !== null,
    cycleCount: syncCycleCount,
    lastSyncAt: lastFullSyncAt?.toISOString() ?? null,
    lastResult: lastSyncResult,
    config: {
      intervalMinutes: SYNC_INTERVAL_MINUTES,
      brandingEveryNCycles: BRANDING_SYNC_EVERY_N_CYCLES,
      circuitBreakerFailureThreshold: CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      circuitBreakerCooldownMs: CIRCUIT_BREAKER_COOLDOWN_MS,
    },
    circuitBreaker: getSyncCircuitBreakerStatus(),
    subsystems: {
      enrollpro: getEnrollProSyncStatus(),
      atlas: getAtlasSyncStatus(),
    },
  };
}

export function isUnifiedSyncRunning(): boolean {
  return syncRunning || activeCycle !== null;
}

export function getLastUnifiedSyncResult(): UnifiedSyncResult | null {
  return lastSyncResult;
}

export function getSyncCircuitBreakerStatus() {
  const open = isCircuitOpen();
  return {
    open,
    openedAt: circuitOpenedAt?.toISOString() ?? null,
    reason: circuitOpenReason,
    consecutiveCriticalFailures,
    failureThreshold: CIRCUIT_BREAKER_FAILURE_THRESHOLD,
    cooldownMs: CIRCUIT_BREAKER_COOLDOWN_MS,
    lastDependencyHealth,
  };
}

export async function getRecentSyncHistory(limit = 25) {
  const safeLimit = Math.max(1, Math.min(100, limit));
  return prisma.syncHistory.findMany({
    take: safeLimit,
    orderBy: { createdAt: 'desc' },
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildUrl(base: string, path: string): string {
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

async function pingUrl(url: string, name: string, headers?: Record<string, string>): Promise<DependencyHealth> {
  const started = Date.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(12000), headers });
    return {
      name,
      url,
      online: response.ok,
      httpStatus: response.status,
      latencyMs: Date.now() - started,
      ...(response.ok ? {} : { error: `HTTP ${response.status}` }),
    };
  } catch (error) {
    return {
      name,
      url,
      online: false,
      httpStatus: null,
      latencyMs: Date.now() - started,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

export async function checkCriticalDependencies(): Promise<DependencyHealthSnapshot> {
  const epHeaders = process.env.ENROLLPRO_INTEGRATION_KEY
    ? { 'X-Integration-Key': process.env.ENROLLPRO_INTEGRATION_KEY }
    : undefined;
  const [enrollpro, atlas] = await Promise.all([
    pingUrl(buildUrl(getEnrollProBaseUrl(), '/integration/v1/health'), 'EnrollPro', epHeaders),
    pingUrl(buildUrl(getAtlasBaseUrl(), '/health'), 'Atlas'),
  ]);

  return {
    checkedAt: new Date().toISOString(),
    enrollpro,
    atlas,
  };
}

function isCircuitOpen(): boolean {
  if (!circuitOpenedAt) return false;
  const elapsed = Date.now() - circuitOpenedAt.getTime();
  if (elapsed >= CIRCUIT_BREAKER_COOLDOWN_MS) {
    circuitOpenedAt = null;
    circuitOpenReason = null;
    consecutiveCriticalFailures = 0;
    return false;
  }
  return true;
}

/**
 * Compose SyncHistory metadata. ATLAS catalog version is persisted even when
 * classification fields are skipped (missing/unknown version), per the C9
 * contract: metadata.atlas.subjectCatalogVersion.
 */
export function buildSyncHistoryMetadata(params: {
  optionsMetadata?: Record<string, unknown>;
  cycle: number;
  dependencySnapshot: DependencyHealthSnapshot;
  atlas: UnifiedSyncResult['atlas'];
}): Record<string, unknown> {
  return {
    ...(params.optionsMetadata ?? {}),
    cycle: params.cycle,
    dependencySnapshot: params.dependencySnapshot,
    ...(params.atlas?.classification
      ? {
          atlas: {
            subjectCatalogVersion: params.atlas.classification.version,
            classificationApplied: params.atlas.classification.applied,
            ...(params.atlas.classification.reason
              ? { classificationReason: params.atlas.classification.reason }
              : {}),
          },
        }
      : {}),
  };
}

async function persistSyncHistory(params: {
  source: string;
  status: 'SUCCESS' | 'FAILED' | 'SKIPPED';
  startedAt: Date;
  completedAt: Date;
  result: UnifiedSyncResult;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await prisma.syncHistory.create({
      data: {
        source: params.source,
        status: params.status,
        durationMs: params.result.durationMs,
        startedAt: params.startedAt,
        completedAt: params.completedAt,
        enrollpro: params.result.enrollpro as any,
        atlas: params.result.atlas as any,
        branding: params.result.branding,
        error: params.result.error,
        metadata: params.metadata as any,
      },
    });
  } catch (error) {
    console.error('[SyncCoordinator] Failed to persist sync history:', error);
  }
}

function buildEmptyResult(error: string): UnifiedSyncResult {
  return {
    timestamp: new Date().toISOString(),
    durationMs: 0,
    enrollpro: null,
    atlas: null,
    transferees: null,
    branding: false,
    aims: null,
    error,
  };
}
