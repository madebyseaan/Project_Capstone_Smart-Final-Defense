/**
 * atlas-year-alignment.test.ts — 2026-12-05 rollover cache recovery.
 *
 * The ATLAS active-year resolution is cached for five minutes. A value resolved
 * just before a school-year rollover can outlive the rollover; the mismatch
 * guard must then re-check the live year once before failing closed.
 *
 * These tests pin the retry policy, the double invalidation on failure, and the
 * no-loop guarantee.
 */
import { describe, it, expect, vi } from "vitest";
import { alignAtlasYear, type AtlasYearRef } from "../lib/atlasYearAlignment";

const CURRENT: AtlasYearRef = { id: 3, source: "runtime-context" };

describe("alignAtlasYear", () => {
  it("returns immediately when the years already match", async () => {
    const invalidate = vi.fn();
    const resolveFresh = vi.fn();

    const result = await alignAtlasYear(CURRENT, 3, { invalidate, resolveFresh });

    expect(result).toEqual({ aligned: true, year: CURRENT, refreshed: false });
    expect(invalidate).not.toHaveBeenCalled();
    expect(resolveFresh).not.toHaveBeenCalled();
  });

  it("drops the cache, retries once, and recovers when the live year matches", async () => {
    const invalidate = vi.fn();
    const resolveFresh = vi.fn(async (): Promise<AtlasYearRef> => ({
      id: 4,
      source: "runtime-context",
    }));

    const result = await alignAtlasYear(CURRENT, 4, { invalidate, resolveFresh });

    expect(result).toEqual({
      aligned: true,
      year: { id: 4, source: "runtime-context" },
      refreshed: true,
    });
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(resolveFresh).toHaveBeenCalledTimes(1);
  });

  it("fails closed after one retry and does not pin the mismatch", async () => {
    const invalidate = vi.fn();
    const resolveFresh = vi.fn(async (): Promise<AtlasYearRef> => ({
      id: 3,
      source: "runtime-context",
    }));

    const result = await alignAtlasYear(CURRENT, 4, { invalidate, resolveFresh });

    expect(result).toEqual({
      aligned: false,
      year: { id: 3, source: "runtime-context" },
      refreshed: true,
    });
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(resolveFresh).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the live lookup returns null", async () => {
    const invalidate = vi.fn();
    const resolveFresh = vi.fn(async (): Promise<null> => null);

    const result = await alignAtlasYear(CURRENT, 4, { invalidate, resolveFresh });

    expect(result).toEqual({ aligned: false, year: null, refreshed: true });
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(resolveFresh).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the live lookup throws", async () => {
    const invalidate = vi.fn();
    const resolveFresh = vi.fn(async (): Promise<AtlasYearRef> => {
      throw new Error("ATLAS unavailable");
    });

    const result = await alignAtlasYear(CURRENT, 4, { invalidate, resolveFresh });

    expect(result).toEqual({ aligned: false, year: null, refreshed: true });
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(resolveFresh).toHaveBeenCalledTimes(1);
  });
});
