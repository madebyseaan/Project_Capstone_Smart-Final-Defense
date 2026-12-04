import { describe, expect, it } from "vitest";
import { adviserDisplayName, resolveAdviserInheritance } from "../lib/adviserInheritance";

const NOW = new Date("2026-12-02T12:00:00.000Z");
const PREVIOUS = { employeeId: "1000010", firstName: "NATHANIEL JOSE", lastName: "DE LEON" };
const NEXT_ID = "teacher-next";

const EMPTY = {
  adviserId: null,
  adviserInheritedFromName: null,
  adviserInheritedFromEmployeeId: null,
  adviserInheritedAt: null,
};

describe("adviser inheritance provenance", () => {
  it("does nothing when the adviser did not change", () => {
    expect(
      resolveAdviserInheritance({
        previous: { ...EMPTY, adviserId: NEXT_ID },
        nextAdviserId: NEXT_ID,
        previousAdviser: PREVIOUS,
        now: NOW,
      }),
    ).toBeNull();
  });

  it("records the previous adviser when EnrollPro hands the section to a new teacher", () => {
    expect(
      resolveAdviserInheritance({
        previous: { ...EMPTY, adviserId: "teacher-old" },
        nextAdviserId: NEXT_ID,
        previousAdviser: PREVIOUS,
        now: NOW,
      }),
    ).toEqual({
      adviserInheritedFromName: "NATHANIEL JOSE DE LEON",
      adviserInheritedFromEmployeeId: "1000010",
      adviserInheritedAt: NOW,
    });
  });

  it("keeps a pending source when the departure cleared the advisory first", () => {
    expect(
      resolveAdviserInheritance({
        previous: {
          ...EMPTY,
          adviserInheritedFromName: "NATHANIEL JOSE DE LEON",
          adviserInheritedFromEmployeeId: "1000010",
        },
        nextAdviserId: NEXT_ID,
        previousAdviser: null,
        now: NOW,
      }),
    ).toEqual({
      adviserInheritedFromName: "NATHANIEL JOSE DE LEON",
      adviserInheritedFromEmployeeId: "1000010",
      adviserInheritedAt: NOW,
    });
  });

  it("stores a pending source when an adviser is cleared (no successor yet)", () => {
    expect(
      resolveAdviserInheritance({
        previous: { ...EMPTY, adviserId: "teacher-old" },
        nextAdviserId: null,
        previousAdviser: PREVIOUS,
        now: NOW,
      }),
    ).toEqual({
      adviserInheritedFromName: "NATHANIEL JOSE DE LEON",
      adviserInheritedFromEmployeeId: "1000010",
      adviserInheritedAt: null,
    });
  });

  it("does not invent an inheritance for a brand-new assignment", () => {
    expect(
      resolveAdviserInheritance({
        previous: EMPTY,
        nextAdviserId: NEXT_ID,
        previousAdviser: null,
        now: NOW,
      }),
    ).toEqual({
      adviserInheritedFromName: null,
      adviserInheritedFromEmployeeId: null,
      adviserInheritedAt: null,
    });
  });

  it("falls back to the employee id when no name is available", () => {
    expect(adviserDisplayName({ employeeId: "1000010" })).toBe("1000010");
  });
});
