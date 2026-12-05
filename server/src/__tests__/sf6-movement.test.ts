/**
 * sf6-movement.test.ts — additive SF6 learner-movement counts.
 *
 * The official SF6 table stays promoted/conditional/retained; this test locks
 * the supplementary M/F/T movement numbers that the UI renders below it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../lib/prisma";
import { composeSF6 } from "../lib/sf6Composer";

const YEAR = "2091-2092";
let sectionId = "";

beforeAll(async () => {
  const suffix = Date.now();

  await prisma.student.deleteMany({ where: { lrn: { startsWith: "LRN-SF6MOVE-" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });

  const section = await prisma.section.create({
    data: { name: `SF6 Movement ${suffix}`, schoolYear: YEAR, gradeLevel: "GRADE_7", status: "ACTIVE" },
  });
  sectionId = section.id;

  const [droppedMale, droppedFemale, transferredMale, enrolled] = await Promise.all([
    prisma.student.create({ data: { lrn: `LRN-SF6MOVE-DM-${suffix}`, firstName: "Dropped", lastName: "Male", gender: "MALE" } }),
    prisma.student.create({ data: { lrn: `LRN-SF6MOVE-DF-${suffix}`, firstName: "Dropped", lastName: "Female", gender: "FEMALE" } }),
    prisma.student.create({ data: { lrn: `LRN-SF6MOVE-TM-${suffix}`, firstName: "Transferred", lastName: "Male", gender: "MALE" } }),
    prisma.student.create({ data: { lrn: `LRN-SF6MOVE-EN-${suffix}`, firstName: "Enrolled", lastName: "Learner", gender: "FEMALE" } }),
  ]);

  await prisma.enrollment.createMany({
    data: [
      { studentId: droppedMale.id, sectionId, schoolYear: YEAR, status: "DROPPED" },
      { studentId: droppedFemale.id, sectionId, schoolYear: YEAR, status: "DROPPED" },
      { studentId: transferredMale.id, sectionId, schoolYear: YEAR, status: "TRANSFERRED" },
      { studentId: enrolled.id, sectionId, schoolYear: YEAR, status: "ENROLLED" },
    ],
  });
});

afterAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: "LRN-SF6MOVE-" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });
});

describe("composeSF6 — learner movement", () => {
  it("counts dropped/transferred by sex without changing promotion totals", async () => {
    const data = await composeSF6(YEAR);
    const section = data.sections.find((row) => row.sectionId === sectionId);

    expect(section).toBeTruthy();
    expect(section!.dropped).toBe(2);
    expect(section!.transferred).toBe(1);
    expect(section!.movement.dropped).toEqual({ male: 1, female: 1, total: 2 });
    expect(section!.movement.transferred).toEqual({ male: 1, female: 0, total: 1 });

    // Promotion math is unchanged: only the one ENROLLED learner is classified.
    expect(section!.promoted).toBe(0);
    expect(section!.conditional).toBe(0);
    expect(section!.retained).toBe(0);
    expect(section!.noGrades).toBe(1);

    expect(data.summary.dropped).toBe(2);
    expect(data.summary.transferred).toBe(1);
    expect(data.summary.movement.dropped).toEqual({ male: 1, female: 1, total: 2 });
    expect(data.summary.movement.transferred).toEqual({ male: 1, female: 0, total: 1 });
    expect(data.summary.movement.dropped.total).toBe(data.summary.dropped);
    expect(data.summary.movement.transferred.total).toBe(data.summary.transferred);

    expect(data.byGradeLevel.GRADE_7.movement.dropped).toEqual({ male: 1, female: 1, total: 2 });
  });
});
