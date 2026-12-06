/**
 * atlas-service-separation.test.ts — ATLAS `/faculty` service separation.
 * Death/left is a reason on an explicit event; a missing date is not guessed.
 */

import { describe, it, expect } from "vitest";
import { resolveAtlasServiceSeparation, shouldReactivateAtlasReversal } from "../lib/atlasSync";

describe("ATLAS service separation", () => {
  it("maps SEPARATED + DECEASED", () => {
    const result = resolveAtlasServiceSeparation({
      serviceStatus: "SEPARATED",
      serviceReason: "DECEASED",
      serviceEffectiveDate: "2026-12-05T00:00:00.000Z",
    });
    expect(result?.reason).toBe("DECEASED");
    expect(result?.effectiveDate.toISOString().slice(0, 10)).toBe("2026-12-05");
  });

  it("maps SEPARATED + LEFT", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "SEPARATED",
        serviceReason: "LEFT",
        serviceEffectiveDate: "2026-12-05",
      })?.reason,
    ).toBe("LEFT");
  });

  it("maps the existing permanent buckets", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        serviceEffectiveDate: "2026-12-05",
      })?.reason,
    ).toBe("RESIGNED");
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "DROPPED_FROM_ROLLS",
        serviceEffectiveDate: "2026-12-05",
      })?.reason,
    ).toBe("LEFT");
  });

  it("maps SEPARATED with no reason to OTHER, never LEFT", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "SEPARATED",
        serviceReason: null,
        serviceEffectiveDate: "2026-12-05",
      })?.reason,
    ).toBe("OTHER");
  });

  it("does not use serviceUntilDate as a separation date", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "SEPARATED",
        serviceReason: "LEFT",
        serviceUntilDate: "2026-12-05",
      }),
    ).toBeNull();
  });

  it("returns null when the date is missing or invalid", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "SEPARATED",
        serviceReason: "DECEASED",
      }),
    ).toBeNull();
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "SEPARATED",
        serviceReason: "DECEASED",
        serviceEffectiveDate: "not-a-date",
      }),
    ).toBeNull();
  });

  it("ignores non-separation statuses", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "ACTIVE",
        serviceEffectiveDate: "2026-12-05",
      }),
    ).toBeNull();
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "ON_LEAVE",
        serviceEffectiveDate: "2026-12-05",
      }),
    ).toBeNull();
  });
});

describe("ATLAS departure reversal", () => {
  const base = {
    hasLocalDeparture: true,
    isOwnerInLoad: true,
    isInAtlasDepartures: false,
    departureSource: "ATLAS",
    atlasServiceStatus: "ACTIVE",
  };

  it("reactivates only when the departure is gone and ownership is restored", () => {
    expect(shouldReactivateAtlasReversal(base)).toBe(true);
    expect(shouldReactivateAtlasReversal({ ...base, isInAtlasDepartures: true })).toBe(false);
    expect(shouldReactivateAtlasReversal({ ...base, isOwnerInLoad: false })).toBe(false);
    expect(shouldReactivateAtlasReversal({ ...base, hasLocalDeparture: false })).toBe(false);
  });

  it("only reverses an ATLAS-sourced departure", () => {
    expect(shouldReactivateAtlasReversal({ ...base, departureSource: "ENROLLPRO" })).toBe(false);
    expect(shouldReactivateAtlasReversal({ ...base, departureSource: "ADMIN" })).toBe(false);
    expect(shouldReactivateAtlasReversal({ ...base, departureSource: null })).toBe(false);
  });

  it("does not reverse a terminal separation", () => {
    for (const status of ["SEPARATED", "RETIRED_RESIGNED", "DROPPED_FROM_ROLLS", null, ""]) {
      expect(shouldReactivateAtlasReversal({ ...base, atlasServiceStatus: status })).toBe(false);
    }
    expect(shouldReactivateAtlasReversal({ ...base, atlasServiceStatus: "ON_LEAVE" })).toBe(true);
  });
});
