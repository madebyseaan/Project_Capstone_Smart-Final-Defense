/**
 * atlasScheduleFeed.ts — ATLAS signed schedule-event feed consumer (pull only).
 *
 * Contract: docs handoff 2026-12-03 (live release a54a1a12+). The feed carries
 * ids and markers only; it is a hint to refetch, never a timetable payload.
 *
 * Rules implemented here:
 *  - Request HMAC: hex(HMAC_SHA256(secret, ts + "." + GET + "." + PATH + "." + RAWQUERY))
 *  - Response HMAC is verified over the EXACT body BEFORE parsing/acting.
 *  - Cursor + bounded event-id dedupe persist per school/year/term.
 *  - `resyncRequired` / `CURSOR_BEFORE_RETENTION` calls /resync, then continues
 *    from the returned cursor.
 *  - Saved-schedule events trigger an immediate unified sync. Draft events only
 *    update the stored `lastDraftMarker`; they never touch ScheduleEntry.
 *  - Published events refresh the whole active term. Per-faculty refetch is an
 *    accepted optimization gap (SMART's sync unit is the term, not the faculty).
 *
 * The poller is inert unless `SMART_SCHEDULE_FEED_SECRET` is set, so enabling
 * the feed is an ATLAS-side switch plus one SMART env var, with no code change.
 */
import type { IncomingHttpHeaders } from 'http';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { logger } from './logger';
import { getAtlasBaseUrl } from '../config/services';
import { ATLAS_SCHOOL_ID, httpGetRawText } from './sync/httpClient';
import { getActiveSchoolYearLabel } from './schoolYearResolver';
import {
  getOrderedTermContract,
  resolveAtlasSchoolYearIdForLabel,
} from './atlasDraftSchedule';
import { triggerImmediateSync } from './syncCoordinator';
import {
  buildFeedQuery,
  buildScheduleFeedRequestSignature,
  verifyScheduleFeedResponse,
} from './atlasScheduleFeedSignature';
import {
  isDraftScheduleEvent,
  isPublishedScheduleEvent,
  mergeSeenEventIds,
  nextCursorIfForward,
  normalizeScheduleFeedPage,
  parseSeenEventIds,
  type AtlasScheduleFeedEvent,
  type AtlasScheduleFeedPage,
} from './atlasScheduleFeedEvents';

const FEED_PATH = '/integration/smart/schedule-events';
const RESYNC_PATH = '/integration/smart/schedule-events/resync';

const DEFAULT_POLL_MS = 60_000;
const MIN_POLL_MS = 15_000;
const INITIAL_POLL_DELAY_MS = 15_000;
const PAGE_LIMIT = 50;
const MAX_PAGES_PER_POLL = 20;
const SEEN_EVENT_ID_LIMIT = 200;
const PROBLEM_LOG_THROTTLE_MS = 10 * 60 * 1000;

const PUBLISHED_CHANGED_SYNC_SOURCE = 'atlas-schedule-feed';

// ---------------------------------------------------------------------------
// Error types
// ---------------------------------------------------------------------------

class ScheduleFeedHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super(`Schedule feed HTTP ${status}${code ? ` ${code}` : ''}`);
    this.name = 'ScheduleFeedHttpError';
  }
}

class ScheduleFeedSignatureError extends Error {
  constructor(reason: string) {
    super(`Schedule feed response signature rejected (${reason})`);
    this.name = 'ScheduleFeedSignatureError';
  }
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

function getFeedSecret(): string {
  return (process.env.SMART_SCHEDULE_FEED_SECRET ?? '').trim();
}

function getPollIntervalMs(): number {
  const configured = parseInt(process.env.SMART_SCHEDULE_FEED_POLL_MS ?? '', 10);
  if (Number.isFinite(configured) && configured >= MIN_POLL_MS) return configured;
  return DEFAULT_POLL_MS;
}

export function isAtlasScheduleFeedEnabled(): boolean {
  return getFeedSecret().length > 0;
}

// ---------------------------------------------------------------------------
// HTTP + signature
// ---------------------------------------------------------------------------

function headerValue(headers: IncomingHttpHeaders, name: string): string | null {
  const value = headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === 'string' ? value : null;
}

function errorCodeFromBody(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { code?: unknown };
    return typeof parsed?.code === 'string' ? parsed.code : null;
  } catch {
    return null;
  }
}

