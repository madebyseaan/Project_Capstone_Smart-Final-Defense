/**
 * rollover-webhook.test.ts
 *
 * EnrollPro → SMART rollover notification: auth, validation, idempotency,
 * active-year verification and unified-sync triggering.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import { Router } from "express";
import request from "supertest";

vi.mock("../lib/enrollproClient", () => ({
  getIntegrationV1ActiveSchoolYear: vi.fn(),
}));
vi.mock("../lib/syncCoordinator", () => ({
  runUnifiedSync: vi.fn(),
  isUnifiedSyncRunning: vi.fn(() => false),
}));
vi.mock("../lib/schoolYearResolver", () => ({
  invalidateSchoolYearCache: vi.fn(),
}));
vi.mock("../lib/syncCache", () => ({
  invalidatePrefix: vi.fn(),
}));
vi.mock("../lib/sync/httpClient", () => ({
  invalidateAtlasSchoolYearCache: vi.fn(),
}));
vi.mock("../lib/audit", () => ({
  createAuditLog: vi.fn(),
}));
vi.mock("../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import registerRolloverWebhook, {
  resetRolloverWebhookState,
} from "../routes/integration-sub/rolloverWebhook";
import { getIntegrationV1ActiveSchoolYear } from "../lib/enrollproClient";
import { isUnifiedSyncRunning, runUnifiedSync } from "../lib/syncCoordinator";
import type { UnifiedSyncResult } from "../lib/syncCoordinator";
import { invalidateSchoolYearCache } from "../lib/schoolYearResolver";
import { invalidatePrefix } from "../lib/syncCache";
import { invalidateAtlasSchoolYearCache } from "../lib/sync/httpClient";
import { createAuditLog } from "../lib/audit";

const KEY = "rollover-secret";
const ORIGINAL_KEY = process.env.ENROLLPRO_API_KEY;
const ORIGINAL_DELAYS = process.env.ROLLOVER_WEBHOOK_RETRY_DELAYS_MS;
const ORIGINAL_IDLE = process.env.ROLLOVER_WEBHOOK_IDLE_WAIT_MS;

const activeYear = vi.mocked(getIntegrationV1ActiveSchoolYear);
const unifiedSync = vi.mocked(runUnifiedSync);
const isRunning = vi.mocked(isUnifiedSyncRunning);
const audit = vi.mocked(createAuditLog);

const OK_RESULT: UnifiedSyncResult = {
  timestamp: new Date().toISOString(),
  durationMs: 12,
  enrollpro: {
    advisoriesSynced: 4,
    studentsFetched: 10,
    studentsSynced: 8,
    studentsSkipped: 2,
    studentsDropped: 0,
    teachersMatched: 3,
    errors: [],
  },
  atlas: { matched: 3, created: 0, deleted: 0, teachersWithLoads: 3, errors: [] },
  transferees: null,
  branding: true,
  aims: null,
};

function makeApp() {
  const app = express();
  app.use(express.json());
  const router = Router();
  registerRolloverWebhook(router);
  app.use("/api/integration", router);
  return app;
}

function post(body: Record<string, unknown>) {
  return request(makeApp())
    .post("/api/integration/rollover-webhook")
    .set("x-enrollpro-api-key", process.env.ENROLLPRO_API_KEY ?? KEY)
    .send(body);
}

function webhookMetadata(): { rolloverWebhook?: Record<string, unknown> } {
  const options = unifiedSync.mock.calls[0]?.[0];
  return (options?.metadata ?? {}) as { rolloverWebhook?: Record<string, unknown> };
}

const VALID_BODY = {
  eventId: "evt-2026-rollover",
  fromYear: "2026-2027",
  toYear: "2027-2028",
  occurredAt: "2026-11-28T10:00:00Z",
};

beforeEach(() => {
  process.env.ENROLLPRO_API_KEY = KEY;
  // No retry delays in tests — background processing resolves immediately.
  process.env.ROLLOVER_WEBHOOK_RETRY_DELAYS_MS = "0";
  process.env.ROLLOVER_WEBHOOK_IDLE_WAIT_MS = "0";
  resetRolloverWebhookState();
  vi.clearAllMocks();

  isRunning.mockReturnValue(false);
  activeYear.mockResolvedValue({ id: 2, yearLabel: "2027-2028" });
  unifiedSync.mockResolvedValue(OK_RESULT);
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.ENROLLPRO_API_KEY;
  else process.env.ENROLLPRO_API_KEY = ORIGINAL_KEY;

  if (ORIGINAL_DELAYS === undefined) delete process.env.ROLLOVER_WEBHOOK_RETRY_DELAYS_MS;
  else process.env.ROLLOVER_WEBHOOK_RETRY_DELAYS_MS = ORIGINAL_DELAYS;

  if (ORIGINAL_IDLE === undefined) delete process.env.ROLLOVER_WEBHOOK_IDLE_WAIT_MS;
  else process.env.ROLLOVER_WEBHOOK_IDLE_WAIT_MS = ORIGINAL_IDLE;
});

describe("POST /api/integration/rollover-webhook — auth", () => {
  it("fails closed when ENROLLPRO_API_KEY is not configured", async () => {
    delete process.env.ENROLLPRO_API_KEY;
    const res = await request(makeApp())
      .post("/api/integration/rollover-webhook")
      .send(VALID_BODY);

    expect(res.status).toBe(401);
    expect(unifiedSync).not.toHaveBeenCalled();
  });

  it("rejects a wrong key", async () => {
    const res = await request(makeApp())
      .post("/api/integration/rollover-webhook")
      .set("x-enrollpro-api-key", "wrong-key")
      .send(VALID_BODY);

    expect(res.status).toBe(401);
    expect(unifiedSync).not.toHaveBeenCalled();
  });
});

describe("POST /api/integration/rollover-webhook — validation", () => {
  it("rejects a payload without toYear", async () => {
    const res = await post({ eventId: "evt-missing-year" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_PAYLOAD");
    expect(unifiedSync).not.toHaveBeenCalled();
  });

  it("rejects an unparseable occurredAt", async () => {
    const res = await post({ ...VALID_BODY, occurredAt: "not-a-date" });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_PAYLOAD");
  });
});

describe("POST /api/integration/rollover-webhook — processing", () => {
  it("accepts, clears year caches and triggers a forced unified sync", async () => {
    const res = await post(VALID_BODY);

    expect(res.status).toBe(202);
    expect(res.body.status).toBe("accepted");

    await vi.waitFor(() => expect(unifiedSync).toHaveBeenCalledTimes(1));

    expect(invalidateSchoolYearCache).toHaveBeenCalled();
    expect(invalidatePrefix).toHaveBeenCalledWith("enrollpro:schoolYear:");
    expect(invalidateAtlasSchoolYearCache).toHaveBeenCalled();
    expect(invalidatePrefix).toHaveBeenCalledWith("atlas-teaching-load:");
    expect(unifiedSync).toHaveBeenCalledWith(
      expect.objectContaining({ source: "enrollpro-rollover", forceBranding: true }),
    );

    const webhook = webhookMetadata();
    expect(webhook.rolloverWebhook).toMatchObject({
      eventId: "evt-2026-rollover",
      fromYear: "2026-2027",
      toYear: "2027-2028",
      verification: "verified",
    });

    await vi.waitFor(() => expect(audit).toHaveBeenCalledTimes(1));
    expect(audit.mock.calls[0][9]).toBe("success");
  });

  it("ignores a duplicate delivery of the same eventId", async () => {
    const first = await post(VALID_BODY);
    expect(first.status).toBe(202);

    await vi.waitFor(() => expect(unifiedSync).toHaveBeenCalledTimes(1));

    const second = await post(VALID_BODY);
    expect(second.status).toBe(200);
    expect(second.body.status).toBe("duplicate");
    expect(unifiedSync).toHaveBeenCalledTimes(1);
  });

  it("does not trigger a sync while EnrollPro still reports the outgoing year", async () => {
    activeYear.mockResolvedValue({ id: 1, yearLabel: "2026-2027" });

    const res = await post(VALID_BODY);
    expect(res.status).toBe(202);

    await vi.waitFor(() => expect(audit).toHaveBeenCalledTimes(1));

    expect(unifiedSync).not.toHaveBeenCalled();
    expect(audit.mock.calls[0][9]).toBe("failure");
    expect(String(audit.mock.calls[0][4])).toMatch(/still reports 2026-2027/i);
  });

  it("retries and syncs once the rollover commit becomes visible", async () => {
    process.env.ROLLOVER_WEBHOOK_RETRY_DELAYS_MS = "0,0,0";
    activeYear
      .mockResolvedValueOnce({ id: 1, yearLabel: "2026-2027" })
      .mockResolvedValue({ id: 2, yearLabel: "SY 2027-2028" });

    const res = await post(VALID_BODY);
    expect(res.status).toBe(202);

    await vi.waitFor(() => expect(unifiedSync).toHaveBeenCalledTimes(1));

    expect(activeYear).toHaveBeenCalledTimes(2);
    expect(webhookMetadata().rolloverWebhook?.verification).toBe("verified");
  });

  it("records a failed sync in the audit trail", async () => {
    unifiedSync.mockResolvedValue({
      ...OK_RESULT,
      enrollpro: null,
      atlas: null,
      branding: false,
      error: "School-year rollover blocked — pending remedial",
    } satisfies UnifiedSyncResult);

    const res = await post(VALID_BODY);
    expect(res.status).toBe(202);

    await vi.waitFor(() => expect(audit).toHaveBeenCalledTimes(1));

    expect(unifiedSync).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][9]).toBe("failure");
    expect(String(audit.mock.calls[0][4])).toMatch(/rollover blocked/i);
  });
});
