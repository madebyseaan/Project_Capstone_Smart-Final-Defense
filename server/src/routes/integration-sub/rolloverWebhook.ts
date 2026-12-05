/**
 * rolloverWebhook.ts
 *
 * Inbound EnrollPro → SMART notification that a school-year rollover was
 * committed in EnrollPro. Runs the same unified sync as Admin → System
 * Settings → "Sync All", but only after dropping school-year caches so the
 * very first read after the rollover resolves the new active year.
 *
 * Auth: serviceAuth (X-EnrollPro-API-Key). CSRF is exempt because the path
 * contains "-webhook" (see middleware/csrf.ts).
 * Contract: docs/ENROLLPRO_ROLLOVER_WEBHOOK_CONTRACT.md
 *
 * Flow:
 *   1. Validate the payload.
 *   2. Reply 202 immediately (EnrollPro should not wait on a full sync).
 *   3. Drop school-year caches, then verify EnrollPro reports `toYear` as the
 *      live active year (retrying briefly — the rollover commit may still be
 *      in flight when the webhook lands).
 *   4. Wait for any in-flight sync to finish, then run a forced unified sync
 *      with source "enrollpro-rollover".
 *   5. Write an audit log entry. The sync itself writes SyncHistory and
 *      broadcasts SSE events, so all portals refresh without a manual click.
 */

import { Router, Request, Response } from "express";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { serviceAuth } from "../../middleware/serviceAuth";
import { rolloverWebhookSchema, type RolloverWebhookPayload } from "../../schemas/rollover";
import { getIntegrationV1ActiveSchoolYear } from "../../lib/enrollproClient";
import { invalidateSchoolYearCache } from "../../lib/schoolYearResolver";
import { invalidatePrefix } from "../../lib/syncCache";
import { invalidateAtlasSchoolYearCache } from "../../lib/sync/httpClient";
import { isUnifiedSyncRunning, runUnifiedSync } from "../../lib/syncCoordinator";
import { createAuditLog } from "../../lib/audit";
import { logger } from "../../lib/logger";

export const ROLLOVER_WEBHOOK_SOURCE = "enrollpro-rollover";

const DEFAULT_RETRY_DELAYS_MS = [0, 5_000, 15_000, 30_000];
const DEFAULT_IDLE_WAIT_MS = 90_000;
const DEDUPE_TTL_MS = 10 * 60 * 1000;
const IDLE_POLL_MS = 2_000;

const seenEvents = new Map<string, number>();

/** Test helper — clears the in-memory idempotency window. */
export function resetRolloverWebhookState(): void {
  seenEvents.clear();
}

export interface RolloverWebhookOutcome {
  triggered: boolean;
  reason?: "active-year-mismatch" | "sync-busy" | "sync-failed";
  activeYear?: string | null;
  error?: string;
}

type ActiveYearCheck =
  | { status: "match"; activeYear: string }
  | { status: "mismatch"; activeYear: string | null }
  | { status: "unreachable"; error: string };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function normalizeYearLabel(value: string): string {
  return value.trim().toUpperCase().replace(/^SY\s*/, "").replace(/\s+/g, "");
}

function getRetryDelaysMs(): number[] {
  const raw = process.env.ROLLOVER_WEBHOOK_RETRY_DELAYS_MS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_RETRY_DELAYS_MS;
  const parsed = raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((ms) => Number.isFinite(ms) && ms >= 0);
  return parsed.length > 0 ? parsed : DEFAULT_RETRY_DELAYS_MS;
}

function getIdleWaitMs(): number {
  const raw = process.env.ROLLOVER_WEBHOOK_IDLE_WAIT_MS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_IDLE_WAIT_MS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_IDLE_WAIT_MS;
}

function dedupeKeyFor(payload: RolloverWebhookPayload): string {
  if (payload.eventId) return `id:${payload.eventId}`;
  return `year:${normalizeYearLabel(payload.toYear)}:${payload.occurredAt ?? "no-timestamp"}`;
}

function isDuplicate(key: string): boolean {
  const seenAt = seenEvents.get(key);
  if (seenAt === undefined) return false;
  if (Date.now() - seenAt > DEDUPE_TTL_MS) {
    seenEvents.delete(key);
    return false;
  }
  return true;
}

async function verifyEnrollProActiveYear(toYear: string): Promise<ActiveYearCheck> {
  try {
    const active = await getIntegrationV1ActiveSchoolYear();
    if (!active?.yearLabel) {
      return { status: "unreachable", error: "EnrollPro returned no active school year" };
    }
    return normalizeYearLabel(active.yearLabel) === normalizeYearLabel(toYear)
      ? { status: "match", activeYear: active.yearLabel }
      : { status: "mismatch", activeYear: active.yearLabel };
  } catch (err: unknown) {
    return { status: "unreachable", error: errorMessage(err) };
  }
}

async function waitForIdleSync(): Promise<boolean> {
  const deadline = Date.now() + getIdleWaitMs();
  while (isUnifiedSyncRunning() && Date.now() < deadline) {
    await sleep(IDLE_POLL_MS);
  }
  return !isUnifiedSyncRunning();
}

async function writeAudit(
  payload: RolloverWebhookPayload,
  meta: { ip?: string },
  outcome: "success" | "failure",
  details: string,
): Promise<void> {
  try {
    await createAuditLog(
      AuditAction.CONFIG,
      { id: "system", firstName: "EnrollPro", lastName: "Webhook", role: "ADMIN" },
      `Rollover webhook: ${payload.toYear}`,
      "Integration",
      details,
      meta.ip,
      outcome === "success" ? AuditSeverity.INFO : AuditSeverity.WARNING,
      undefined,
      {
        source: "enrollpro-rollover-webhook",
        event: payload.event ?? "school-year.rollover",
        eventId: payload.eventId ?? null,
        fromYear: payload.fromYear ?? null,
        toYear: payload.toYear,
        occurredAt: payload.occurredAt ?? null,
      },
      outcome,
    );
  } catch (err: unknown) {
    logger.error(`[RolloverWebhook] Failed to write audit log: ${errorMessage(err)}`);
  }
}

