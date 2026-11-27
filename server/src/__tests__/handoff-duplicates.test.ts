/**
 * handoffDuplicates.test.ts — locks the duplicate-active repair choice.
 *
 * The repair must keep the record that holds the grades, never move grade rows,
 * and produce a deterministic archive list.
 */

import { describe, it, expect } from "vitest";
import {
  chooseDuplicateKeeper,
  findDuplicateActiveGroups,
  type DuplicateAssignmentRow,
} from "../lib/handoffDuplicates";

function row(overrides: Partial<DuplicateAssignmentRow>): DuplicateAssignmentRow {
  return {
    id: "ca-1",
    sectionId: "sec-1",
    sectionName: "ROSE",
    subjectId: "sub-1",
    subjectName: "Applied Chemistry 9",
    schoolYear: "2026-2027",
    teacherId: "teacher-1",
    isActive: true,
    createdAt: new Date("2026-07-01T00:00:00Z"),
    gradeCount: 0,
    ...overrides,
  };
}

describe("chooseDuplicateKeeper", () => {
  it("keeps the record with the most grades", () => {
    const keeper = chooseDuplicateKeeper([
      row({ id: "ca-empty", gradeCount: 0 }),
      row({ id: "ca-graded", gradeCount: 30 }),
    ]);

    expect(keeper.id).toBe("ca-graded");
  });

  it("breaks a grade-count tie with the newest record", () => {
    const keeper = chooseDuplicateKeeper([
      row({ id: "ca-old", createdAt: new Date("2026-06-01T00:00:00Z"), gradeCount: 10 }),
      row({ id: "ca-new", createdAt: new Date("2026-08-01T00:00:00Z"), gradeCount: 10 }),
    ]);

    expect(keeper.id).toBe("ca-new");
  });

  it("breaks a full tie with the id", () => {
    const keeper = chooseDuplicateKeeper([
      row({ id: "ca-a", gradeCount: 5 }),
      row({ id: "ca-b", gradeCount: 5 }),
    ]);

    expect(keeper.id).toBe("ca-b");
  });
});

describe("findDuplicateActiveGroups", () => {
  it("returns nothing for one active record", () => {
    expect(
      findDuplicateActiveGroups([row({ id: "ca-1" })]),
    ).toEqual([]);
  });

  it("groups two active records and names the keeper", () => {
    const groups = findDuplicateActiveGroups([
      row({ id: "ca-empty", teacherId: "teacher-new", gradeCount: 0 }),
      row({ id: "ca-graded", teacherId: "teacher-old", gradeCount: 30 }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      keeperId: "ca-graded",
      keeperTeacherId: "teacher-old",
      archiveIds: ["ca-empty"],
      activeCount: 2,
    });
  });

  it("ignores archived records", () => {
    expect(
      findDuplicateActiveGroups([
        row({ id: "ca-active" }),
        row({ id: "ca-archived", isActive: false }),
      ]),
    ).toEqual([]);
  });

  it("does not merge different subjects or sections", () => {
    expect(
      findDuplicateActiveGroups([
        row({ id: "ca-1", subjectId: "sub-1" }),
        row({ id: "ca-2", subjectId: "sub-2" }),
        row({ id: "ca-3", sectionId: "sec-2" }),
      ]),
    ).toEqual([]);
  });
});
