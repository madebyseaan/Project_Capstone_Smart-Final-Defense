/**
 * retired-reason.test.ts — FIX-07a retirement vs resignation fidelity.
 *
 * ATLAS distinguishes RETIRED from RESIGNED. SMART records both and labels
 * them; an unknown value is still OTHER, never RETIRED and never LEFT.
 */

import { describe, it, expect } from "vitest";
import { normalizeDepartureReason } from "../lib/atlasDepartures";
import { reasonLabel } from "../lib/departure";

describe("normalizeDepartureReason", () => {
  it("accepts the retirement reasons", () => {
    expect(normalizeDepartureReason("RETIRED")).toBe("RETIRED");
    expect(normalizeDepartureReason("retired")).toBe("RETIRED");
    expect(normalizeDepartureReason("  RETIRED_OR_RESIGNED ")).toBe("RETIRED_OR_RESIGNED");
  });

  it("keeps the existing reasons", () => {
    expect(normalizeDepartureReason("RESIGNED")).toBe("RESIGNED");
    expect(normalizeDepartureReason("LEFT")).toBe("LEFT");
  });

  it("maps every unknown value to OTHER", () => {
    for (const raw of [null, undefined, "", "DROPPED_FROM_ROLLS", "RETIREDISH", "SEPARATED"]) {
      expect(normalizeDepartureReason(raw)).toBe("OTHER");
    }
  });
});

describe("reasonLabel", () => {
  it("labels the retirement reasons", () => {
    expect(reasonLabel("RETIRED")).toBe("Retired");
    expect(reasonLabel("RETIRED_OR_RESIGNED")).toBe("Retired / Resigned");
  });

  it("keeps the existing labels", () => {
    expect(reasonLabel("RESIGNED")).toBe("Resigned");
    expect(reasonLabel("LEFT")).toBe("Left");
    expect(reasonLabel("DECEASED")).toBe("Deceased");
    expect(reasonLabel("TRANSFERRED")).toBe("Transferred");
    expect(reasonLabel("OTHER")).toBe("Other");
  });

  it("falls back for a missing or unknown stored value", () => {
    expect(reasonLabel(null)).toBe("Departed");
    expect(reasonLabel(undefined)).toBe("Departed");
    expect(reasonLabel("SOMETHING_ELSE")).toBe("Departed");
  });
});