/**
 * Verifies the rollover is visible in EnrollPro, then runs a forced unified
 * sync. Exported for direct testing.
 */
export async function processRolloverEvent(
  payload: RolloverWebhookPayload,
  meta: { ip?: string } = {},
): Promise<RolloverWebhookOutcome> {
  // Drop school-year-scoped caches BEFORE anything else. Even if verification
  // below fails, no reader may keep serving the outgoing year.
  invalidateSchoolYearCache();
  invalidatePrefix("enrollpro:schoolYear:");
  invalidateAtlasSchoolYearCache();
  invalidatePrefix("atlas-teaching-load:");

  const delays = getRetryDelaysMs();
  let check: ActiveYearCheck | null = null;

  for (let attempt = 0; attempt < delays.length; attempt += 1) {
    if (delays[attempt] > 0) await sleep(delays[attempt]);
    check = await verifyEnrollProActiveYear(payload.toYear);

    if (check.status === "match") break;

    logger.warn(
      `[RolloverWebhook] Active-year check ${attempt + 1}/${delays.length} failed — ` +
        (check.status === "mismatch"
          ? `EnrollPro reports ${check.activeYear ?? "an unknown year"} as active, expected ${payload.toYear}`
          : `EnrollPro unreachable: ${check.error}`),
    );
  }

  // A confirmed mismatch means the rollover is not committed yet. Fail closed
  // and let EnrollPro's retry (or the 5-minute scheduler) pick it up.
  if (check?.status === "mismatch") {
    const message =
      `EnrollPro still reports ${check.activeYear ?? "an unknown year"} as active ` +
      `(expected ${payload.toYear}). Sync not triggered.`;
    logger.warn(`[RolloverWebhook] ${message}`);
    await writeAudit(payload, meta, "failure", message);
    return { triggered: false, reason: "active-year-mismatch", activeYear: check.activeYear };
  }

  const idle = await waitForIdleSync();
  if (!idle) {
    const message =
      "A sync cycle was still running after waiting — rollover sync deferred to the scheduler.";
    logger.warn(`[RolloverWebhook] ${message}`);
    await writeAudit(payload, meta, "failure", message);
    return { triggered: false, reason: "sync-busy" };
  }

  // "unreachable" after every retry still triggers the sync: runUnifiedSync
  // has its own dependency guards and will skip cleanly if EnrollPro is down.
  const verification = check?.status === "match" ? "verified" : "unverified";
  logger.info(`[RolloverWebhook] Triggering sync for ${payload.toYear} (verification: ${verification})`);

  try {
    const result = await runUnifiedSync({
      source: ROLLOVER_WEBHOOK_SOURCE,
      forceBranding: true,
      metadata: {
        rolloverWebhook: {
          event: payload.event ?? "school-year.rollover",
          eventId: payload.eventId ?? null,
          fromYear: payload.fromYear ?? null,
          toYear: payload.toYear,
          occurredAt: payload.occurredAt ?? null,
          verification,
        },
      },
    });

    if (result.error) {
      const message = `Rollover sync failed: ${result.error}`;
      logger.warn(`[RolloverWebhook] ${message}`);
      await writeAudit(payload, meta, "failure", message);
      return { triggered: true, reason: "sync-failed", error: result.error };
    }

    await writeAudit(
      payload,
      meta,
      "success",
      `Rollover sync completed — ${result.enrollpro?.studentsFetched ?? 0} learners, ` +
        `${result.enrollpro?.advisoriesSynced ?? 0} sections, ` +
        `${result.atlas?.matched ?? 0} teaching loads.`,
    );
    return { triggered: true };
  } catch (err: unknown) {
    const message = errorMessage(err);
    logger.error(`[RolloverWebhook] Rollover sync threw: ${message}`);
    await writeAudit(payload, meta, "failure", `Rollover sync threw: ${message}`);
    return { triggered: true, reason: "sync-failed", error: message };
  }
}

export function registerRolloverWebhook(router: Router): void {
  router.post("/rollover-webhook", serviceAuth, (req: Request, res: Response): void => {
    const parsed = rolloverWebhookSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        code: "INVALID_PAYLOAD",
        message: "Rollover webhook payload is invalid",
        errors: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
      return;
    }

    const payload = parsed.data;
    const key = dedupeKeyFor(payload);

    if (isDuplicate(key)) {
      logger.info(`[RolloverWebhook] Duplicate delivery ignored (${key})`);
      res.status(200).json({ status: "duplicate", eventId: payload.eventId ?? null });
      return;
    }

    seenEvents.set(key, Date.now());

    res.status(202).json({
      status: "accepted",
      eventId: payload.eventId ?? null,
      toYear: payload.toYear,
      message: "Rollover accepted — sync runs once EnrollPro reports the new year as active.",
    });

    void processRolloverEvent(payload, { ip: req.ip })
      .then((outcome) => {
        // Allow a later EnrollPro retry to trigger the sync if the rollover
        // commit was not visible yet or a busy cycle deferred it.
        if (outcome.reason === "active-year-mismatch" || outcome.reason === "sync-busy") {
          seenEvents.delete(key);
        }
      })
      .catch((err: unknown) => {
        logger.error(`[RolloverWebhook] Background processing failed: ${errorMessage(err)}`);
      });
  });
}

export default registerRolloverWebhook;
