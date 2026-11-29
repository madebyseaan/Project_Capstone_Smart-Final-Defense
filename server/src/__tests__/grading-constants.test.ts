/**
 * grading-constants.test.ts — H8.
 * The policy values stay fixed and the former copies point at one source.
 */

import { describe, it, expect } from "vitest";
import { FLOOR_GRADE, PASSING_GRADE } from "../lib/gradingConstants";
import { PASSING_GRADE as PROMOTION_PASSING_GRADE } from "../lib/promotion";
import { REMEDIAL_PASSING_GRADE } from "../lib/remedial";
import { PRIOR_PASSING_GRADE } from "../lib/externalRecordValidation";

describe("grading policy constants", () => {
  it("keeps the fixed DepEd values", () => {
    expect(PASSING_GRADE).toBe(75);
    expect(FLOOR_GRADE).toBe(60);
  });

  it("has no drifting copies", () => {
    expect(PROMOTION_PASSING_GRADE).toBe(PASSING_GRADE);
    expect(REMEDIAL_PASSING_GRADE).toBe(PASSING_GRADE);
    expect(PRIOR_PASSING_GRADE).toBe(PASSING_GRADE);
  });
});
