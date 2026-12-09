/**
 * term-context.test.ts — FIX-03a read model for EnrollPro's active-term contract.
 *
 * The EnrollPro client is mocked; no network, no DB writes. Cache TTL is
 * exercised by controlling Date.now().
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { MockInstance } from "vitest";
import type { EnrollProActiveTermPayload, TermWindow } from "../lib/enrollproClient";

const { activeTermMock } = vi.hoisted(() => ({ activeTermMock: vi.fn() }));

vi.mock("../lib/enrollproClient", () => ({
  getIntegrationV1ActiveTerm: activeTermMock,
}));

import { getTermContext, clearTermContextCache, TERM_CONTEXT_TTL_MS } from "../lib/termContext";

function termWindow(identity: string, order: number): TermWindow {
  return {
    identity,
    displayLabel: `TERM ${order}`,
    order,
    startDate: "2026-06-03",
    endDate: "2026-09-06",
    daysUntilStart: 19,
    startsWithinDays: true,
  };
}

function payload(overrides: Partial<EnrollProActiveTermPayload> = {}): EnrollProActiveTermPayload {
  return {
    schoolYearId: 12,
    schoolYearLabel: "2026-2027",
    termFormat: "TRIMESTER",
    termState: "ACTIVE",
    currentDate: "2026-06-12",
    currentDateTime: "2026-06-12T02:00:00.000Z",
    timeSource: "MOCKED",
    activeTerm: "T1",
    activeTermLabel: "TERM 1",
    upcomingTerm: termWindow("T2", 2),
    previousTerm: null,
    ...overrides,
  };
}

let nowMs = 0;
let dateNowSpy: MockInstance;

describe("getTermContext", () => {
  beforeEach(() => {
    clearTermContextCache();
    activeTermMock.mockReset();
    nowMs = 1_000_000;
    dateNowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
  });

  afterEach(() => {
    dateNowSpy.mockRestore();
    clearTermContextCache();
  });

  it("returns the active term, preserving termState and MOCKED time source", async () => {
    activeTermMock.mockResolvedValue(payload({ activeTerm: " t1 " }));

    const ctx = await getTermContext();

    expect(ctx.activeTerm).toBe("T1");
    expect(ctx.termState).toBe("ACTIVE");
    expect(ctx.timeSource).toBe("MOCKED");
    expect(ctx.currentDate).toBe("2026-06-12");
    expect(ctx.source).toBe("live");
    expect(ctx.stale).toBe(false);
    expect(ctx.verifiedAt).not.toBeNull();
  });

  it("UPCOMING: activeTerm is null and upcomingTerm is TERM 1", async () => {
    activeTermMock.mockResolvedValue(
      payload({
        termState: "UPCOMING",
        activeTerm: null,
        activeTermLabel: null,
        upcomingTerm: termWindow("T1", 1),
        previousTerm: null,
      }),
    );

    const ctx = await getTermContext();

    expect(ctx.activeTerm).toBeNull();
    expect(ctx.termState).toBe("UPCOMING");
    expect(ctx.upcomingTerm?.identity).toBe("T1");
    expect(ctx.previousTerm).toBeNull();
  });

  it("BETWEEN_TERMS: activeTerm is null and previous + upcoming are present", async () => {
    activeTermMock.mockResolvedValue(
      payload({
        termState: "BETWEEN_TERMS",
        activeTerm: null,
        activeTermLabel: null,
        upcomingTerm: termWindow("T2", 2),
        previousTerm: termWindow("T1", 1),
      }),
    );

    const ctx = await getTermContext();

    expect(ctx.activeTerm).toBeNull();
    expect(ctx.termState).toBe("BETWEEN_TERMS");
    expect(ctx.previousTerm?.identity).toBe("T1");
    expect(ctx.upcomingTerm?.identity).toBe("T2");
  });

  it("ENDED: activeTerm is null and previous is present without upcoming", async () => {
    activeTermMock.mockResolvedValue(
      payload({
        termState: "ENDED",
        activeTerm: null,
        activeTermLabel: null,
        upcomingTerm: null,
        previousTerm: termWindow("T3", 3),
      }),
    );

    const ctx = await getTermContext();

    expect(ctx.activeTerm).toBeNull();
    expect(ctx.termState).toBe("ENDED");
    expect(ctx.previousTerm?.identity).toBe("T3");
    expect(ctx.upcomingTerm).toBeNull();
  });

  it("UNSCHEDULED: activeTerm is null and the state is preserved", async () => {
    activeTermMock.mockResolvedValue(
      payload({
        termState: "UNSCHEDULED",
        activeTerm: null,
        activeTermLabel: null,
        upcomingTerm: null,
        previousTerm: null,
      }),
    );

    const ctx = await getTermContext();

    expect(ctx.activeTerm).toBeNull();
    expect(ctx.termState).toBe("UNSCHEDULED");
  });

  it("returns UNKNOWN without throwing when the client fails and nothing is cached", async () => {
    activeTermMock.mockRejectedValue(new Error("EnrollPro unreachable"));

    const ctx = await getTermContext();

    expect(ctx.termState).toBe("UNKNOWN");
    expect(ctx.activeTerm).toBeNull();
    expect(ctx.source).toBe("unknown");
    expect(ctx.stale).toBe(false);
  });

  it("returns the last verified context for the same year as stale after a failure", async () => {
    activeTermMock.mockResolvedValueOnce(payload());
    const first = await getTermContext();
    expect(first.source).toBe("live");

    nowMs += TERM_CONTEXT_TTL_MS + 1;
    activeTermMock.mockRejectedValueOnce(new Error("EnrollPro unreachable"));

    const second = await getTermContext();

    expect(second.schoolYearId).toBe(12);
    expect(second.activeTerm).toBe("T1");
    expect(second.source).toBe("cached");
    expect(second.stale).toBe(true);
    expect(second.verifiedAt).toBe(first.verifiedAt);
  });

  it("calls the client only once inside the TTL", async () => {
    activeTermMock.mockResolvedValue(payload());

    const first = await getTermContext();
    const second = await getTermContext();

    expect(activeTermMock).toHaveBeenCalledTimes(1);
    expect(first.source).toBe("live");
    expect(second.source).toBe("cached");
    expect(second.activeTerm).toBe("T1");
  });

  it("refetches when the school-year id changes", async () => {
    activeTermMock.mockResolvedValueOnce(payload());
    const first = await getTermContext();
    expect(first.schoolYearId).toBe(12);

    nowMs += TERM_CONTEXT_TTL_MS + 1;
    activeTermMock.mockResolvedValueOnce(
      payload({ schoolYearId: 13, schoolYearLabel: "2027-2028" }),
    );

    const second = await getTermContext();

    expect(activeTermMock).toHaveBeenCalledTimes(2);
    expect(second.schoolYearId).toBe(13);
    expect(second.schoolYearLabel).toBe("2027-2028");
  });

  it("force bypasses the cache", async () => {
    activeTermMock.mockResolvedValueOnce(payload());
    await getTermContext();

    activeTermMock.mockResolvedValueOnce(payload({ activeTerm: "T2", activeTermLabel: "TERM 2" }));
    const forced = await getTermContext({ force: true });

    expect(activeTermMock).toHaveBeenCalledTimes(2);
    expect(forced.activeTerm).toBe("T2");
    expect(forced.source).toBe("live");
  });
});
