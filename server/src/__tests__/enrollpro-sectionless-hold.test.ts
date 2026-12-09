import { describe, expect, it } from "vitest";
import { resolveSectionlessLearnerAction } from "../lib/enrollproSync";

// EnrollPro 2026-12-08 Not-Returning contract: terminal learners may have
// section = null. SMART must not invent a Section named "" for them.
describe("sectionless learner rows", () => {
  it("keeps a sectioned row on the normal path", () => {
    expect(resolveSectionlessLearnerAction("MABINI")).toBe("section");
    expect(resolveSectionlessLearnerAction("  AGUINALDO  ")).toBe("section");
  });

  it("holds a row with no section instead of creating a blank section", () => {
    expect(resolveSectionlessLearnerAction("")).toBe("hold");
    expect(resolveSectionlessLearnerAction("   ")).toBe("hold");
  });
});
