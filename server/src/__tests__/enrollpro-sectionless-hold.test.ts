import { describe, expect, it } from "vitest";
import { resolveSectionlessLearnerAction } from "../lib/enrollproSync";

// EnrollPro 2026-12-08 Not-Returning contract: terminal learners may have
// section = null. SMART must not invent a Section named "" for them; terminal
// rows go to the hidden placeholder section (FIX-02), non-terminal rows are held.
describe("sectionless learner rows", () => {
  it("keeps a sectioned row on the normal path", () => {
    expect(resolveSectionlessLearnerAction("ENROLLED", "MABINI")).toBe("section");
    expect(resolveSectionlessLearnerAction("ENROLLED", "  AGUINALDO  ")).toBe("section");
  });

  it("holds a non-terminal row with no section instead of creating a blank section", () => {
    expect(resolveSectionlessLearnerAction("ENROLLED", "")).toBe("hold");
    expect(resolveSectionlessLearnerAction("ENROLLED", "   ")).toBe("hold");
  });

  it("routes a terminal row with no section to the placeholder", () => {
    expect(resolveSectionlessLearnerAction("TRANSFERRED", "")).toBe("placeholder");
    expect(resolveSectionlessLearnerAction("DROPPED", "   ")).toBe("placeholder");
  });
});
