/**
 * eosy-lifecycle-reconcile.test.ts — terminal EOSY statuses that are missing
 * from the public integration feeds.
 *
 * Locks the fallback contract:
 *   - existing current-year enrollment is updated to DROPPED;
 *   - a missing current-year enrollment is created for an existing student;
 *   - a missing student is created only for a valid, non-pending LRN;
 *   - drafts, pending LRNs, and unknown sections are skipped;
 *   - a second run is idempotent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../lib/prisma";
import { reconcileEosyLifecycle } from "../lib/enrollproSync";

const YEAR = "2094-2095";
const SUFFIX = String(Date.now()).slice(-8);
const LRN = (n: number) => `991${SUFFIX}${n}`;
const SECTION_NAME = `EOSY-RECON-${SUFFIX}`;
const MISSING_SECTION_NAME = `EOSY-RECON-MISSING-${SUFFIX}`;

let sectionId = "";
let studentAId = "";
let studentBId = "";
const lrnA = LRN(1);
const lrnB = LRN(2);
const lrnC = LRN(3);
const lrnPending = LRN(4);
const lrnDraft = LRN(5);
const lrnMissingSection = LRN(6);

function learner(lrn: string, first: string, last: string, overrides: Record<string, unknown> = {}) {
  return {
    id: Number(lrn.slice(-3)) + 1000,
    lrn,
    firstName: first,
    middleName: null,
    lastName: last,
    extensionName: null,
    sex: "MALE",
    birthdate: "2012-01-01T00:00:00.000Z",
    isPendingLrnCreation: false,
    previousGenAve: null,
    hasPsaBirthCertificate: null,
    lastGradeLevel: null,
    ...overrides,
  };
}

function record(
  sectionIdValue: number,
  lrn: string,
  first: string,
  last: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: Number(lrn.slice(-3)) + 5000,
    sectionId: sectionIdValue,
    schoolYearId: 999,
    isDraft: false,
    eosyStatus: "DROPPED_OUT",
    dropOutDate: "2026-12-05T00:00:00.000Z",
    dropOutReason: "LACK_OF_INTEREST",
    transferOutDate: null,
    enrollmentApplication: {
      id: Number(lrn.slice(-3)) + 7000,
      status: "DROPPED",
      previousSchool: null,
      gradeLevel: { name: "Grade 7" },
      learner: learner(lrn, first, last),
    },
    ...overrides,
  };
}

const recordsBySection: Record<number, any> = {
  1: {
    records: [
      record(1, lrnA, "Dropped", "Existing"),
      record(1, lrnB, "Dropped", "NoCurrentEnrollment"),
      record(1, lrnC, "Dropped", "MissingStudent"),
      record(1, lrnPending, "Dropped", "PendingLrn", {
        enrollmentApplication: {
          id: 7004,
          status: "DROPPED",
          previousSchool: null,
          gradeLevel: { name: "Grade 7" },
          learner: learner(lrnPending, "Dropped", "PendingLrn", { isPendingLrnCreation: true }),
        },
      }),
      record(1, lrnDraft, "Dropped", "Draft", { isDraft: true }),
    ],
  },
  2: {
    records: [record(2, lrnMissingSection, "Dropped", "MissingSection")],
  },
};

const fetchSections = async () => ({
  sections: [
    { id: 1, name: SECTION_NAME, gradeLevel: { name: "Grade 7" } },
    { id: 2, name: MISSING_SECTION_NAME, gradeLevel: { name: "Grade 7" } },
  ],
});

const fetchRecords = async (sectionIdValue: number) =>
  recordsBySection[sectionIdValue] ?? { records: [] };

beforeAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: "991" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });

  const section = await prisma.section.create({
    data: { name: SECTION_NAME, schoolYear: YEAR, gradeLevel: "GRADE_7", status: "ACTIVE" },
  });
  sectionId = section.id;

  const studentA = await prisma.student.create({
    data: { lrn: lrnA, firstName: "Dropped", lastName: "Existing", gender: "MALE" },
  });
  const studentB = await prisma.student.create({
    data: { lrn: lrnB, firstName: "Dropped", lastName: "NoCurrentEnrollment", gender: "MALE" },
  });
  studentAId = studentA.id;
  studentBId = studentB.id;

  await prisma.enrollment.create({
    data: { studentId: studentAId, sectionId, schoolYear: YEAR, status: "ENROLLED" },
  });
});

afterAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: "991" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });
  await prisma.auditLog.deleteMany({ where: { details: { contains: YEAR } } }).catch(() => {});
});

describe("reconcileEosyLifecycle", () => {
  it("reconciles dropped EOSY records without touching drafts, pending LRNs, or unknown sections", async () => {
    const result = await reconcileEosyLifecycle({
      schoolYearId: 999,
      schoolYearLabel: YEAR,
      fetchSections,
      fetchRecords,
    });

    expect(result.updatedEnrollments).toBe(1);
    expect(result.createdEnrollments).toBe(2);
    expect(result.createdStudents).toBe(1);
    expect(result.skippedDraft).toBe(1);
    expect(result.skippedPendingLrn).toBe(1);
    expect(result.skippedNoSection).toBe(1);
    expect(result.errors).toEqual([]);

    const enrollmentA = await prisma.enrollment.findFirst({
      where: { studentId: studentAId, schoolYear: YEAR },
    });
    expect(enrollmentA?.status).toBe("DROPPED");
    expect(enrollmentA?.dropOutReason).toBe("LACK_OF_INTEREST");
    expect(enrollmentA?.dropOutDate).toBeTruthy();

    const enrollmentB = await prisma.enrollment.findFirst({
      where: { studentId: studentBId, schoolYear: YEAR },
    });
    expect(enrollmentB?.status).toBe("DROPPED");
    expect(enrollmentB?.sectionId).toBe(sectionId);

    const studentC = await prisma.student.findUnique({ where: { lrn: lrnC } });
    expect(studentC).toBeTruthy();
    const enrollmentC = await prisma.enrollment.findFirst({
      where: { studentId: studentC!.id, schoolYear: YEAR },
    });
    expect(enrollmentC?.status).toBe("DROPPED");
    expect(enrollmentC?.sectionId).toBe(sectionId);

    expect(await prisma.student.findUnique({ where: { lrn: lrnPending } })).toBeNull();
    expect(await prisma.student.findUnique({ where: { lrn: lrnDraft } })).toBeNull();
    expect(await prisma.student.findUnique({ where: { lrn: lrnMissingSection } })).toBeNull();
  });

  it("is idempotent on a second run", async () => {
    const result = await reconcileEosyLifecycle({
      schoolYearId: 999,
      schoolYearLabel: YEAR,
      fetchSections,
      fetchRecords,
    });

    expect(result.updatedEnrollments).toBe(0);
    expect(result.createdEnrollments).toBe(0);
    expect(result.createdStudents).toBe(0);
    expect(result.errors).toEqual([]);

    const counts = await prisma.enrollment.groupBy({
      by: ["studentId"],
      where: { schoolYear: YEAR },
      _count: { _all: true },
    });
    expect(counts.every((row) => row._count._all === 1)).toBe(true);
  });
});
