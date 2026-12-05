/**
 * enrollpro-section-identity.test.ts — a rename is not an orphan.
 *
 * EnrollPro owns the stable section id; the name is mutable. The orphan
 * cleanup must use the id first and only fall back to the name for legacy
 * rows that have no id.
 */

import { describe, it, expect } from "vitest";
import { isOrphanedSection } from "../lib/enrollproSync";

describe("EnrollPro section identity", () => {
  const epSectionIds = new Set([5]);
  const epSectionNames = new Set(["Grade 7 - New"]);

  it("preserves a renamed section that still has the same EnrollPro id", () => {
    expect(
      isOrphanedSection(
        { name: "Grade 7 - Old", enrollproSectionId: 5 },
        epSectionIds,
        epSectionNames,
      ),
    ).toBe(false);
  });

  it("marks a section whose EnrollPro id disappeared as orphaned", () => {
    expect(
      isOrphanedSection(
        { name: "Grade 7 - Old", enrollproSectionId: 6 },
        epSectionIds,
        epSectionNames,
      ),
    ).toBe(true);
  });

  it("falls back to the name for legacy rows without an id", () => {
    expect(
      isOrphanedSection(
        { name: "Grade 7 - New", enrollproSectionId: null },
        epSectionIds,
        epSectionNames,
      ),
    ).toBe(false);
    expect(
      isOrphanedSection(
        { name: "Grade 7 - Missing", enrollproSectionId: null },
        epSectionIds,
        epSectionNames,
      ),
    ).toBe(true);
  });
});
