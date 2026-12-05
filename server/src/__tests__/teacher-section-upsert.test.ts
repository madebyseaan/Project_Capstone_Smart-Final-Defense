/**
 * teacher-section-upsert.test.ts — the teacher-login section upsert is rename-safe.
 * The stable EnrollPro section id must update the existing row, not create a second.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import { upsertSection } from "../lib/sync/utils";

const SUFFIX = Date.now();
const YEAR = `TEST-UPSERT-${SUFFIX}`;
const EP_SECTION_ID = 990000 + (SUFFIX % 9999);

let sectionId = "";

beforeAll(async () => {
  const section = await prisma.section.create({
    data: {
      name: `Section Old ${SUFFIX}`,
      gradeLevel: "GRADE_7",
      schoolYear: YEAR,
      status: "ACTIVE",
      enrollproSectionId: EP_SECTION_ID,
    },
  });
  sectionId = section.id;
});

afterAll(async () => {
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
});

describe("teacherSync section upsert", () => {
  it("updates the same row on a rename when the EnrollPro id is provided", async () => {
    const updated = await upsertSection(
      `Section New ${SUFFIX}`,
      "GRADE_7",
      YEAR,
      undefined,
      EP_SECTION_ID,
    );

    expect(updated.id).toBe(sectionId);
    expect(updated.name).toBe(`Section New ${SUFFIX}`);

    const rows = await prisma.section.findMany({ where: { schoolYear: YEAR } });
    expect(rows).toHaveLength(1);
    expect(rows[0].enrollproSectionId).toBe(EP_SECTION_ID);
  });

  it("falls back to the name key when no EnrollPro id is provided", async () => {
    const created = await upsertSection(`Section Name Only ${SUFFIX}`, "GRADE_7", YEAR);

    expect(created.id).not.toBe(sectionId);
    expect(created.enrollproSectionId).toBeNull();
  });
});
