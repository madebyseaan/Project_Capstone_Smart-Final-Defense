/**
 * atlas-adviser-match.test.ts — adviser matching is id-first.
 * `advisedSectionId` is the EnrollPro section id; the name is only a fallback.
 */

import { describe, it, expect } from "vitest";
import { resolveAdviserSection } from "../lib/atlasSync";

const byId = new Map<number, { id: string }>([[40, { id: "by-id" }]]);
const byName = new Map<string, { id: string }>([["AGUINALDO", { id: "by-name" }]]);

describe("ATLAS adviser section matching", () => {
  it("prefers the stable EnrollPro section id", () => {
    expect(
      resolveAdviserSection({
        advisedSectionId: 40,
        advisedSectionName: "AGUINALDO",
        byEnrollproId: byId,
        byName,
      }),
    ).toEqual({ section: { id: "by-id" }, match: "id" });
  });

  it("falls back to the name when the id is missing or unknown", () => {
    expect(
      resolveAdviserSection({
        advisedSectionId: null,
        advisedSectionName: "AGUINALDO",
        byEnrollproId: byId,
        byName,
      }),
    ).toEqual({ section: { id: "by-name" }, match: "name" });

    expect(
      resolveAdviserSection({
        advisedSectionId: 999,
        advisedSectionName: "AGUINALDO",
        byEnrollproId: byId,
        byName,
      }),
    ).toEqual({ section: { id: "by-name" }, match: "name" });
  });

  it("returns none when neither id nor name resolves", () => {
    expect(
      resolveAdviserSection({
        advisedSectionId: 999,
        advisedSectionName: "UNKNOWN",
        byEnrollproId: byId,
        byName,
      }),
    ).toEqual({ section: undefined, match: "none" });
  });
});
