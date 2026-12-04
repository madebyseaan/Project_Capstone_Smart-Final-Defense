/**
 * atlas-schedule-feed.test.ts — pure contract tests for the ATLAS signed
 * schedule-event feed (no DB, no network).
 *
 * Covers the two things that must not regress: the exact HMAC canonical
 * strings, and the at-least-once cursor/dedupe semantics.
 */
import crypto from "crypto";
import { describe, expect, it } from "vitest";
import {
  buildFeedQuery,
  buildScheduleFeedRequestSignature,
  isScheduleFeedTimestampFresh,
  verifyScheduleFeedResponse,
} from "../lib/atlasScheduleFeedSignature";
import {
  mergeSeenEventIds,
  nextCursorIfForward,
  normalizeScheduleFeedPage,
  parseSeenEventIds,
} from "../lib/atlasScheduleFeedEvents";

const SECRET = "0123456789abcdef0123456789abcdef";
const NOW_MS = 1_700_000_000_000; // seconds = 1700000000

describe("schedule feed query + request signature", () => {
  it("keeps the caller's pair order and encodes values", () => {
    const query = buildFeedQuery([
      ["schoolId", 1],
      ["schoolYearId", 2026],
      ["termIndex", 1],
      ["after", "0"],
      ["limit", 50],
      ["note", "a b&c"],
    ]);
    expect(query).toBe("schoolId=1&schoolYearId=2026&termIndex=1&after=0&limit=50&note=a%20b%26c");
  });

  it("drops null/undefined/empty pairs", () => {
    expect(buildFeedQuery([
      ["a", 1],
      ["b", null],
      ["c", undefined],
      ["d", ""],
    ])).toBe("a=1");
  });

  it("signs the documented canonical string exactly", () => {
    const timestamp = 1_700_000_000;
    const path = "/api/v1/integration/smart/schedule-events";
    const rawQuery = "schoolId=1&schoolYearId=2026&termIndex=1&after=0&limit=50";

    const expected = crypto
      .createHmac("sha256", SECRET)
      .update(`${timestamp}.GET.${path}.${rawQuery}`)
      .digest("hex");

    expect(buildScheduleFeedRequestSignature({
      secret: SECRET,
      timestamp,
      method: "get", // normalized to GET
      path,
      rawQuery,
    })).toBe(expected);
  });
});

describe("schedule feed response verification", () => {
  const body = JSON.stringify({ events: [], nextCursor: 7, schemaVersion: 1 });
  const timestamp = Math.floor(NOW_MS / 1000);
  const signature = crypto
    .createHmac("sha256", SECRET)
    .update(`${timestamp}.${body}`)
    .digest("hex");

  it("accepts a fresh, correctly signed body", () => {
    expect(verifyScheduleFeedResponse({
      secret: SECRET,
      timestamp,
      body,
      signature,
      nowMs: NOW_MS,
    })).toEqual({ ok: true, timestamp });
  });

  it("accepts a sha256= prefix", () => {
    expect(verifyScheduleFeedResponse({
      secret: SECRET,
      timestamp,
      body,
      signature: `sha256=${signature}`,
      nowMs: NOW_MS,
    }).ok).toBe(true);
  });

  it("rejects a stale timestamp", () => {
    expect(verifyScheduleFeedResponse({
      secret: SECRET,
      timestamp,
      body,
      signature,
      nowMs: NOW_MS + 301_000,
    })).toEqual({ ok: false, reason: "STALE" });
  });

  it("rejects a tampered body", () => {
    expect(verifyScheduleFeedResponse({
      secret: SECRET,
      timestamp,
      body: body.replace("7", "8"),
      signature,
      nowMs: NOW_MS,
    })).toEqual({ ok: false, reason: "INVALID" });
  });

  it("rejects a missing header", () => {
    expect(verifyScheduleFeedResponse({
      secret: SECRET,
      timestamp,
      body,
      signature: null,
      nowMs: NOW_MS,
    })).toEqual({ ok: false, reason: "MISSING" });
  });

  it("checks the timestamp window symmetry", () => {
    expect(isScheduleFeedTimestampFresh(timestamp, NOW_MS)).toBe(true);
    expect(isScheduleFeedTimestampFresh(timestamp - 300, NOW_MS)).toBe(true);
    expect(isScheduleFeedTimestampFresh(timestamp - 301, NOW_MS)).toBe(false);
    expect(isScheduleFeedTimestampFresh("not-a-number", NOW_MS)).toBe(false);
  });
});

describe("schedule feed page normalization", () => {
  it("normalizes ids/markers and skips malformed events", () => {
    const page = normalizeScheduleFeedPage({
      events: [
        {
          eventId: "evt-1",
          eventType: "SCHEDULE_PUBLISHED",
          occurredAt: "2026-12-03T01:02:03.000Z",
          schoolId: 1,
          schoolYearId: 2026,
          termIndex: 1,
          runId: 315,
          publishedRevisionId: 42,
          revisionMarker: "run=315|revision=42",
          affectedFacultyExternalIds: ["10", 11, "10"],
          schemaVersion: 1,
        },
        { eventId: "evt-2" }, // missing eventType
        { eventType: "SCHEDULE_REVISED" }, // missing eventId
      ],
      nextCursor: 99,
      schemaVersion: 1,
    });

    expect(page.invalidEvents).toBe(2);
    expect(page.nextCursor).toBe("99");
    expect(page.events).toHaveLength(1);
    expect(page.events[0]).toMatchObject({
      eventId: "evt-1",
      eventType: "SCHEDULE_PUBLISHED",
      schoolId: 1,
      termIndex: 1,
      revisionMarker: "run=315|revision=42",
      affectedFacultyExternalIds: ["10", "11"],
    });
  });

  it("treats CURSOR_BEFORE_RETENTION as a resync signal", () => {
    const page = normalizeScheduleFeedPage({
      events: [],
      code: "CURSOR_BEFORE_RETENTION",
      retentionFloorCursor: "500",
    });
    expect(page.resyncRequired).toBe(true);
    expect(page.retentionFloorCursor).toBe("500");
  });

  it("treats an explicit resyncRequired flag as a resync signal", () => {
    expect(normalizeScheduleFeedPage({ events: [], resyncRequired: true }).resyncRequired).toBe(true);
  });
});

describe("schedule feed dedupe window", () => {
  it("dedupes, preserves order, and keeps the newest ids", () => {
    expect(mergeSeenEventIds(["a", "b"], ["b", "c"], 2)).toEqual(["b", "c"]);
    expect(mergeSeenEventIds(["a"], ["b", "c"], 10)).toEqual(["a", "b", "c"]);
  });

  it("parses persisted JSON defensively", () => {
    expect(parseSeenEventIds(["a", "a", "", 3, null])).toEqual(["a"]);
    expect(parseSeenEventIds(null)).toEqual([]);
    expect(parseSeenEventIds({ nope: true })).toEqual([]);
  });

  it("only advances numeric cursors forward", () => {
    expect(nextCursorIfForward("10", "11")).toBe("11");
    expect(nextCursorIfForward("10", "10")).toBeNull();
    expect(nextCursorIfForward("10", "9")).toBeNull();
    expect(nextCursorIfForward("10", null)).toBeNull();
    expect(nextCursorIfForward("opaque-a", "opaque-b")).toBe("opaque-b");
  });
});
