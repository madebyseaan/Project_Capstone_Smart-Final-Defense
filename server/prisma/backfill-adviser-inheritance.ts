/**
 * backfill-adviser-inheritance.ts — one-off, idempotent repair for sections
 * whose advisory moved before provenance was recorded.
 *
 * Evidence: a stale ADVISORY_ROLE row still points at the departed teacher while
 * the section's adviserId points at the inheritor. That row proves who held the
 * advisory, so it is safe to record the hand-over and then reconcile the row.
 *
 * Usage:
 *   npx ts-node --transpile-only prisma/backfill-adviser-inheritance.ts
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { adviserDisplayName } from "../src/lib/adviserInheritance";
import { syncAdvisoryWorkloadEntry } from "../src/lib/workload";

async function main() {
  const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
  const schoolYear = settings?.currentSchoolYear;
  if (!schoolYear) throw new Error("No current school year in SystemSettings");

  const rows = await prisma.workloadEntry.findMany({
    where: { type: "ADVISORY_ROLE", schoolYear },
    select: {
      sectionId: true,
      teacherId: true,
      section: { select: { id: true, name: true, adviserId: true } },
      teacher: {
        select: {
          id: true,
          employeeId: true,
          user: {
            select: {
              firstName: true,
              lastName: true,
              departureEffectiveAt: true,
              departureReason: true,
            },
          },
        },
      },
    },
  });

  const sectionsToReconcile = new Set<string>();
  let recorded = 0;

  for (const row of rows) {
    sectionsToReconcile.add(row.sectionId);

    if (!row.section.adviserId || row.section.adviserId === row.teacherId) continue;
    if (!row.teacher.user.departureEffectiveAt) continue;

    await prisma.section.update({
      where: { id: row.sectionId },
      data: {
        adviserInheritedFromName: adviserDisplayName({
          employeeId: row.teacher.employeeId,
          firstName: row.teacher.user.firstName,
          lastName: row.teacher.user.lastName,
        }),
        adviserInheritedFromEmployeeId: row.teacher.employeeId,
        adviserInheritedAt: new Date(),
      },
    });
    recorded++;
    console.log(
      `[backfill] ${row.section.name}: inherited from ${row.teacher.employeeId} ` +
        `(${row.teacher.user.departureReason ?? "DEPARTED"})`,
    );
  }

  // Reconcile after recording: this removes the stale outgoing row.
  for (const sectionId of sectionsToReconcile) {
    const section = await prisma.section.findUnique({
      where: { id: sectionId },
      select: { adviserId: true, schoolYear: true },
    });
    if (!section) continue;
    await syncAdvisoryWorkloadEntry({
      teacherId: section.adviserId,
      sectionId,
      schoolYear: section.schoolYear,
    });
  }

  console.log(`[backfill] recorded=${recorded}, reconciled=${sectionsToReconcile.size}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
