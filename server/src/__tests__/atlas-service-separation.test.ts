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
    // FIX-07a: the combined ATLAS bucket has no distinguishing data, so it is
    // recorded as RETIRED_OR_RESIGNED instead of guessing "Resigned".
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        serviceEffectiveDate: "2026-12-05",
      })?.reason,
    ).toBe("RETIRED_OR_RESIGNED");
    // Anti-regression: DROPPED_FROM_ROLLS has always meant LEFT here and in
    // EnrollPro's mapper; FIX-07a does not change it.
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

describe("ATLAS retirement vs resignation (FIX-07a)", () => {
  const on = "2026-12-05";

  it("reads the explicit ATLAS facultyStatusReason first", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        facultyStatusReason: "RETIRED",
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("RETIRED");
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        facultyStatusReason: "RESIGNED",
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("RESIGNED");
  });

  it("uses the combined label when no status reason is given", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        facultyStatusReason: null,
        facultyStatusLabel: "Retired / Resigned",
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("RETIRED_OR_RESIGNED");
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        facultyStatusReason: null,
        facultyStatusLabel: "Retired/Resigned",
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("RETIRED_OR_RESIGNED");
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        facultyStatusReason: null,
        facultyStatusLabel: null,
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("RETIRED_OR_RESIGNED");
  });

  it("keeps DECEASED ahead of every retired/resigned signal", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        serviceReason: "DECEASED",
        facultyStatusReason: "RETIRED",
        facultyStatusLabel: "Retired / Resigned",
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("DECEASED");
  });

  it("still reads serviceReason LEFT on the combined bucket", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "RETIRED_RESIGNED",
        serviceReason: "LEFT",
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("LEFT");
  });

  it("never invents RETIRED from an unknown facultyStatusReason", () => {
    expect(
      resolveAtlasServiceSeparation({
        serviceStatus: "SEPARATED",
        facultyStatusReason: "RETIREDISH",
        serviceEffectiveDate: on,
      })?.reason,
    ).toBe("OTHER");
  });

  it("records no departure when the effective date is missing", () => {
    const withoutDate = [
      { serviceStatus: "RETIRED_RESIGNED", facultyStatusReason: "RETIRED" },
      { serviceStatus: "RETIRED_RESIGNED", facultyStatusReason: "RESIGNED" },
      { serviceStatus: "RETIRED_RESIGNED", facultyStatusLabel: "Retired / Resigned" },
      { serviceStatus: "RETIRED_RESIGNED" },
      { serviceStatus: "RETIRED_RESIGNED", serviceReason: "DECEASED" },
      { serviceStatus: "RETIRED_RESIGNED", serviceReason: "LEFT" },
      { serviceStatus: "SEPARATED" },
      { serviceStatus: "DROPPED_FROM_ROLLS" },
    ];
    for (const faculty of withoutDate) {
      expect(resolveAtlasServiceSeparation(faculty)).toBeNull();
      expect(resolveAtlasServiceSeparation({ ...faculty, serviceEffectiveDate: "not-a-date" })).toBeNull();
    }
  });

  it("keeps the separation status set unchanged", () => {
    for (const status of ["ACTIVE", "ON_LEAVE", "TRANSFERRED", "RETIRED"]) {
      expect(
        resolveAtlasServiceSeparation({
          serviceStatus: status,
          facultyStatusReason: "RETIRED",
          serviceEffectiveDate: on,
        }),
      ).toBeNull();
    }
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
