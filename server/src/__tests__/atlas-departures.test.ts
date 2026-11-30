/**
 * atlas-departures.test.ts — contract tests for the ATLAS departures adapter.
 *
 * The contract (2026-12-01): a top-level `departures` list on the effective feed,
 * reason RESIGNED|LEFT, `on` as the effective date, SCHEDULED stores / ACTIVE
 * applies, and a per-class receiver (or null). Nothing is inferred.
 */

import { describe, it, expect, vi } from "vitest";
import {
  normalizeDeparture,
  normalizeDepartures,
  parseDepartureDate,
  shouldApplyDeparture,
  matchDepartureClasses,
  type DepartureClassSelector,
} from "../lib/atlasDepartures";
import { ensureAtlasClassAssignment } from "../lib/atlasClassAssignmentSync";

describe("parseDepartureDate", () => {
  it("reads a calendar date as UTC midnight", () => {
    expect(parseDepartureDate("2026-12-15")?.toISOString()).toBe("2026-12-15T00:00:00.000Z");
  });

  it("accepts a full ISO timestamp", () => {
    expect(parseDepartureDate("2026-12-15T08:30:00.000Z")?.toISOString()).toBe("2026-12-15T08:30:00.000Z");
  });

  it("returns null for a missing or invalid date", () => {
    expect(parseDepartureDate(undefined)).toBeNull();
    expect(parseDepartureDate("")).toBeNull();
    expect(parseDepartureDate("not-a-date")).toBeNull();
    expect(parseDepartureDate("2026-02-31")).toBeNull();
  });
});

describe("shouldApplyDeparture", () => {
  const today = new Date("2026-12-01T00:00:00.000Z");

  it("stores a SCHEDULED departure for a future date", () => {
    expect(shouldApplyDeparture("SCHEDULED", new Date("2026-12-15T00:00:00.000Z"), today)).toBe(false);
  });

  it("applies SCHEDULED once its date has arrived (missed event catch-up)", () => {
    expect(shouldApplyDeparture("SCHEDULED", new Date("2026-12-01T00:00:00.000Z"), today)).toBe(true);
    expect(shouldApplyDeparture("SCHEDULED", new Date("2026-11-20T00:00:00.000Z"), today)).toBe(true);
  });

  it("always applies ACTIVE, even for a future date", () => {
    expect(shouldApplyDeparture("ACTIVE", new Date("2026-12-15T00:00:00.000Z"), today)).toBe(true);
  });

  it("falls back to the date when no state is sent", () => {
    expect(shouldApplyDeparture(undefined, new Date("2026-12-15T00:00:00.000Z"), today)).toBe(false);
    expect(shouldApplyDeparture(undefined, new Date("2026-12-01T00:00:00.000Z"), today)).toBe(true);
  });
});

describe("normalizeDeparture", () => {
  it("maps the ATLAS reason domain", () => {
    const resigned = normalizeDeparture({ facultyId: 7, reason: "RESIGNED", on: "2026-12-15", state: "SCHEDULED" });
    const left = normalizeDeparture({ facultyId: 7, reason: "left", on: "2026-12-15", state: "ACTIVE" });

    expect(resigned.ok && resigned.value.reason).toBe("RESIGNED");
    expect(left.ok && left.value.reason).toBe("LEFT");
  });

  it("records an unknown reason as OTHER instead of guessing", () => {
    const result = normalizeDeparture({ facultyId: 7, reason: "SEPARATED", on: "2026-12-15" });
    expect(result.ok && result.value.reason).toBe("OTHER");
  });

  it("defaults an unknown state to SCHEDULED", () => {
    const result = normalizeDeparture({ facultyId: 7, reason: "RESIGNED", on: "2026-12-15", state: "WEIRD" });
    expect(result.ok && result.value.state).toBe("SCHEDULED");
  });

  it("keeps a null successor as null", () => {
    const result = normalizeDeparture({
      facultyId: 7,
      reason: "RESIGNED",
      on: "2026-12-15",
      classes: [{ subjectId: 11, sectionId: 22, toFacultyId: null, toFacultyExternalId: null }],
    });
    expect(result.ok && result.value.classes[0]).toEqual({
      subjectId: 11,
      sectionId: 22,
      toFacultyId: null,
      toFacultyExternalId: null,
    });
  });

  it("accepts an external-id-only entry", () => {
    const result = normalizeDeparture({ facultyExternalId: "12345", reason: "LEFT", on: "2026-12-15" });
    expect(result.ok && result.value.facultyExternalId).toBe("12345");
  });

  it("rejects an entry without an effective date", () => {
    const result = normalizeDeparture({ facultyId: 7, reason: "RESIGNED", state: "ACTIVE" });
    expect(result.ok).toBe(false);
  });

  it("rejects an entry without any faculty identifier", () => {
    const result = normalizeDeparture({ reason: "RESIGNED", on: "2026-12-15" });
    expect(result.ok).toBe(false);
  });
});

