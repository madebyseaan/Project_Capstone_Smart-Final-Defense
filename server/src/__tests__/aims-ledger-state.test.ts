/**
 * aims-ledger-state.test.ts — pure tests for the ledger-derived AIMS import state.
 *
 * No DB: these encode the invariant that the class-record ledger (not
 * `AimsScore.importedAt`) decides whether an AIMS assessment is imported.
 */
import { describe, it, expect } from "vitest";
import {
  computePendingAssessments,
  isAssessmentInLedger,
  ledgerAimsAssessmentIds,
  overCapacityAssessments,
} from "../lib/aimsLedgerState";

const item = (assessmentId: string, score: number, extra: Record<string, unknown> = {}) => ({
  name: assessmentId,
  score,
  maxScore: 100,
  isAims: true,
  assessmentId,
  ...extra,
});

describe("ledgerAimsAssessmentIds", () => {
  it("returns nothing for a missing grade", () => {
    expect(ledgerAimsAssessmentIds(null).size).toBe(0);
    expect(ledgerAimsAssessmentIds(undefined).size).toBe(0);
  });

  it("counts AIMS items that still carry a score", () => {
    const ids = ledgerAimsAssessmentIds({
      writtenWorkScores: [item("A", 80), item("B", 0)],
      perfTaskScores: [item("C", 55)],
    });
    expect(ids.has("A")).toBe(true);
    expect(ids.has("B")).toBe(false);
    expect(ids.has("C")).toBe(true);
  });

  it("ignores non-AIMS items and A/E marks", () => {
    const ids = ledgerAimsAssessmentIds({
      writtenWorkScores: [
        { name: "manual", score: 90, maxScore: 100 },
        item("A", 80, { score: 0, status: "A" }),
        item("B", 80, { status: "E" }),
      ],
    });
    expect(ids.size).toBe(0);
  });

  it("counts QA only when it is AIMS-owned and scored", () => {
    expect(
      ledgerAimsAssessmentIds({ qaSource: "AIMS", qaAssessmentId: "QA1", quarterlyAssessScore: 88 }).has("QA1"),
    ).toBe(true);
    expect(
      ledgerAimsAssessmentIds({ qaSource: "AIMS", qaAssessmentId: "QA1", quarterlyAssessScore: 0 }).has("QA1"),
    ).toBe(false);
    expect(
      ledgerAimsAssessmentIds({ qaSource: null, qaAssessmentId: "QA1", quarterlyAssessScore: 88 }).has("QA1"),
    ).toBe(false);
  });

  it("treats a cleared cell as not imported (re-importable)", () => {
    const grade = { writtenWorkScores: [item("A", 80)] };
    expect(isAssessmentInLedger(grade, "A")).toBe(true);
    const cleared = { writtenWorkScores: [item("A", 0)] };
    expect(isAssessmentInLedger(cleared, "A")).toBe(false);
  });

  it("keeps a genuine AIMS zero when the last import also recorded zero", () => {
    const cleared = { writtenWorkScores: [item("A", 0)] };
    expect(ledgerAimsAssessmentIds(cleared, new Map([["A", 0]])).has("A")).toBe(true);
    // Cleared after a 65-point import — still re-importable.
    expect(ledgerAimsAssessmentIds(cleared, new Map([["A", 65]])).has("A")).toBe(false);
  });
});

describe("computePendingAssessments", () => {
  const rows = [
    { studentId: "s1", assessmentId: "A", category: "WW", assessmentTitle: "Quiz A", gradedAt: new Date("2026-09-01") },
    { studentId: "s2", assessmentId: "A", category: "WW", assessmentTitle: "Quiz A", gradedAt: new Date("2026-09-01") },
    { studentId: "s1", assessmentId: "QA1", category: "QA", assessmentTitle: "Exam", gradedAt: new Date("2026-09-05") },
  ];

  it("counts learners still missing each assessment", () => {
    const grades = new Map([
      ["s1", { writtenWorkScores: [item("A", 80)] }],
      ["s2", { writtenWorkScores: [] }],
    ]);
    const pending = computePendingAssessments(rows, grades);
    const a = pending.find((p) => p.assessmentId === "A");
    expect(a?.studentsMissing).toBe(1);
    expect(pending.find((p) => p.assessmentId === "QA1")?.studentsMissing).toBe(1);
    expect(pending).toHaveLength(2);
  });

  it("drops assessments that every learner already holds", () => {
    const grades = new Map([
      ["s1", { writtenWorkScores: [item("A", 80)] }],
      ["s2", { writtenWorkScores: [item("A", 70)] }],
    ]);
    const pending = computePendingAssessments(rows.filter((r) => r.assessmentId === "A"), grades);
    expect(pending).toHaveLength(0);
  });

  it("does not report a QA the teacher already owns", () => {
    const grades = new Map([
      ["s1", { quarterlyAssessScore: 90, qaSource: null, qaAssessmentId: null }],
    ]);
    const pending = computePendingAssessments(rows.filter((r) => r.category === "QA"), grades);
    expect(pending).toHaveLength(0);
  });

  it("reports a QA again once the teacher clears it", () => {
    const grades = new Map([["s1", { quarterlyAssessScore: 0, qaSource: null }]]);
    const pending = computePendingAssessments(rows.filter((r) => r.category === "QA"), grades);
    expect(pending).toHaveLength(1);
  });
});

describe("overCapacityAssessments", () => {
  const capacity = { ww: 5, pt: 3 };

  it("marks the assessments past the category cap, earliest first", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      studentId: "s1",
      assessmentId: `WW${i + 1}`,
      category: "WW",
      assessmentTitle: `WW ${i + 1}`,
      gradedAt: new Date(2026, 8, i + 1),
    }));
    const over = overCapacityAssessments(rows, capacity);
    expect(over).toEqual(["WW6", "WW7"]);
  });

  it("respects the PT cap independently", () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      studentId: "s1",
      assessmentId: `PT${i + 1}`,
      category: "PT",
      assessmentTitle: `PT ${i + 1}`,
      gradedAt: new Date(2026, 8, i + 1),
    }));
    expect(overCapacityAssessments(rows, capacity)).toEqual(["PT4", "PT5"]);
  });

  it("is empty when everything fits", () => {
    const rows = [
      { studentId: "s1", assessmentId: "A", category: "WW", assessmentTitle: "A", gradedAt: null },
      { studentId: "s1", assessmentId: "B", category: "PT", assessmentTitle: "B", gradedAt: null },
    ];
    expect(overCapacityAssessments(rows, capacity)).toEqual([]);
  });
});
