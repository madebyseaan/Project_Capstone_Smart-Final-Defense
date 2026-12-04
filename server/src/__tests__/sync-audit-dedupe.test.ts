/**
 * sync-audit-dedupe.test.ts — The sync warnings used to write an identical
 * AuditLog row every 5 minutes. The throttle must log once per TTL, not once
 * per cycle, and must be per-condition.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  getAuditThrottleKeys,
  resetAuditThrottle,
  shouldLogCondition,
} from "../lib/auditThrottle";

const HOUR = 60 * 60_000;

beforeEach(() => {
  resetAuditThrottle();
});

describe("shouldLogCondition", () => {
  it("logs the first occurrence", () => {
    expect(shouldLogCondition("enrollpro:stale", HOUR, 1_000)).toBe(true);
    expect(getAuditThrottleKeys()).toContain("enrollpro:stale");
  });

  it("suppresses repeats inside the TTL", () => {
    const start = 1_000;
    expect(shouldLogCondition("enrollpro:stale", HOUR, start)).toBe(true);
    expect(shouldLogCondition("enrollpro:stale", HOUR, start + 5 * 60_000)).toBe(false);
    expect(shouldLogCondition("enrollpro:stale", HOUR, start + 59 * 60_000)).toBe(false);
  });

  it("logs again after the TTL", () => {
    const start = 1_000;
    expect(shouldLogCondition("enrollpro:stale", HOUR, start)).toBe(true);
    expect(shouldLogCondition("enrollpro:stale", HOUR, start + HOUR + 1)).toBe(true);
  });

  it("keeps conditions independent", () => {
    expect(shouldLogCondition("enrollpro:stale", HOUR, 1_000)).toBe(true);
    expect(shouldLogCondition("atlas:stale", HOUR, 1_001)).toBe(true);
    expect(shouldLogCondition("enrollpro:stale", HOUR, 1_002)).toBe(false);
  });

  it("can reset one condition without clearing the others", () => {
    shouldLogCondition("a", HOUR, 1_000);
    shouldLogCondition("b", HOUR, 1_000);
    resetAuditThrottle("a");
    expect(getAuditThrottleKeys()).toEqual(["b"]);
    expect(shouldLogCondition("a", HOUR, 1_001)).toBe(true);
  });
});
