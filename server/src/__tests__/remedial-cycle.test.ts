/**
 * remedial-cycle.test.ts — enrollment-gated remedial cycle.
 *
 * Pins the flow:
 *   EOSY failed year  → PENDING rows on the failed-year enrollment
 *   learner re-enrolls → PENDING → DEFERRED (carried), rollover no longer blocked
 *   registrar completes on the tracker → rows COMPLETED, failed-year status written back
 *
 * A regression here means a CP learner either disappears from the tracker or
 * resurrects a cycle that was already completed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "../lib/prisma";
import {
  carryForwardRemedialCyclesForStudents,
  completeRemedial,
  getRemedialRolloverBlock,
  reconcileRemedialRows,
} from "../lib/remedial";

const FAILED_YEAR = "2098-2099";
const CURRENT_YEAR = "2099-2100";
const PREFIX = `CYCLE${Date.now()}`.slice(0, 24);

const sectionIds: string[] = [];
const studentIds: string[] = [];

async function makeLearner(opts: {
  enrollCurrent?: boolean;
  status?: "CONDITIONALLY_PROMOTED" | "PROMOTED" | null;
}) {
  const failedSection = await prisma.section.create({
    data: { name: `${PREFIX}-F-${sectionIds.length}`, schoolYear: FAILED_YEAR, gradeLevel: "GRADE_8", status: "ACTIVE" },
  });
  sectionIds.push(failedSection.id);

  const student = await prisma.student.create({
    data: { lrn: `${PREFIX}-${studentIds.length}`.slice(0, 24), firstName: "Cycle", lastName: "Learner" },
  });
  studentIds.push(student.id);

  const failedEnrollment = await prisma.enrollment.create({
    data: {
      studentId: student.id,
      sectionId: failedSection.id,
      schoolYear: FAILED_YEAR,
      status: "ENROLLED",
      promotionStatus: opts.status ?? "CONDITIONALLY_PROMOTED",
    },
  });

  const remedial = await prisma.remedialClass.create({
    data: {
      enrollmentId: failedEnrollment.id,
      schoolYear: FAILED_YEAR,
      gradeLevel: "GRADE_8",
      subjectCode: "MATH8",
      subjectName: "Mathematics 8",
      originalGrade: 71,
      status: "PENDING",
    },
  });

  let currentEnrollment = null;
  if (opts.enrollCurrent) {
    const currentSection = await prisma.section.create({
      data: { name: `${PREFIX}-C-${sectionIds.length}`, schoolYear: CURRENT_YEAR, gradeLevel: "GRADE_9", status: "ACTIVE" },
    });
    sectionIds.push(currentSection.id);
    currentEnrollment = await prisma.enrollment.create({
      data: {
        studentId: student.id,
        sectionId: currentSection.id,
        schoolYear: CURRENT_YEAR,
        status: "ENROLLED",
      },
    });
  }

  return { student, failedEnrollment, remedial, currentEnrollment };
}

beforeAll(async () => {
  // Fixtures are created per test; nothing shared is needed here.
});

afterAll(async () => {
  await prisma.remedialClass.deleteMany({ where: { enrollment: { studentId: { in: studentIds } } } }).catch(() => {});
  await prisma.enrollment.deleteMany({ where: { studentId: { in: studentIds } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: { in: studentIds } } }).catch(() => {});
});

describe("carry-forward (rule R1/R2)", () => {
  it("PENDING → DEFERRED only when the learner re-enrolled in a later year", async () => {
    const notEnrolled = await makeLearner({ enrollCurrent: false });
    const enrolled = await makeLearner({ enrollCurrent: true });

    const carried = await carryForwardRemedialCyclesForStudents({
      studentIds: [notEnrolled.student.id, enrolled.student.id],
      newSchoolYear: CURRENT_YEAR,
    });

    expect(carried).toBe(1);

    const untouched = await prisma.remedialClass.findUnique({ where: { id: notEnrolled.remedial.id } });
    expect(untouched?.status).toBe("PENDING");

    const carriedRow = await prisma.remedialClass.findUnique({ where: { id: enrolled.remedial.id } });
    expect(carriedRow?.status).toBe("DEFERRED");
  });

  it("is idempotent and never touches a row the registrar started", async () => {
    const clean = await makeLearner({ enrollCurrent: true });
    const first = await carryForwardRemedialCyclesForStudents({
      studentIds: [clean.student.id],
      newSchoolYear: CURRENT_YEAR,
    });
    const second = await carryForwardRemedialCyclesForStudents({
      studentIds: [clean.student.id],
      newSchoolYear: CURRENT_YEAR,
    });
    expect(first).toBe(1);
    expect(second).toBe(0);

    // A row the registrar already started must never be carried.
    const started = await makeLearner({ enrollCurrent: true });
    await prisma.remedialClass.update({
      where: { id: started.remedial.id },
      data: { remedialMark: 85 },
    });
    const carried = await carryForwardRemedialCyclesForStudents({
      studentIds: [started.student.id],
      newSchoolYear: CURRENT_YEAR,
    });
    expect(carried).toBe(0);

    const row = await prisma.remedialClass.findUnique({ where: { id: started.remedial.id } });
    expect(row?.status).toBe("PENDING");
    expect(row?.remedialMark).toBe(85);
  });

  it("rollover blocks on PENDING but not on DEFERRED", async () => {
    const notEnrolled = await makeLearner({ enrollCurrent: false });
    const enrolled = await makeLearner({ enrollCurrent: true });
    await carryForwardRemedialCyclesForStudents({ studentIds: [enrolled.student.id], newSchoolYear: CURRENT_YEAR });

    const block = await getRemedialRolloverBlock(FAILED_YEAR);
    expect(block.blocked).toBe(true);
    expect(block.students.some((s) => s.lrn === notEnrolled.student.lrn)).toBe(true);
    expect(block.students.some((s) => s.lrn === enrolled.student.lrn)).toBe(false);
    expect(block.deferredStudents.some((s) => s.lrn === enrolled.student.lrn)).toBe(true);
  });
});

describe("completion of a carried cycle", () => {
  it("resolves the owner's rows and writes back the failed-year status", async () => {
    const learner = await makeLearner({ enrollCurrent: true });
    await carryForwardRemedialCyclesForStudents({ studentIds: [learner.student.id], newSchoolYear: CURRENT_YEAR });
    // The registrar enters the RCM before completing.
    await prisma.remedialClass.update({ where: { id: learner.remedial.id }, data: { remedialMark: 85 } });

    const result = await completeRemedial(
      learner.currentEnrollment!.id, // the tracker passes the current-year enrollment
      { id: "test", name: "Test", role: "REGISTRAR" },
      { conductedFrom: "2099-06-01", conductedTo: "2099-06-15", cycleSchoolYear: FAILED_YEAR },
    );

    expect(result.enrollmentId).toBe(learner.failedEnrollment.id);
    expect(result.newStatus).toBe("PROMOTED");

    const row = await prisma.remedialClass.findUnique({ where: { id: learner.remedial.id } });
    expect(row?.status).toBe("COMPLETED");
    expect(row?.outcome).toBe("PASSED");

    const failed = await prisma.enrollment.findUnique({ where: { id: learner.failedEnrollment.id } });
    expect(failed?.promotionStatus).toBe("PROMOTED");

    // The current-year enrollment is left for its own EOSY pass.
    const current = await prisma.enrollment.findUnique({ where: { id: learner.currentEnrollment!.id } });
    expect(current?.promotionStatus).toBeNull();
  });

  it("a failed remedial keeps the cycle CP", async () => {
    const learner = await makeLearner({ enrollCurrent: true });
    await carryForwardRemedialCyclesForStudents({ studentIds: [learner.student.id], newSchoolYear: CURRENT_YEAR });
    await prisma.remedialClass.update({ where: { id: learner.remedial.id }, data: { remedialMark: 60 } });

    const result = await completeRemedial(
      learner.currentEnrollment!.id,
      { id: "test", name: "Test", role: "REGISTRAR" },
      { conductedFrom: "2099-06-01", conductedTo: "2099-06-15", cycleSchoolYear: FAILED_YEAR },
    );

    expect(result.newStatus).toBe("CONDITIONALLY_PROMOTED");
    const row = await prisma.remedialClass.findUnique({ where: { id: learner.remedial.id } });
    expect(row?.outcome).toBe("FAILED_TUTORIAL");
  });
});

describe("reconcile (regression: never delete a live carried cycle)", () => {
  it("retains DEFERRED rows for learners enrolled in a later year", async () => {
    const learner = await makeLearner({ enrollCurrent: true });
    await carryForwardRemedialCyclesForStudents({ studentIds: [learner.student.id], newSchoolYear: CURRENT_YEAR });

    const before = await prisma.remedialClass.findUnique({ where: { id: learner.remedial.id } });
    expect(before?.status).toBe("DEFERRED");

    // Archive the failed year exactly like rollover does.
    await prisma.enrollment.update({
      where: { id: learner.failedEnrollment.id },
      data: { isArchived: true },
    });

    const result = await reconcileRemedialRows({ schoolYear: FAILED_YEAR });
    expect(result.rowsDeleted).toBe(0);

    const after = await prisma.remedialClass.findUnique({ where: { id: learner.remedial.id } });
    expect(after?.status).toBe("DEFERRED");
  });
});
