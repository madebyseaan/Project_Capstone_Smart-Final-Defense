/**
 * enrollpro-adviser-resolve.test.ts — pure tests for the adviser decision made
 * by the school-wide EnrollPro sync.
 *
 * Regression: EnrollPro naming an adviser that SMART cannot map (stale teacher
 * feed) must NOT be written as `adviserId: null`. That made the advisory flap
 * between assigned and unassigned on consecutive syncs.
 */
import { describe, it, expect } from "vitest";
import { resolveSyncedAdviserId } from "../lib/enrollproSync";

describe("resolveSyncedAdviserId", () => {
  it("assigns the mapped teacher", () => {
    expect(
      resolveSyncedAdviserId({
        epAdviserTeacherId: 12,
        adviserEmployeeId: "2000066",
        mappedTeacherId: "teacher-1",
        existingAdviserId: null,
      }),
    ).toEqual({ adviserId: "teacher-1", unmatched: false, departed: false });
  });

  it("keeps the existing adviser when EnrollPro names one SMART cannot map", () => {
    expect(
      resolveSyncedAdviserId({
        epAdviserTeacherId: 12,
        adviserEmployeeId: "2000066",
        mappedTeacherId: null,
        existingAdviserId: "teacher-1",
      }),
    ).toEqual({ adviserId: "teacher-1", unmatched: true, departed: false });
  });

  it("leaves a new section unassigned when the named adviser is unmapped", () => {
    expect(
      resolveSyncedAdviserId({
        adviserEmployeeId: "2000066",
        mappedTeacherId: null,
        existingAdviserId: null,
      }),
    ).toEqual({ adviserId: null, unmatched: true, departed: false });
  });

  it("clears the adviser when EnrollPro names nobody and nothing is mapped", () => {
    expect(
      resolveSyncedAdviserId({ mappedTeacherId: null, existingAdviserId: "teacher-1" }),
    ).toEqual({ adviserId: null, unmatched: false, departed: false });
  });

  it("clears the adviser when the mapped teacher has departed", () => {
    expect(
      resolveSyncedAdviserId({
        epAdviserTeacherId: 12,
        mappedTeacherId: "teacher-1",
        existingAdviserId: "teacher-1",
        departedTeacherIds: new Set(["teacher-1"]),
      }),
    ).toEqual({ adviserId: null, unmatched: false, departed: true });
  });

  it("does not treat an empty existing adviser as a mapping failure", () => {
    expect(
      resolveSyncedAdviserId({ epAdviserTeacherId: null, mappedTeacherId: null, existingAdviserId: "stale" }),
    ).toEqual({ adviserId: null, unmatched: false, departed: false });
  });
});
