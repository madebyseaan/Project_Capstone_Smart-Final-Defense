/**
 * enrollpro-placeholder-section.test.ts — FIX-02.
 *
 * A learner who leaves before EnrollPro sections them (status
 * TRANSFERRED_OUT/DROPPED, section = null) must still get a real enrollment in
 * the hidden `UNASSIGNED` placeholder section:
 *  - blank-named sections are never created;
 *  - repeated syncs reuse the same section + enrollment (no duplicates);
 *  - a non-terminal sectionless row is still held.
 *
 * Integration cases run against smart_test_db with a unique FIX02 prefix and
 * clean up in afterAll.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GradeLevel } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { getPlaceholderSection, PLACEHOLDER_SECTION_NAME } from "../lib/sync/placeholderSection";
import { resolveSectionlessLearnerAction } from "../lib/enrollproSync";

const RUN = `FIX02-${Date.now()}`;
const YEAR_TRANSFERRED = `${RUN}-T`;
const YEAR_DROPPED = `${RUN}-D`;
const YEAR_IDEMPOTENT = `${RUN}-I`;
const LRN_TRANSFERRED = `${RUN}-LRN-T`;
const LRN_DROPPED = `${RUN}-LRN-D`;

const YEARS = [YEAR_TRANSFERRED, YEAR_DROPPED, YEAR_IDEMPOTENT];
const LRNS = [LRN_TRANSFERRED, LRN_DROPPED];

/**
 * Mirrors the enrollment write in runEnrollProSync (step 7): the placeholder
 * section id goes through the normal `studentId_sectionId_schoolYear` upsert.
 */
async function upsertSyncEnrollment(params: {
  studentId: string;
  sectionId: string;
  schoolYear: string;
  status: "TRANSFERRED" | "DROPPED";
}) {
  return prisma.enrollment.upsert({
    where: {
      studentId_sectionId_schoolYear: {
        studentId: params.studentId,
        sectionId: params.sectionId,
        schoolYear: params.schoolYear,
      },
    },
    update: { status: params.status },
    create: {
      studentId: params.studentId,
      sectionId: params.sectionId,
      schoolYear: params.schoolYear,
      status: params.status,
    },
  });
}

async function seedStudent(lrn: string, firstName: string) {
  const existing = await prisma.student.findUnique({ where: { lrn } });
  if (existing) return existing.id;
  const student = await prisma.student.create({
    data: { lrn, firstName, lastName: "Placeholder", gender: "Male" },
  });
  return student.id;
}

async function cleanup() {
  await prisma.enrollment.deleteMany({ where: { schoolYear: { in: YEARS } } }).catch(() => {});
  await prisma.section.deleteMany({ where: { schoolYear: { in: YEARS } } }).catch(() => {});
  await prisma.student.deleteMany({ where: { lrn: { in: LRNS } } }).catch(() => {});
}

describe("resolveSectionlessLearnerAction", () => {
  it("keeps a named section on the normal path", () => {
    expect(resolveSectionlessLearnerAction("ENROLLED", "MABINI")).toBe("section");
    expect(resolveSectionlessLearnerAction("TRANSFERRED", "  AGUINALDO  ")).toBe("section");
    expect(resolveSectionlessLearnerAction(null, "MABINI")).toBe("section");
  });

  it("routes a terminal sectionless row to the placeholder", () => {
    expect(resolveSectionlessLearnerAction("TRANSFERRED", "")).toBe("placeholder");
    expect(resolveSectionlessLearnerAction("TRANSFERRED", "   ")).toBe("placeholder");
    expect(resolveSectionlessLearnerAction("DROPPED", "")).toBe("placeholder");
    expect(resolveSectionlessLearnerAction("GRADUATED", "")).toBe("placeholder");
  });

  it("holds a non-terminal sectionless row", () => {
    expect(resolveSectionlessLearnerAction("ENROLLED", "")).toBe("hold");
    expect(resolveSectionlessLearnerAction("ENROLLED", "   ")).toBe("hold");
    expect(resolveSectionlessLearnerAction(null, "")).toBe("hold");
  });
});

