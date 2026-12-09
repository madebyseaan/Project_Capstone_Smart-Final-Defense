/**
 * prune-placeholder.test.ts — FIX-02.
 *
 * Prune must ignore placeholder sections: a placeholder holds the terminal
 * enrollment of a learner EnrollPro never sectioned, and deleting it would
 * cascade over that enrollment. A real orphan section must still be pruned.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../lib/prisma";
import { runPrune } from "../lib/prune";
import { getPlaceholderSection, PLACEHOLDER_SECTION_NAME } from "../lib/sync/placeholderSection";

const YEAR = `FIX02P-${Date.now()}`;
const LRN = `LRN-FIX02P-${Date.now()}`;

let placeholderSectionId = "";
let orphanSectionId = "";
let studentId = "";
let enrollmentId = "";

async function cleanup() {
  await prisma.enrollment.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.student.deleteMany({ where: { lrn: LRN } }).catch(() => {});
  await prisma.auditLog.deleteMany({
    where: {
      userName: "prune-engine",
      OR: [{ target: { contains: YEAR } }, { details: { contains: YEAR } }],
    },
  }).catch(() => {});
}

describe("runPrune placeholder guard", () => {
  beforeAll(async () => {
    await cleanup();

    placeholderSectionId = await getPlaceholderSection(YEAR, "GRADE_8");

    const student = await prisma.student.create({
      data: { lrn: LRN, firstName: "Terminal", lastName: "Learner", gender: "Male" },
    });
    studentId = student.id;

    const enrollment = await prisma.enrollment.create({
      data: {
        studentId: student.id,
        sectionId: placeholderSectionId,
        schoolYear: YEAR,
        status: "TRANSFERRED",
      },
    });
    enrollmentId = enrollment.id;

    const orphan = await prisma.section.create({
      data: { name: "ORPHAN SECTION", gradeLevel: "GRADE_7", schoolYear: YEAR },
    });
    orphanSectionId = orphan.id;
  });

  afterAll(async () => {
    await cleanup();
  });

  it("never treats the placeholder as stale and never deletes it", async () => {
    // Keep the shared test DB's orphan teacher users out of Phase B.
    const orphanUsers = await prisma.user.findMany({
      where: { role: "TEACHER", teacher: null },
      select: { username: true },
    });

    const result = await runPrune({
      activeYearLabel: YEAR,
      epFacultyEmployeeIds: new Set(orphanUsers.map((u) => u.username)),
      epLearnerLrns: new Set([LRN]),
      epSectionKeys: new Set<string>(),
      epSectionIds: new Set<number>(),
      epEnrollmentPairs: new Set<string>(),
      dryRun: false,
      maxDeletionRatio: 1,
    });

    expect(result.aborted).toBe(false);
    // The placeholder is excluded from Phase C; only the real orphan is deleted.
    expect(result.phases.sectionsDeleted).toBe(1);

    const placeholder = await prisma.section.findUnique({ where: { id: placeholderSectionId } });
    expect(placeholder).not.toBeNull();
    expect(placeholder!.name).toBe(PLACEHOLDER_SECTION_NAME);
    expect(placeholder!.isPlaceholder).toBe(true);

    const enrollment = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(enrollment).not.toBeNull();
    expect(enrollment!.status).toBe("TRANSFERRED");
    expect(enrollment!.sectionId).toBe(placeholderSectionId);

    const student = await prisma.student.findUnique({ where: { id: studentId } });
    expect(student).not.toBeNull();

    const orphan = await prisma.section.findUnique({ where: { id: orphanSectionId } });
    expect(orphan).toBeNull();

    const blank = await prisma.section.count({
      where: { schoolYear: YEAR, name: { in: ["", " ", "   "] } },
    });
    expect(blank).toBe(0);
  });
});
