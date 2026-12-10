/**
 * sf10-exit-record.test.ts — FIX-05b: the exit on the SF10 year record.
 *
 * Locks the contract of buildSf10Records:
 *   - the year of a recorded exit carries exitReason + exitEffectiveDate;
 *   - other years return null exit fields;
 *   - a non-exit record keeps the existing promotionStatus behavior.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../lib/prisma";
import { buildSf10Records } from "../lib/sf10";

const EXIT_YEAR = "2093-2094";
const LATER_YEAR = "2094-2095";
const LRN = "LRN-SF10EXIT-001";
const EXIT_DATE = "2026-11-20";

interface Sf10RecordRow {
  schoolYear: string;
  promotionStatus: string | null;
  exitReason: string | null;
  exitEffectiveDate: Date | null;
}

describe("buildSf10Records — recorded exit on the year record", () => {
  let studentId = "";
  let exitSectionId = "";
  let laterSectionId = "";

  beforeAll(async () => {
    await prisma.student.deleteMany({ where: { lrn: LRN } });
    await prisma.section.deleteMany({ where: { name: { startsWith: "SF10 Exit " } } });
    await prisma.section.deleteMany({ where: { name: { startsWith: "SF10 Later " } } });

    const exitSection = await prisma.section.create({
      data: { name: "SF10 Exit 7", schoolYear: EXIT_YEAR, gradeLevel: "GRADE_7", status: "ACTIVE" },
    });
    const laterSection = await prisma.section.create({
      data: { name: "SF10 Later 8", schoolYear: LATER_YEAR, gradeLevel: "GRADE_8", status: "ACTIVE" },
    });
    exitSectionId = exitSection.id;
    laterSectionId = laterSection.id;

    const student = await prisma.student.create({
      data: { lrn: LRN, firstName: "Exit", lastName: "Sf10", gender: "FEMALE" },
    });
    studentId = student.id;

    await prisma.enrollment.create({
      data: {
        studentId,
        sectionId: laterSectionId,
        schoolYear: LATER_YEAR,
        status: "ENROLLED",
        promotionStatus: "PROMOTED",
      },
    });

    await prisma.enrollment.create({
      data: {
        studentId,
        sectionId: exitSectionId,
        schoolYear: EXIT_YEAR,
        status: "DROPPED",
        dropOutDate: new Date(`${EXIT_DATE}T00:00:00.000Z`),
        exitReason: "DECEASED",
        exitEffectiveDate: new Date(`${EXIT_DATE}T00:00:00.000Z`),
      },
    });
  });

  afterAll(async () => {
    await prisma.student.deleteMany({ where: { lrn: LRN } });
    await prisma.section.deleteMany({ where: { id: { in: [exitSectionId, laterSectionId] } } });
  });

  it("puts the exit reason and date on the exit year record only", async () => {
    const data = await buildSf10Records(studentId);
    expect(data).not.toBeNull();

    const findRecord = (year: string): Sf10RecordRow => {
      const row = data?.schoolRecords.find((record: Sf10RecordRow) => record.schoolYear === year) as
        | Sf10RecordRow
        | undefined;
      if (!row) throw new Error(`missing SF10 record for ${year}`);
      return row;
    };

    const exitRecord = findRecord(EXIT_YEAR);
    expect(exitRecord.exitReason).toBe("DECEASED");
    expect(exitRecord.exitEffectiveDate).toBeInstanceOf(Date);
    expect(exitRecord.exitEffectiveDate?.toISOString().slice(0, 10)).toBe(EXIT_DATE);

    const laterRecord = findRecord(LATER_YEAR);
    expect(laterRecord.exitReason).toBeNull();
    expect(laterRecord.exitEffectiveDate).toBeNull();
  });

  it("keeps the existing promotionStatus on a non-exit record", async () => {
    const data = await buildSf10Records(studentId);

    const laterRecord = data?.schoolRecords.find(
      (row: Sf10RecordRow) => row.schoolYear === LATER_YEAR,
    ) as Sf10RecordRow | undefined;
    expect(laterRecord?.promotionStatus).toBe("Promoted");

    // The exit year still gets whatever promotionStatus the existing derivation
    // produced; FIX-05b only adds the exit fields (the form renders the exit
    // text instead of the promotion status).
    const exitRecord = data?.schoolRecords.find(
      (row: Sf10RecordRow) => row.schoolYear === EXIT_YEAR,
    ) as Sf10RecordRow | undefined;
    expect(exitRecord).toBeTruthy();
    expect(exitRecord?.exitReason).toBe("DECEASED");
  });
});