async function fetchFeedPage(
  pathSuffix: string,
  query: Array<[string, string | number]>,
): Promise<AtlasScheduleFeedPage> {
  const secret = getFeedSecret();
  if (!secret) throw new Error('SMART_SCHEDULE_FEED_SECRET is not set');

  const baseUrl = getAtlasBaseUrl();
  const rawQuery = buildFeedQuery(query);
  const url = new URL(`${baseUrl}${pathSuffix}${rawQuery ? `?${rawQuery}` : ''}`);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = buildScheduleFeedRequestSignature({
    secret,
    timestamp,
    method: 'GET',
    path: url.pathname,
    rawQuery,
  });

  const response = await httpGetRawText(url.toString(), {
    'X-SMART-Schedule-Timestamp': String(timestamp),
    'X-SMART-Schedule-Signature': signature,
  });

  if (response.status < 200 || response.status >= 300) {
    throw new ScheduleFeedHttpError(response.status, errorCodeFromBody(response.body));
  }

  const verification = verifyScheduleFeedResponse({
    secret,
    timestamp: headerValue(response.headers, 'x-atlas-schedule-timestamp'),
    body: response.body,
    signature: headerValue(response.headers, 'x-atlas-schedule-signature'),
  });
  if (!verification.ok) throw new ScheduleFeedSignatureError(verification.reason);

  let raw: unknown;
  try {
    raw = JSON.parse(response.body);
  } catch {
    throw new Error('Schedule feed returned invalid JSON');
  }
  return normalizeScheduleFeedPage(raw);
}

// ---------------------------------------------------------------------------
// Cursor store
// ---------------------------------------------------------------------------

async function loadCursorRow(schoolYearId: number, termIndex: number) {
  return prisma.atlasScheduleFeedCursor.upsert({
    where: {
      schoolId_schoolYearId_termIndex: {
        schoolId: ATLAS_SCHOOL_ID,
        schoolYearId,
        termIndex,
      },
    },
    create: {
      schoolId: ATLAS_SCHOOL_ID,
      schoolYearId,
      termIndex,
    },
    update: {},
  });
}

interface TermPollSummary {
  termIndex: number;
  processed: number;
  drafts: number;
  publishedChanged: boolean;
  cursor: string;
}

/**
 * Poll one school/year/term cursor to exhaustion (bounded), process every
 * event, then advance the cursor. A failure leaves the cursor untouched.
 */
async function pollTerm(schoolYearId: number, termIndex: number): Promise<TermPollSummary> {
  const row = await loadCursorRow(schoolYearId, termIndex);

  let cursor = row.cursor || '0';
  let nextCursor = cursor;
  const seen = new Set(parseSeenEventIds(row.seenEventIds));
  let lastDraftMarker = row.lastDraftMarker;
  let lastEventAt = row.lastEventAt;
  let publishedChanged = false;
  let processed = 0;
  let drafts = 0;

  const applyEvents = (events: AtlasScheduleFeedEvent[]) => {
    for (const event of events) {
      if (seen.has(event.eventId)) continue;
      seen.add(event.eventId);
      processed += 1;

      // Scope guard: the feed is queried per term, but never trust an event
      // outside this school/year/term to affect this cursor.
      if (event.schoolId !== null && event.schoolId !== ATLAS_SCHOOL_ID) continue;
      if (event.schoolYearId !== null && event.schoolYearId !== schoolYearId) continue;
      if (event.termIndex !== null && event.termIndex !== termIndex) continue;

      if (isPublishedScheduleEvent(event)) {
        publishedChanged = true;
      } else if (isDraftScheduleEvent(event)) {
        drafts += 1;
        if (event.draftMarker) lastDraftMarker = event.draftMarker;
      }

      if (event.occurredAt) {
        const occurred = new Date(event.occurredAt);
        if (!Number.isNaN(occurred.getTime()) && (!lastEventAt || occurred > lastEventAt)) {
          lastEventAt = occurred;
        }
      }
    }
  };

  for (let pageCount = 0; pageCount < MAX_PAGES_PER_POLL; pageCount += 1) {
    const page = await fetchFeedPage(FEED_PATH, [
      ['schoolId', ATLAS_SCHOOL_ID],
      ['schoolYearId', schoolYearId],
      ['termIndex', termIndex],
      ['after', cursor],
      ['limit', PAGE_LIMIT],
    ]);

    if (page.resyncRequired) {
      // Retention floor was crossed: replay what ATLAS still lists, then trust
      // the resync cursor. A resync always warrants a published refetch.
      const resync = await fetchFeedPage(RESYNC_PATH, [
        ['schoolId', ATLAS_SCHOOL_ID],
        ['schoolYearId', schoolYearId],
        ['termIndex', termIndex],
      ]);
      applyEvents(resync.events);
      publishedChanged = true;
      const resumed = resync.nextCursor ?? page.retentionFloorCursor ?? cursor;
      nextCursor = resumed;
      cursor = resumed;
      break;
    }

    applyEvents(page.events);

    if (page.invalidEvents > 0) {
      logger.warn(
        `[ScheduleFeed] term ${termIndex}: skipped ${page.invalidEvents} malformed event(s)`,
      );
    }

    const advanced = nextCursorIfForward(cursor, page.nextCursor);
    if (!advanced) break;
    cursor = advanced;
    nextCursor = advanced;
    if (page.events.length < PAGE_LIMIT) break;
  }

  const data: Prisma.AtlasScheduleFeedCursorUpdateInput = {
    cursor: nextCursor,
    seenEventIds: mergeSeenEventIds([], [...seen], SEEN_EVENT_ID_LIMIT),
    lastPolledAt: new Date(),
  };
  if (lastDraftMarker !== row.lastDraftMarker) data.lastDraftMarker = lastDraftMarker;
  if (lastEventAt) data.lastEventAt = lastEventAt;

  await prisma.atlasScheduleFeedCursor.update({
    where: { id: row.id },
    data,
  });

  if (publishedChanged) {
    triggerImmediateSync(PUBLISHED_CHANGED_SYNC_SOURCE);
  }

  return { termIndex, processed, drafts, publishedChanged, cursor: nextCursor };
}

