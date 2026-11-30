/**
 * departure-term.test.ts — term derivation for a teacher departure.
 * The term is derived from the effective date; it is never inferred from "today".
 */

import { describe, it, expect } from "vitest";
import { deriveDepartureTerm } from "../lib/departure";

const DATES = {
  t1StartDate: new Date("2023-06-01T00:00:00.000Z"),
  t1EndDate: new Date("2023-09-15T00:00:00.000Z"),
  t2StartDate: new Date("2023-09-16T00:00:00.000Z"),
  t2EndDate: new Date("2023-12-18T00:00:00.000Z"),
  t3StartDate: new Date("2024-01-04T00:00:00.000Z"),
  t3EndDate: new Date("2024-04-08T00:00:00.000Z"),
};

describe("deriveDepartureTerm", () => {
  it("returns the term whose range contains the date", () => {
    expect(deriveDepartureTerm(new Date("2023-07-10T00:00:00.000Z"), DATES)).toBe("T1");
    expect(deriveDepartureTerm(new Date("2023-10-20T00:00:00.000Z"), DATES)).toBe("T2");
    expect(deriveDepartureTerm(new Date("2024-02-14T00:00:00.000Z"), DATES)).toBe("T3");
  });

  it("treats range boundaries as inclusive", () => {
    expect(deriveDepartureTerm(new Date("2023-06-01T00:00:00.000Z"), DATES)).toBe("T1");
    expect(deriveDepartureTerm(new Date("2023-09-15T00:00:00.000Z"), DATES)).toBe("T1");
    expect(deriveDepartureTerm(new Date("2023-09-16T00:00:00.000Z"), DATES)).toBe("T2");
    expect(deriveDepartureTerm(new Date("2024-04-08T00:00:00.000Z"), DATES)).toBe("T3");
  });

  it("returns BETWEEN_TERMS for a date outside every range", () => {
    expect(deriveDepartureTerm(new Date("2023-09-20T00:00:00.000Z"), DATES)).toBe("T2");
    expect(deriveDepartureTerm(new Date("2024-05-30T00:00:00.000Z"), DATES)).toBe("BETWEEN_TERMS");
    expect(deriveDepartureTerm(new Date("2023-05-01T00:00:00.000Z"), DATES)).toBe("BETWEEN_TERMS");
  });

  it("returns UNKNOWN when no term dates are configured", () => {
    expect(deriveDepartureTerm(new Date("2023-07-10T00:00:00.000Z"), {})).toBe("UNKNOWN");
  });

  it("ignores a partial range (missing end date)", () => {
    expect(
      deriveDepartureTerm(new Date("2023-07-10T00:00:00.000Z"), { t1StartDate: new Date("2023-06-01") }),
    ).toBe("UNKNOWN");
  });
});
