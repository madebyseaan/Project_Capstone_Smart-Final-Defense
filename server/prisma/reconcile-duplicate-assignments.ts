/**
 * reconcile-duplicate-assignments.ts — repair "two active teachers on one class".
 *
 * Dry-run by default. `--apply` archives the redundant records with
 * `archivedReason = DUPLICATE_CLEANUP`. Grades are never moved or deleted; the
 * keeper is the record with the most grades, then the newest one.
 *
 * Usage:
 *   npx ts-node --transpile-only prisma/reconcile-duplicate-assignments.ts
 *   npx ts-node --transpile-only prisma/reconcile-duplicate-assignments.ts --apply
 *   npx ts-node --transpile-only prisma/reconcile-duplicate-assignments.ts --school-year 2026-2027 --apply
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import {
  findDuplicateActiveGroups,
  type DuplicateAssignmentRow,
} from "../src/lib/handoffDuplicates";

function readArg(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index === -1) return null;
  return process.argv[index + 1] ?? null;
}

const APPLY = process.argv.includes("--apply");
const SCHOOL_YEAR = readArg("--school-year");

async function main() {
  const rows = await prisma.classAssignment.findMany({
    where: {
      isActive: true,
      ...(SCHOOL_YEAR ? { schoolYear: SCHOOL_YEAR } : {}),
    },
    select: {
      id: true,
      sectionId: true,
      subjectId: true,
      schoolYear: true,
      teacherId: true,
      isActive: true,
      createdAt: true,
      section: { select: { name: true } },
      subject: { select: { name: true } },
      _count: { select: { grades: true } },
    },
  });

  const candidates: DuplicateAssignmentRow[] = rows.map((row) => ({
    id: row.id,
    sectionId: row.sectionId,
    sectionName: row.section.name,
    subjectId: row.subjectId,
    subjectName: row.subject.name,
    schoolYear: row.schoolYear,
    teacherId: row.teacherId,
    isActive: row.isActive,
    createdAt: row.createdAt,
    gradeCount: row._count.grades,
  }));

  const groups = findDuplicateActiveGroups(candidates);

  if (groups.length === 0) {
    console.log("[duplicates] No duplicate active assignments found.");
    return;
  }

  console.log(`[duplicates] Found ${groups.length} duplicate group(s):`);
  for (const group of groups) {
    console.log(
      `  ${group.schoolYear} · ${group.sectionName} · ${group.subjectName}: ` +
        `${group.activeCount} active (keep ${group.keeperId}, archive ${group.archiveIds.join(", ")})`,
    );
  }

  if (!APPLY) {
    console.log("[duplicates] Dry run — pass --apply to archive the extra records.");
    return;
  }

  let archived = 0;
  for (const group of groups) {
    const result = await prisma.classAssignment.updateMany({
      where: { id: { in: group.archiveIds }, isActive: true },
      data: {
        isActive: false,
        archivedAt: new Date(),
        archivedReason: "DUPLICATE_CLEANUP",
        successorTeacherId: null,
      },
    });
    archived += result.count;
  }

  console.log(`[duplicates] Archived ${archived} duplicate assignment(s). Grades were not moved.`);
}

main()
  .then(async () => {
    try {
      await prisma.$disconnect();
    } catch {
      // ignore
    }
    process.exit(0);
  })
  .catch(async (err) => {
    console.error("[duplicates] Failed:", err);
    try {
      await prisma.$disconnect();
    } catch {
      // ignore
    }
    process.exit(1);
  });