// ---------------------------------------------------------------------------
// Poll cycle
// ---------------------------------------------------------------------------

export interface AtlasScheduleFeedPollResult {
  status: 'ok' | 'not_configured' | 'busy' | 'no_terms' | 'error';
  schoolYear: string | null;
  schoolYearId: number | null;
  terms: TermPollSummary[];
  error: string | null;
}

let polling = false;
let lastPollAt: Date | null = null;
let lastOutcome: AtlasScheduleFeedPollResult['status'] | null = null;
let lastError: string | null = null;
const problemLogAt = new Map<string, number>();

function logProblem(key: string, level: 'info' | 'warn' | 'error', message: string): void {
  const now = Date.now();
  if (now - (problemLogAt.get(key) ?? 0) < PROBLEM_LOG_THROTTLE_MS) return;
  problemLogAt.set(key, now);
  logger[level](message);
}

function describeFeedError(err: unknown): { key: string; message: string; expectedOff: boolean } {
  if (err instanceof ScheduleFeedHttpError) {
    if (err.status === 404 && err.code === 'SMART_SCHEDULE_FEED_DISABLED') {
      return {
        key: `http:${err.code}`,
        message: '[ScheduleFeed] feed is disabled for this school in ATLAS (waiting for the school switch)',
        expectedOff: true,
      };
    }
    if (err.status === 503) {
      return {
        key: 'http:503',
        message: '[ScheduleFeed] ATLAS feed is not configured yet (503) — SMART will keep polling quietly',
        expectedOff: true,
      };
    }
    if (err.status === 401) {
      return {
        key: 'http:401',
        message: '[ScheduleFeed] ATLAS rejected the request signature (401) — check SMART_SCHEDULE_FEED_SECRET matches ATLAS',
        expectedOff: false,
      };
    }
    if (err.status === 403) {
      return {
        key: `http:403:${err.code ?? 'unknown'}`,
        message: `[ScheduleFeed] ATLAS refused this school (403${err.code ? ` ${err.code}` : ''}) — check SMART_SCHEDULE_FEED_SCHOOL_IDS on ATLAS`,
        expectedOff: false,
      };
    }
    return {
      key: `http:${err.status}:${err.code ?? 'unknown'}`,
      message: `[ScheduleFeed] ATLAS feed request failed (${err.status}${err.code ? ` ${err.code}` : ''})`,
      expectedOff: false,
    };
  }
  if (err instanceof ScheduleFeedSignatureError) {
    return {
      key: 'signature',
      message: `[ScheduleFeed] ${err.message} — response discarded, cursor unchanged`,
      expectedOff: false,
    };
  }
  return {
    key: 'unexpected',
    message: `[ScheduleFeed] poll failed: ${err instanceof Error ? err.message : String(err)}`,
    expectedOff: false,
  };
}

/**
 * One full poll cycle for the active school year. Safe to call from a manual
 * diagnostic route or the background poller. Never throws.
 */
