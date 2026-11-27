/**
 * grade-safety.test.ts — locks the Clear Grades preflight.
 *
 * Clear Grades must never silently erase grades from an archived assignment
 * that still holds them (2026-11-26 incident). The route refuses with 409 and
 * names every class; this test pins the filter and the message.
 */

import { describe, it, expect } from "vitest";
import {
  archivedGradeRiskWhere,
  clearGradesWhere,
  summarizeArchivedGradesAtRisk,
  archivedGradeRiskMessage,
  type ArchivedGradeRiskRow,
} from "../lib/gradeSafety";

function row(overrides: Partial<ArchivedGradeRiskRow> = {}): ArchivedGradeRiskRow {
  return {
    id: "ca-1",
    archivedReason: "ATLAS_STALE_WITH_GRADES",
    section: { id: "sec-1", name: "ROSE", gradeLevel: "GRADE_9" },
    subject: { code: "STE_APPLIED_CHEM9", name: "Applied Chemistry 9" },
    teacher: { user: { firstName: "Roberto", lastName: "Alcantara" } },
    _count: { grades: 30 },
    ...overrides,
  };
}

describe("archivedGradeRiskWhere", () => {
  it("selects archived assignments that still hold grades", () => {
    expect(archivedGradeRiskWhere("2026-2027")).toEqual({
      schoolYear: "2026-2027",
      isActive: false,
      grades: { some: {} },
    });
  });
});

describe("clearGradesWhere", () => {
  it("preserves archived grades by default", () => {
    expect(clearGradesWhere("2026-2027", false)).toEqual({
      classAssignment: { schoolYear: "2026-2027", isActive: true },
    });
  });

  it("erases every grade only on explicit opt-in", () => {
    expect(clearGradesWhere("2026-2027", true)).toEqual({
      classAssignment: { schoolYear: "2026-2027" },
    });
  });
});

describe("summarizeArchivedGradesAtRisk", () => {
  it("flattens names and sorts deterministically", () => {
    const items = summarizeArchivedGradesAtRisk([
      row({
        id: "ca-2",
        section: { id: "sec-2", name: "ORCHID", gradeLevel: "GRADE_9" },
        subject: { code: "SCI9", name: "Science" },
        teacher: { user: { firstName: "Maria", lastName: "Santos" } },
        _count: { grades: 10 },
      }),
      row(),
    ]);

    expect(items.map((item) => item.sectionName)).toEqual(["ORCHID", "ROSE"]);
    expect(items[1]).toMatchObject({
      assignmentId: "ca-1",
      subjectCode: "STE_APPLIED_CHEM9",
      teacherName: "Roberto Alcantara",
      gradeCount: 30,
      archivedReason: "ATLAS_STALE_WITH_GRADES",
    });
  });

  it("handles a missing teacher profile", () => {
    const [item] = summarizeArchivedGradesAtRisk([row({ teacher: null })]);
    expect(item.teacherName).toBe("");
  });
});

describe("archivedGradeRiskMessage", () => {
  it("names the classes and the total grade count", () => {
    const message = archivedGradeRiskMessage(summarizeArchivedGradesAtRisk([row()]));

    expect(message).toContain("30 grade(s)");
    expect(message).toContain("1 archived class(es)");
    expect(message).toContain("Applied Chemistry 9 (ROSE)");
    expect(message).toContain("confirm to erase anyway");
  });

  it("caps the named list at five and reports the remainder", () => {
    const rows = Array.from({ length: 8 }, (_, index) =>
      row({
        id: `ca-${index}`,
        subject: { code: `SUBJ${index}`, name: `Subject ${index}` },
        section: { id: `sec-${index}`, name: `Section ${index}`, gradeLevel: "GRADE_9" },
        _count: { grades: 1 },
      }),
    );

    const message = archivedGradeRiskMessage(summarizeArchivedGradesAtRisk(rows));
    expect(message).toContain("and 3 more");
  });

  it("returns an empty string when nothing is at risk", () => {
    expect(archivedGradeRiskMessage([])).toBe("");
  });
});
