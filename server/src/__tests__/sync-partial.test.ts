/**
 * sync-partial.test.ts — Pure tests for the partial-cycle reason used by the
 * dashboards. The coordinator must keep running the healthy dependency and
 * report "partial", but this helper only classifies the dependency snapshot.
 */
import { describe, expect, it } from "vitest";
import { syncPartialReason } from "../lib/syncCoordinator";

describe("syncPartialReason", () => {
  it("is null when both dependencies are online", () => {
    expect(syncPartialReason(false, false)).toBeNull();
  });

  it("names EnrollPro when only EnrollPro is offline", () => {
    expect(syncPartialReason(true, false)).toBe("EnrollPro offline");
  });

  it("names ATLAS when only ATLAS is offline", () => {
    expect(syncPartialReason(false, true)).toBe("ATLAS offline");
  });

  it("names both when both are offline", () => {
    expect(syncPartialReason(true, true)).toBe("EnrollPro and ATLAS offline");
  });
});
