/**
 * rollover-preflight.ts — READ-ONLY readiness check for a school-year rollover.
 *
 * Prints the three blockers that make archiveYearInTx() refuse:
 *   1. unfinalized sections (draft grades / missing promotion status)
 *   2. snapshot gaps (FINALIZED grades without EOSY snapshots)
 *   3. CONDITIONALLY_PROMOTED learners with PENDING remedial rows
 *
 * Exit code 0 = clear to roll over, 1 = blockers found, 2 = error.
 * This script performs no writes.
 *
 * Usage (from server/):
 *   pnpm exec ts-node --transpile-only scripts/rollover-preflight.ts
 *   pnpm exec ts-node --transpile-only scripts/rollover-preflight.ts --year 2023-2024
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { listUnfinalizedSections } from "../src/lib/promotion";
import { findSnapshotGapSections } from "../src/lib/rollover";
import { getRemedialRolloverBlock } from "../src/lib/remedial";
import { getActiveSchoolYearLabel } from "../src/lib/schoolYearResolver";

async function main(): Promise<void> {
  const yearFlag = process.argv.indexOf("--year");
  const year = yearFlag >= 0 ? process.argv[yearFlag + 1] : await getActiveSchoolYearLabel();

  const record = await prisma.schoolYear.findUnique({ where: { label: year } });
  if (!record) {
    console.error(`[preflight] School year "${year}" does not exist.`);
    process.exit(2);
  }

  const [unfinalized, gaps, remedial] = await Promise.all([
    listUnfinalizedSections(year),
    findSnapshotGapSections(year),
    getRemedialRolloverBlock(year),
  ]);

  const grades = await prisma.grade.count({ where: { classAssignment: { schoolYear: year } } });
  const finalized = await prisma.grade.count({
    where: { classAssignment: { schoolYear: year }, status: "FINALIZED" },
  });
  const archivedGrades = await prisma.grade.count({
    where: { classAssignment: { schoolYear: year }, isArchived: true },
  });
  const sections = await prisma.section.count({ where: { schoolYear: year } });
  const enrollments = await prisma.enrollment.count({ where: { schoolYear: year, status: "ENROLLED" } });
  const withStatus = await prisma.enrollment.count({
    where: { schoolYear: year, status: "ENROLLED", promotionStatus: { not: null } },
  });
  const assignments = await prisma.classAssignment.count({ where: { schoolYear: year } });
  const activeAssignments = await prisma.classAssignment.count({ where: { schoolYear: year, isActive: true } });

  const activeYears = await prisma.schoolYear.findMany({
    where: { status: "ACTIVE" },
    select: { label: true },
    orderBy: { label: "asc" },
  });
  const settings = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { currentSchoolYear: true, schoolYear: { select: { label: true } } },
  });

  console.log(`[preflight] Year: ${year} (${record.status})`);
  console.log(`[preflight] Settings active year: ${settings?.schoolYear?.label ?? settings?.currentSchoolYear ?? "unknown"}`);
  console.log(`[preflight] ACTIVE years in DB: ${activeYears.map((y) => y.label).join(", ") || "none"}`);
  console.log(
    `[preflight] sections=${sections} enrollments=${enrollments} withPromotionStatus=${withStatus} ` +
      `assignments=${assignments} activeAssignments=${activeAssignments}`,
  );
  console.log(`[preflight] grades=${grades} finalized=${finalized} archived=${archivedGrades}`);
  console.log(`[preflight] unfinalizedSections=${unfinalized.length}`);
  for (const row of unfinalized) {
    console.log(`  - ${row.sectionName} (${row.gradeLevel}): draftBlockers=${row.draftBlockerCount}`);
  }
  console.log(`[preflight] snapshotGaps=${gaps.length}`);
  for (const gap of gaps) {
    console.log(`  - ${gap.sectionName}: finalized=${gap.finalizedCount} snapshots=${gap.snapshotCount}`);
  }
  console.log(`[preflight] remedialBlock=${remedial.blocked ? "YES" : "no"} count=${remedial.count}`);
  for (const student of remedial.students) {
    console.log(`  - ${student.name} (${student.lrn}, ${student.grade} ${student.section}): ${student.pendingSubjects.join(", ")}`);
  }

  const clear =
    unfinalized.length === 0 &&
    gaps.length === 0 &&
    remedial.count === 0 &&
    record.status !== "ARCHIVED" &&
    activeYears.length === 1;

  console.log(`\n[preflight] ${clear ? "CLEAR — safe to archive on the next year change." : "BLOCKED — fix the items above first."}`);
  if (!clear) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error("[preflight] FAILED:", error instanceof Error ? error.message : error);
    process.exitCode = 2;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