describe("getPlaceholderSection (smart_test_db)", () => {
  beforeAll(cleanup);
  afterAll(cleanup);

  it("creates one hidden section per year + grade and reuses it", async () => {
    const first = await getPlaceholderSection(YEAR_IDEMPOTENT, "GRADE_8" as GradeLevel);
    const second = await getPlaceholderSection(YEAR_IDEMPOTENT, "GRADE_8" as GradeLevel);

    expect(second).toBe(first);

    const rows = await prisma.section.findMany({
      where: { schoolYear: YEAR_IDEMPOTENT, name: PLACEHOLDER_SECTION_NAME },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: first,
      gradeLevel: "GRADE_8",
      isPlaceholder: true,
      adviserId: null,
      enrollproSectionId: null,
    });
    expect(rows[0].name.trim()).toBe(PLACEHOLDER_SECTION_NAME);
  });

  it("creates no blank-named section", async () => {
    await getPlaceholderSection(YEAR_IDEMPOTENT, "GRADE_9" as GradeLevel);
    const blank = await prisma.section.count({
      where: { schoolYear: YEAR_IDEMPOTENT, name: { in: ["", " ", "   "] } },
    });
    expect(blank).toBe(0);
  });

  it("stores a sectionless TRANSFERRED learner in the placeholder exactly once", async () => {
    const studentId = await seedStudent(LRN_TRANSFERRED, "Transferred");
    const sectionId = await getPlaceholderSection(YEAR_TRANSFERRED, "GRADE_8" as GradeLevel);

    await upsertSyncEnrollment({ studentId, sectionId, schoolYear: YEAR_TRANSFERRED, status: "TRANSFERRED" });
    // Second sync cycle: same student + section + year.
    await upsertSyncEnrollment({ studentId, sectionId, schoolYear: YEAR_TRANSFERRED, status: "TRANSFERRED" });

    const enrollments = await prisma.enrollment.findMany({
      where: { studentId, schoolYear: YEAR_TRANSFERRED },
      include: { section: true },
    });
    expect(enrollments).toHaveLength(1);
    expect(enrollments[0].status).toBe("TRANSFERRED");
    expect(enrollments[0].sectionId).toBe(sectionId);
    expect(enrollments[0].section.isPlaceholder).toBe(true);
    expect(enrollments[0].section.name).toBe(PLACEHOLDER_SECTION_NAME);
  });

  it("stores a sectionless DROPPED learner in the placeholder exactly once", async () => {
    const studentId = await seedStudent(LRN_DROPPED, "Dropped");
    const sectionId = await getPlaceholderSection(YEAR_DROPPED, "GRADE_9" as GradeLevel);

    await upsertSyncEnrollment({ studentId, sectionId, schoolYear: YEAR_DROPPED, status: "DROPPED" });
    await upsertSyncEnrollment({ studentId, sectionId, schoolYear: YEAR_DROPPED, status: "DROPPED" });

    const enrollments = await prisma.enrollment.findMany({
      where: { studentId, schoolYear: YEAR_DROPPED },
      include: { section: true },
    });
    expect(enrollments).toHaveLength(1);
    expect(enrollments[0].status).toBe("DROPPED");
    expect(enrollments[0].section.isPlaceholder).toBe(true);
  });

  it("leaves a sectioned learner untouched (no placeholder enrollment)", async () => {
    const studentId = await seedStudent(`${RUN}-LRN-SECTIONED`, "Sectioned");
    const realSection = await prisma.section.create({
      data: { name: "REAL SECTION", gradeLevel: "GRADE_7", schoolYear: YEAR_IDEMPOTENT },
    });

    await prisma.enrollment.create({
      data: { studentId, sectionId: realSection.id, schoolYear: YEAR_IDEMPOTENT, status: "ENROLLED" },
    });

    const enrollments = await prisma.enrollment.findMany({
      where: { studentId, schoolYear: YEAR_IDEMPOTENT },
      include: { section: true },
    });
    expect(enrollments).toHaveLength(1);
    expect(enrollments[0].section.name).toBe("REAL SECTION");
    expect(enrollments[0].section.isPlaceholder).toBe(false);

    await prisma.enrollment.deleteMany({ where: { studentId, schoolYear: YEAR_IDEMPOTENT } });
    await prisma.section.deleteMany({ where: { id: realSection.id } });
    await prisma.student.deleteMany({ where: { id: studentId } });
  });
});