describe("normalizeDepartures", () => {
  it("does nothing for an older feed without the list", () => {
    expect(normalizeDepartures(undefined)).toEqual({ normalized: [], skipped: [] });
    expect(normalizeDepartures(null)).toEqual({ normalized: [], skipped: [] });
    expect(normalizeDepartures({})).toEqual({ normalized: [], skipped: [] });
  });

  it("keeps valid entries and names the malformed ones", () => {
    const result = normalizeDepartures([
      { facultyId: 1, reason: "RESIGNED", on: "2026-12-15", state: "ACTIVE" },
      { facultyId: 2, reason: "LEFT", on: "bogus" },
      { reason: "LEFT", on: "2026-12-15" },
    ]);
    expect(result.normalized).toHaveLength(1);
    expect(result.normalized[0].atlasFacultyId).toBe(1);
    expect(result.skipped).toHaveLength(2);
    expect(result.skipped[0]).toContain("departures[1]");
  });
});

describe("matchDepartureClasses", () => {
  const teachingClasses = [
    { classAssignmentId: "a1", subjectId: "s-math", sectionId: "sec-7a" },
    { classAssignmentId: "a2", subjectId: "s-eng", sectionId: "sec-7a" },
    { classAssignmentId: "a3", subjectId: "s-math", sectionId: "sec-8b" },
  ];

  it("matches one exact subject+section pair", () => {
    const selectors: DepartureClassSelector[] = [
      { subjectId: "s-math", sectionId: "sec-7a", successorTeacherId: "t-new" },
    ];
    expect(matchDepartureClasses(selectors, teachingClasses)).toEqual([
      { classAssignmentId: "a1", subjectId: "s-math", sectionId: "sec-7a", successorTeacherId: "t-new" },
    ]);
  });

  it("matches a whole section when only the section is named", () => {
    const selectors: DepartureClassSelector[] = [
      { subjectId: null, sectionId: "sec-7a", successorTeacherId: "t-new" },
    ];
    const result = matchDepartureClasses(selectors, teachingClasses);
    expect(result.map((row) => row.classAssignmentId)).toEqual(["a1", "a2"]);
  });

  it("treats an empty selector list as the whole teaching load, unassigned", () => {
    const result = matchDepartureClasses([], teachingClasses);
    expect(result).toHaveLength(3);
    expect(result.every((row) => row.successorTeacherId === null)).toBe(true);
  });

  it("keeps an explicit null successor even if a broader selector follows", () => {
    const selectors: DepartureClassSelector[] = [
      { subjectId: "s-math", sectionId: "sec-7a", successorTeacherId: null },
      { subjectId: null, sectionId: null, successorTeacherId: "t-broad" },
    ];
    const result = matchDepartureClasses(selectors, teachingClasses);
    expect(result.find((row) => row.classAssignmentId === "a1")?.successorTeacherId).toBeNull();
    expect(result.find((row) => row.classAssignmentId === "a3")?.successorTeacherId).toBe("t-broad");
  });

  it("ignores a class that no selector names", () => {
    const selectors: DepartureClassSelector[] = [
      { subjectId: "s-math", sectionId: "sec-7a", successorTeacherId: "t-new" },
    ];
    const result = matchDepartureClasses(selectors, teachingClasses);
    expect(result.map((row) => row.classAssignmentId)).toEqual(["a1"]);
  });
});

describe("ensureAtlasClassAssignment reactivation guard", () => {
  const input = {
    teacherId: "teacher-departed",
    subjectId: "subject-1",
    sectionId: "section-1",
    schoolYear: "2026-2027",
    subjectRetiredAt: null,
    gradingProfileKey: null,
  };

  it("never reactivates an assignment whose owner has departed", async () => {
    const upsert = vi.fn(async () => ({}));
    const db = { classAssignment: { upsert } } as any;

    const result = await ensureAtlasClassAssignment(db, {
      ...input,
      departedTeacherIds: new Set(["teacher-departed"]),
    });

    expect(result).toBe("skipped-departed");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("still upserts a teacher who is not departed", async () => {
    const upsert = vi.fn(async () => ({}));
    const db = { classAssignment: { upsert } } as any;

    const result = await ensureAtlasClassAssignment(db, {
      ...input,
      departedTeacherIds: new Set(["someone-else"]),
    });

    expect(result).toBe("upserted");
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});
