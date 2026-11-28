/**
 * enrollpro-webhook.test.ts
 *
 * Generic EnrollPro invalidation webhook: auth header aliases, payload
 * tolerance, cache invalidation and sync triggering.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import { Router } from "express";
import request from "supertest";

vi.mock("../lib/syncCoordinator", () => ({
  triggerImmediateSync: vi.fn(),
}));
vi.mock("../lib/syncCache", () => ({
  invalidatePrefix: vi.fn(),
}));
vi.mock("../lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import registerEnrollProWebhook, {
  normalizeWebhookTopics,
} from "../routes/integration-sub/enrollproWebhook";
import { triggerImmediateSync } from "../lib/syncCoordinator";
import { invalidatePrefix } from "../lib/syncCache";

const KEY = "generic-webhook-secret";
const ORIGINAL_KEY = process.env.ENROLLPRO_API_KEY;

const trigger = vi.mocked(triggerImmediateSync);
const invalidate = vi.mocked(invalidatePrefix);

function makeApp() {
  const app = express();
  app.use(express.json());
  const router = Router();
  registerEnrollProWebhook(router);
  app.use("/api/integration", router);
  return app;
}

function post(body: Record<string, unknown>, header = "x-enrollpro-api-key", key = KEY) {
  return request(makeApp())
    .post("/api/integration/enrollpro-webhook")
    .set(header, key)
    .send(body);
}

beforeEach(() => {
  process.env.ENROLLPRO_API_KEY = KEY;
  vi.clearAllMocks();
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.ENROLLPRO_API_KEY;
  else process.env.ENROLLPRO_API_KEY = ORIGINAL_KEY;
});

describe("POST /api/integration/enrollpro-webhook — auth", () => {
  it("fails closed when ENROLLPRO_API_KEY is not configured", async () => {
    delete process.env.ENROLLPRO_API_KEY;
    const res = await post({ topics: ["enrollment"] });

    expect(res.status).toBe(401);
    expect(trigger).not.toHaveBeenCalled();
  });

  it("rejects a wrong key", async () => {
    const res = await post({ topics: ["enrollment"] }, "x-api-key", "wrong-key");

    expect(res.status).toBe(401);
    expect(trigger).not.toHaveBeenCalled();
  });

  it("accepts the legacy X-API-Key header", async () => {
    const res = await post({ topics: ["enrollment"] }, "x-api-key");

    expect(res.status).toBe(202);
    expect(trigger).toHaveBeenCalledWith("enrollpro-webhook");
  });

  it("accepts the current X-EnrollPro-API-Key header", async () => {
    const res = await post({ topics: ["sectioning"] }, "x-enrollpro-api-key");

    expect(res.status).toBe(202);
    expect(trigger).toHaveBeenCalledWith("enrollpro-webhook");
  });
});

describe("POST /api/integration/enrollpro-webhook — processing", () => {
  it("invalidates EnrollPro caches and triggers a sync", async () => {
    const res = await post({
      topics: ["school-year", "enrollment"],
      event: "invalidate",
      timestamp: "2026-11-28T10:00:00.000Z",
    });

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "accepted", topics: ["school-year", "enrollment"] });
    expect(invalidate).toHaveBeenCalledWith("enrollpro:", ["enrollpro:eosy:"]);
    expect(trigger).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveBeenCalledWith("enrollpro-webhook");
  });

  it("accepts an empty body as a full refresh hint", async () => {
    const res = await post({});

    expect(res.status).toBe(202);
    expect(res.body.topics).toEqual([]);
    expect(trigger).toHaveBeenCalledWith("enrollpro-webhook");
  });

  it("normalizes a comma-separated topics string", async () => {
    const res = await post({ topics: "enrollment, sectioning, faculty" });

    expect(res.status).toBe(202);
    expect(res.body.topics).toEqual(["enrollment", "sectioning", "faculty"]);
  });

  it("rejects an invalid topics type", async () => {
    const res = await post({ topics: 42 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("INVALID_PAYLOAD");
    expect(trigger).not.toHaveBeenCalled();
  });

  it("rejects an unparseable timestamp", async () => {
    const res = await post({ topics: ["enrollment"], timestamp: "not-a-date" });

    expect(res.status).toBe(400);
    expect(trigger).not.toHaveBeenCalled();
  });
});

describe("normalizeWebhookTopics", () => {
  it("trims arrays and drops empty entries", () => {
    expect(normalizeWebhookTopics([" enrollment ", ""])).toEqual(["enrollment"]);
  });

  it("splits strings on commas and whitespace", () => {
    expect(normalizeWebhookTopics("sectioning  faculty,students")).toEqual([
      "sectioning",
      "faculty",
      "students",
    ]);
  });

  it("returns an empty array for missing topics", () => {
    expect(normalizeWebhookTopics(undefined)).toEqual([]);
  });
});
