/**
 * enrollpro-publish-precedence.test.ts — the EnrollPro `sync-grades` contract
 * must never depend on database read order.
 *
 * Regression locked here (2026-11-26 drill): an archived assignment and its
 * successor both exist for one subject. The publisher must emit ONE row, with
 * the active teacher, active grades winning, and archived grades only filling
 * gaps.
 */

import { describe, it, expect } from "vitest";
import {
  buildStudentSubjectRows,
  findDuplicateActiveAssignments,
  type PublishAssignment,
  type PublishGrade,
} from "../lib/enrollproPublish";
import { finalizeSubjectRows } from "../lib/promotion";

const STUDENT = "student-1";
const SUBJECT = {
  code: "STE_APPLIED_CHEM9",
  name: "Applied Chemistry 9",
  isNonPromotional: false,
  rotationTermGroupId: null,
  rotationTermRank: null,
  rotationOutputLabel: null,
};

function assignment(overrides: Partial<PublishAssignment>): PublishAssignment {
  return {
    id: "ca-1",
    isActive: true,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    teacherName: "New Teacher",
    subject: SUBJECT,
    ...overrides,
  };
}

function grade(overrides: Partial<PublishGrade>): PublishGrade {
  return {
    id: "g-1",
    studentId: STUDENT,
    classAssignmentId: "ca-1",
    term: "T1",
    quarterlyGrade: 85,
    finalizedAt: new Date("2026-09-01T00:00:00Z"),
    createdAt: new Date("2026-08-15T00:00:00Z"),
    ...overrides,
  };
}

const archived = assignment({
  id: "ca-old",
  isActive: false,
  createdAt: new Date("2026-06-01T00:00:00Z"),
  teacherName: "Roberto Alcantara",
});

const active = assignment({
  id: "ca-new",
  isActive: true,
  createdAt: new Date("2026-07-15T00:00:00Z"),
  teacherName: "New Teacher",
});