export async function pollAtlasScheduleFeedOnce(): Promise<AtlasScheduleFeedPollResult> {
  const result: AtlasScheduleFeedPollResult = {
    status: 'ok',
    schoolYear: null,
    schoolYearId: null,
    terms: [],
    error: null,
  };

  if (!isAtlasScheduleFeedEnabled()) {
    return { ...result, status: 'not_configured' };
  }
  if (polling) {
    return { ...result, status: 'busy' };
  }

  polling = true;
  lastPollAt = new Date();
  try {
    const schoolYear = await getActiveSchoolYearLabel();
    result.schoolYear = schoolYear;

    const schoolYearId = await resolveAtlasSchoolYearIdForLabel(schoolYear);
    if (!schoolYearId) {
      throw new Error(`ATLAS school year id could not be resolved for ${schoolYear}`);
    }
    result.schoolYearId = schoolYearId;

    const contract = await getOrderedTermContract(schoolYear);
    const terms = [...new Set(
      contract
        .map((term) => term.order)
        .filter((order) => Number.isInteger(order) && order > 0),
    )].sort((a, b) => a - b);

    if (terms.length === 0) {
      // No verified term contract yet (first boot before a published sync).
      // Guessing term indexes would spam ATLAS with 400s; wait for the sync.
      result.status = 'no_terms';
      lastOutcome = 'no_terms';
      lastError = null;
      logProblem(
        'no-terms',
        'warn',
        `[ScheduleFeed] no verified term contract for ${schoolYear} yet — feed paused until the published sync runs`,
      );
      return result;
    }

    for (const termIndex of terms) {
      try {
        result.terms.push(await pollTerm(schoolYearId, termIndex));
      } catch (err) {
        const described = describeFeedError(err);
        logProblem(described.key, described.expectedOff ? 'info' : 'warn', described.message);
        result.status = 'error';
        result.error = described.message;
      }
    }

    lastOutcome = result.status;
    lastError = result.error;
    return result;
  } catch (err) {
    const described = describeFeedError(err);
    logProblem(described.key, described.expectedOff ? 'info' : 'warn', described.message);
    result.status = 'error';
    result.error = described.message;
    lastOutcome = 'error';
    lastError = described.message;
    return result;
  } finally {
    polling = false;
  }
}

// ---------------------------------------------------------------------------
// Background poller
// ---------------------------------------------------------------------------

let pollTimer: NodeJS.Timeout | null = null;
let pollerStopped = true;

function scheduleNextPoll(): void {
  if (pollerStopped) return;
  pollTimer = setTimeout(async () => {
    try {
      await pollAtlasScheduleFeedOnce();
    } catch (err) {
      // pollAtlasScheduleFeedOnce never throws, but keep the loop alive.
      logger.error(`[ScheduleFeed] poll cycle crashed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      scheduleNextPoll();
    }
  }, getPollIntervalMs());
  pollTimer.unref?.();
}

/** Start the background poller. Call once on server boot. */
export function startAtlasScheduleFeedPoller(): void {
  if (!pollerStopped) return;
  if (!isAtlasScheduleFeedEnabled()) {
    logger.info(
      '[ScheduleFeed] disabled — SMART_SCHEDULE_FEED_SECRET is not set. ' +
        'The 5-minute published sync remains the source of truth.',
    );
    return;
  }

  pollerStopped = false;
  const intervalMs = getPollIntervalMs();
  logger.info(
    `[ScheduleFeed] poller started — every ${Math.round(intervalMs / 1000)}s ` +
      `(school ${ATLAS_SCHOOL_ID}), pull only`,
  );

  pollTimer = setTimeout(async () => {
    try {
      await pollAtlasScheduleFeedOnce();
    } catch (err) {
      logger.error(`[ScheduleFeed] initial poll failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      scheduleNextPoll();
    }
  }, INITIAL_POLL_DELAY_MS);
  pollTimer.unref?.();
}

export function stopAtlasScheduleFeedPoller(): void {
  pollerStopped = true;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
    logger.info('[ScheduleFeed] poller stopped');
  }
}

export function getAtlasScheduleFeedStatus(): {
  enabled: boolean;
  polling: boolean;
  intervalMs: number;
  lastPollAt: string | null;
  lastOutcome: AtlasScheduleFeedPollResult['status'] | null;
  lastError: string | null;
} {
  return {
    enabled: isAtlasScheduleFeedEnabled(),
    polling,
    intervalMs: getPollIntervalMs(),
    lastPollAt: lastPollAt?.toISOString() ?? null,
    lastOutcome,
    lastError,
  };
}
