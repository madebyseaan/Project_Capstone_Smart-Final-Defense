/**
 * enrollpro-lrn-identity.test.ts — the numeric EnrollPro id is the identity;
 * an LRN is a mutable attribute. A conflicting LRN is a review item, never a
 * silent merge.
 */

import { describe, it, expect } from "vitest";
import { resolveLrnChange } from "../lib/enrollproSync";

describe("EnrollPro LRN identity", () => {
  it("keeps the LRN when unchanged", () => {
    expect(
      resolveLrnChange({
        existingId: "s1",
        existingLrn: "LRN-OLD",
        incomingLrn: "LRN-OLD",
        lrnOwnerId: "s1",
      }),
    ).toEqual({ lrnChanged: false, lrnConflict: false, nextLrn: "LRN-OLD" });
  });

  it("applies a corrected LRN when no other student owns it", () => {
    expect(
      resolveLrnChange({
        existingId: "s1",
        existingLrn: "LRN-OLD",
        incomingLrn: "LRN-NEW",
        lrnOwnerId: null,
      }),
    ).toEqual({ lrnChanged: true, lrnConflict: false, nextLrn: "LRN-NEW" });
  });

  it("keeps the old LRN when the new one belongs to another student", () => {
    expect(
      resolveLrnChange({
        existingId: "s1",
        existingLrn: "LRN-OLD",
        incomingLrn: "LRN-NEW",
        lrnOwnerId: "s2",
      }),
    ).toEqual({ lrnChanged: true, lrnConflict: true, nextLrn: "LRN-OLD" });
  });

  it("does not treat the same student as a conflict", () => {
    expect(
      resolveLrnChange({
        existingId: "s1",
        existingLrn: "LRN-OLD",
        incomingLrn: "LRN-NEW",
        lrnOwnerId: "s1",
      }),
    ).toEqual({ lrnChanged: true, lrnConflict: false, nextLrn: "LRN-NEW" });
  });
});