describe("buildStudentSubjectRows", () => {
  it("emits one row: active teacher, active terms, archived fills the gap", () => {
    const rows = buildStudentSubjectRows({
      assignments: [archived, active],
      grades: [
        grade({ id: "old-t1", classAssignmentId: "ca-old", term: "T1", quarterlyGrade: 84 }),
        grade({ id: "new-t2", classAssignmentId: "ca-new", term: "T2", quarterlyGrade: 88 }),
        grade({ id: "new-t3", classAssignmentId: "ca-new", term: "T3", quarterlyGrade: 90 }),
      ],
      studentId: STUDENT,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      subjectCode: "STE_APPLIED_CHEM9",
      teacher: "New Teacher",
      T1: 84,
      T2: 88,
      T3: 90,
    });

    const finalized = finalizeSubjectRows(rows);
    expect(finalized[0]).toMatchObject({ status: "GRADED", finalRating: 87 });
  });

  it("is independent of input order", () => {
    const assignments = [archived, active];
    const grades = [
      grade({ id: "old-t1", classAssignmentId: "ca-old", term: "T1", quarterlyGrade: 84 }),
      grade({ id: "new-t2", classAssignmentId: "ca-new", term: "T2", quarterlyGrade: 88 }),
      grade({ id: "new-t3", classAssignmentId: "ca-new", term: "T3", quarterlyGrade: 90 }),
    ];

    const forward = buildStudentSubjectRows({ assignments, grades, studentId: STUDENT });
    const reversed = buildStudentSubjectRows({
      assignments: [...assignments].reverse(),
      grades: [...grades].reverse(),
      studentId: STUDENT,
    });

    expect(reversed).toEqual(forward);
  });

  it("active grade wins over an archived grade for the same term", () => {
    const rows = buildStudentSubjectRows({
      assignments: [archived, active],
      grades: [
        grade({ id: "old-t1", classAssignmentId: "ca-old", term: "T1", quarterlyGrade: 70 }),
        grade({ id: "new-t1", classAssignmentId: "ca-new", term: "T1", quarterlyGrade: 91 }),
      ],
      studentId: STUDENT,
    });

    expect(rows[0].T1).toBe(91);
  });

  it("falls back to the archived value when the active row is null", () => {
    const rows = buildStudentSubjectRows({
      assignments: [archived, active],
      grades: [
        grade({ id: "old-t1", classAssignmentId: "ca-old", term: "T1", quarterlyGrade: 84 }),
        grade({ id: "new-t1", classAssignmentId: "ca-new", term: "T1", quarterlyGrade: null }),
      ],
      studentId: STUDENT,
    });

    expect(rows[0].T1).toBe(84);
  });

  it("uses the archived teacher when no active assignment exists", () => {
    const rows = buildStudentSubjectRows({
      assignments: [archived],
      grades: [
        grade({ id: "old-t1", classAssignmentId: "ca-old", term: "T1", quarterlyGrade: 84 }),
      ],
      studentId: STUDENT,
    });

    expect(rows[0].teacher).toBe("Roberto Alcantara");
    expect(rows[0].T1).toBe(84);
  });

  it("picks the newest active assignment deterministically when two exist", () => {
    const olderActive = assignment({
      id: "ca-active-old",
      isActive: true,
      createdAt: new Date("2026-07-01T00:00:00Z"),
      teacherName: "Older Active",
    });
    const newerActive = assignment({
      id: "ca-active-new",
      isActive: true,
      createdAt: new Date("2026-08-01T00:00:00Z"),
      teacherName: "Newer Active",
    });

    const forward = buildStudentSubjectRows({
      assignments: [olderActive, newerActive],
      grades: [
        grade({ id: "g-older", classAssignmentId: "ca-active-old", term: "T1", quarterlyGrade: 70 }),
        grade({ id: "g-newer", classAssignmentId: "ca-active-new", term: "T1", quarterlyGrade: 95 }),
      ],
      studentId: STUDENT,
    });
    const reversed = buildStudentSubjectRows({
      assignments: [newerActive, olderActive],
      grades: [
        grade({ id: "g-newer", classAssignmentId: "ca-active-new", term: "T1", quarterlyGrade: 95 }),
        grade({ id: "g-older", classAssignmentId: "ca-active-old", term: "T1", quarterlyGrade: 70 }),
      ],
      studentId: STUDENT,
    });

    expect(forward).toEqual(reversed);
    expect(forward[0].teacher).toBe("Newer Active");
    expect(forward[0].T1).toBe(95);
  });

  it("keeps a genuinely empty subject at NG", () => {
    const rows = buildStudentSubjectRows({
      assignments: [active],
      grades: [],
      studentId: STUDENT,
    });

    expect(finalizeSubjectRows(rows)[0]).toMatchObject({
      status: "NG",
      finalRating: null,
    });
  });

  it("omits an archived subject that never had a grade row for the learner", () => {
    const rows = buildStudentSubjectRows({
      assignments: [archived],
      grades: [],
      studentId: STUDENT,
    });

    expect(rows).toHaveLength(0);
  });

  it("keeps an archived subject that has grade rows, even before finalization", () => {
    // Presence is status-agnostic: a real subject awaiting finalization must
    // still publish as NG so EnrollPro can gate EOSY on it.
    const rows = buildStudentSubjectRows({
      assignments: [archived],
      grades: [],
      studentId: STUDENT,
      gradedAssignmentIds: new Set(["ca-old"]),
    });

    expect(finalizeSubjectRows(rows)).toHaveLength(1);
    expect(finalizeSubjectRows(rows)[0]).toMatchObject({
      status: "NG",
      finalRating: null,
    });
  });

  it("does not keep an archived subject on another learner's grades", () => {
    const rows = buildStudentSubjectRows({
      assignments: [archived],
      grades: [
        grade({ id: "other-t1", studentId: "student-2", classAssignmentId: "ca-old" }),
      ],
      studentId: STUDENT,
    });

    expect(rows).toHaveLength(0);
  });

  it("keeps an archived subject when an active successor exists", () => {
    const rows = buildStudentSubjectRows({
      assignments: [archived, active],
      grades: [],
      studentId: STUDENT,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ teacher: "New Teacher" });
  });
});

describe("findDuplicateActiveAssignments", () => {
  it("reports two active records for one subject", () => {
    const duplicates = findDuplicateActiveAssignments([
      assignment({ id: "ca-a", isActive: true }),
      assignment({ id: "ca-b", isActive: true }),
      archived,
    ]);

    expect(duplicates).toHaveLength(1);
    expect(duplicates[0].ids).toEqual(["ca-a", "ca-b"]);
  });

  it("ignores archived records", () => {
    expect(
      findDuplicateActiveAssignments([active, archived]),
    ).toHaveLength(0);
  });
});
