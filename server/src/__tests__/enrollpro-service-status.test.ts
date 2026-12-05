/**
 * enrollpro-service-status.test.ts — EnrollPro 2026-12-05 personnel contract.
 *
 * Pure mapping checks: death is a reason, never a status. `SEPARATED` is the
 * permanent-separation bucket; `DECEASED` wins over any generic reason.
 */

import { describe, it, expect } from "vitest";
import {
  isPermanentSeparationStatus,
  mapEpServiceReason,
  parseServiceEffectiveDate,
} from "../lib/enrollproSync";

describe("EnrollPro personnel service status", () => {
  it("treats SEPARATED as a permanent separation, not ON_LEAVE", () => {
    expect(isPermanentSeparationStatus("SEPARATED")).toBe(true);
    expect(isPermanentSeparationStatus("separated")).toBe(true);
    expect(isPermanentSeparationStatus("RETIRED_RESIGNED")).toBe(true);
    expect(isPermanentSeparationStatus("DROPPED_FROM_ROLLS")).toBe(true);
    expect(isPermanentSeparationStatus("TRANSFERRED")).toBe(true);
    expect(isPermanentSeparationStatus("ON_LEAVE")).toBe(false);
    expect(isPermanentSeparationStatus("ACTIVE")).toBe(false);
    expect(isPermanentSeparationStatus(null)).toBe(false);
  });

  it("lets DECEASED win over the status bucket", () => {
    expect(mapEpServiceReason("SEPARATED", "DECEASED")).toBe("DECEASED");
    expect(mapEpServiceReason("RETIRED_RESIGNED", "DECEASED")).toBe("DECEASED");
    expect(mapEpServiceReason("DROPPED_FROM_ROLLS", "deceased")).toBe("DECEASED");
  });

  it("maps the remaining service buckets", () => {
    expect(mapEpServiceReason("SEPARATED", "LEFT")).toBe("LEFT");
    expect(mapEpServiceReason("RETIRED_RESIGNED", null)).toBe("RESIGNED");
    expect(mapEpServiceReason("DROPPED_FROM_ROLLS", null)).toBe("LEFT");
    expect(mapEpServiceReason("TRANSFERRED", null)).toBe("TRANSFERRED");
    expect(mapEpServiceReason("SEPARATED", null)).toBe("OTHER");
  });

  it("parses service effective dates and rejects garbage", () => {
    expect(parseServiceEffectiveDate("2026-12-05")?.toISOString().slice(0, 10)).toBe("2026-12-05");
    expect(parseServiceEffectiveDate("not-a-date")).toBeNull();
    expect(parseServiceEffectiveDate(null)).toBeNull();
  });
});
