/**
 * grade-completeness.test.ts — locks the "subject with zero grades" detector.
 *
 * The 2026-11-26 incident left a subject with no grade rows at all. The older
 * placement check only fires while archived rows still hold grades, so this
 * check must catch the emptied case, including after a handoff where grades are
 * split across an archived and an active assignment.
 */

import { describe, it, expect } from "vitest";
import {
  completenessAuditMessage,
  evaluateCompleteness,
  type CompletenessAssignment,
  type CompletenessGrade,
} from "../lib/gradeCompleteness";

const SECTION = {
  id: "section-1",
  name: "ROSE",
  gradeLevel: "GRADE_9",
  enrolledStudentIds: ["s1", "s2"],
};

const CHEM: CompletenessAssignment = {
  id: "ca-chem",
  isActive: true,
  sectionId: SECTION.id,
  subjectCode: "STE_APPLIED_CHEM9",
  subjectName: "Applied Chemistry 9",
};

const archivedChem: CompletenessAssignment = {
  ...CHEM,
  id: "ca-chem-old",
  isActive: false,
};

function grade(
  studentId: string,
  classAssignmentId: string,
  term: "T1" | "T2" | "T3",
): CompletenessGrade {
  return { studentId, classAssignmentId, term };
}

function report(
  grades: CompletenessGrade[],
  assignments: CompletenessAssignment[] = [CHEM],
  completedTerms: Array<"T1" | "T2" | "T3"> = ["T1"],
) {
  return evaluateCompleteness({
    schoolYear: "2026-2027",
    completedTerms,
    sections: [SECTION],
    assignments,
    grades,
  });
}

describe("evaluateCompleteness", () => {
  it("is healthy when every learner has every completed term", () => {
    const result = report([
      grade("s1", CHEM.id, "T1"),
      grade("s2", CHEM.id, "T1"),
    ]);

    expect(result.ok).toBe(true);
    expect(result.gaps).toEqual([]);
  });

  it("flags the learner whose subject has no grade at all", () => {
    const result = report([grade("s1", CHEM.id, "T1")]);

    expect(result.ok).toBe(false);
    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0]).toMatchObject({
      code: "ENROLLED_SUBJECT_WITHOUT_GRADES",
      severity: "CRITICAL",
      sectionName: "ROSE",
      subjectName: "Applied Chemistry 9",
      term: "T1",
      missingStudents: 1,
      enrolledStudents: 2,
    });
  });

  it("counts grades across an archived and an active record after a handoff", () => {
    const result = report(
      [
        grade("s1", archivedChem.id, "T1"),
        grade("s2", archivedChem.id, "T1"),
        grade("s1", CHEM.id, "T2"),
        grade("s2", CHEM.id, "T2"),
      ],
      [archivedChem, CHEM],
      ["T1", "T2"],
    );

    expect(result.ok).toBe(true);
    expect(result.gaps).toEqual([]);
  });

  it("flags an archived-only subject that stopped receiving grades", () => {
    const result = report(
      [grade("s1", archivedChem.id, "T1"), grade("s2", archivedChem.id, "T1")],
      [archivedChem],
      ["T1", "T2"],
    );

    expect(result.gaps).toHaveLength(1);
    expect(result.gaps[0].term).toBe("T2");
  });

  it("reports duplicate active assignments for one subject", () => {
    const duplicate: CompletenessAssignment = { ...CHEM, id: "ca-chem-new" };
    const result = report(
      [
        grade("s1", CHEM.id, "T1"),
        grade("s2", CHEM.id, "T1"),
        grade("s1", duplicate.id, "T1"),
        grade("s2", duplicate.id, "T1"),
      ],
      [CHEM, duplicate],
    );

    expect(result.gaps.some((gap) => gap.code === "DUPLICATE_ACTIVE_ASSIGNMENT")).toBe(true);
  });

  it("does not invent gaps before any term is completed", () => {
    const result = report([], [CHEM], []);

    expect(result.ok).toBe(true);
    expect(result.gaps).toEqual([]);
    expect(result.completedTerms).toEqual([]);
  });

  it("ignores archived subjects that never held a grade", () => {
    const retired: CompletenessAssignment = {
      ...archivedChem,
      id: "ca-retired",
      subjectCode: "TLE_OLD",
      subjectName: "TLE Exploratory",
    };

    const result = report([], [retired]);

    expect(result.ok).toBe(true);
    expect(result.gaps).toEqual([]);
  });
});

describe("completenessAuditMessage", () => {
  it("summarizes gaps, sections, and missing records", () => {
    const result = report([grade("s1", CHEM.id, "T1")]);
    const message = completenessAuditMessage(result);

    expect(message).toContain("1 grade gap(s)");
    expect(message).toContain("1 section(s)");
    expect(message).toContain("1 missing learner-term record(s)");
    expect(message).toContain("2026-2027");
  });

  it("reports duplicate active assignments separately", () => {
    const duplicate: CompletenessAssignment = { ...CHEM, id: "ca-chem-new" };
    const result = report(
      [
        grade("s1", CHEM.id, "T1"),
        grade("s2", CHEM.id, "T1"),
        grade("s1", duplicate.id, "T1"),
        grade("s2", duplicate.id, "T1"),
      ],
      [CHEM, duplicate],
    );

    expect(completenessAuditMessage(result)).toContain("1 duplicate active assignment(s)");
  });
});
