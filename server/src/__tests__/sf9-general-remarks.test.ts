/**
 * sf9-general-remarks.test.ts — General Average remark on the SF9.
 *
 * Regression: a learner with 4 failing learning areas (70, 70, 70, 70) and a
 * 77 general average printed "Passed". A passing average must never mark the
 * general row Passed while an area failed.
 */
import { describe, it, expect } from "vitest";
import { deriveGeneralRemarks } from "../lib/sf9Composer";

describe("deriveGeneralRemarks", () => {
  it("returns Failed when any learning area is below 75, even with a passing average", () => {
    expect(
      deriveGeneralRemarks({
        generalAverage: 77,
        subjectFinals: [83, 83, 84, 70, 70, 84, 70, 70],
      }),
    ).toBe("Failed");
  });

  it("returns Failed with a single failing area", () => {
    expect(
      deriveGeneralRemarks({ generalAverage: 82, subjectFinals: [85, 84, 82, 74] }),
    ).toBe("Failed");
  });

  it("returns Passed when every area passes", () => {
    expect(
      deriveGeneralRemarks({ generalAverage: 85, subjectFinals: [85, 80, 90, 84] }),
    ).toBe("Passed");
  });

  it("returns Passed at the boundary (75)", () => {
    expect(
      deriveGeneralRemarks({ generalAverage: 75, subjectFinals: [75, 75, 75] }),
    ).toBe("Passed");
  });

  it("ignores ungraded (null) areas when deciding", () => {
    expect(
      deriveGeneralRemarks({ generalAverage: 84, subjectFinals: [84, null, 85] }),
    ).toBe("Passed");
  });

  it("returns null when there are no final ratings", () => {
    expect(
      deriveGeneralRemarks({ generalAverage: null, subjectFinals: [null, null] }),
    ).toBeNull();
  });

  it("returns Failed when the average itself is below 75", () => {
    expect(
      deriveGeneralRemarks({ generalAverage: 74, subjectFinals: [74, 74] }),
    ).toBe("Failed");
  });
});
