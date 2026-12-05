/**
 * scripts/report-aims-identity.ts
 *
 * Read-only dry run for the AIMS identity alignment (Batch C).
 * Reports, without writing anything:
 *   - Student coverage of enrollproId / aimsUserId bindings
 *   - AimsScore coverage of submissionId
 *   - Duplicate submissionId rows (same submission on more than one score row)
 *   - Learners that would still land in `unmatched` on the next sync
 *
 * Usage:
 *   pnpm --prefix server exec ts-node --transpile-only scripts/report-aims-identity.ts [--limit=20]
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma";

const limitArg = process.argv.find((arg) => arg.startsWith("--limit="));
const LIMIT = Math.max(1, Number(limitArg?.split("=")[1] ?? 20) || 20);

function pct(part: number, total: number): string {
  if (total === 0) return "0.0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const [students, studentsWithEp, studentsWithAims, studentsUnmatchable] = await Promise.all([
    prisma.student.count(),
    prisma.student.count({ where: { enrollproId: { not: null } } }),
    prisma.student.count({ where: { aimsUserId: { not: null } } }),
    prisma.student.count({ where: { enrollproId: null, aimsUserId: null } }),
  ]);

  const [scores, scoresWithSubmission, linkedScores] = await Promise.all([
    prisma.aimsScore.count(),
    prisma.aimsScore.count({ where: { submissionId: { not: null } } }),
    prisma.aimsScore.count({ where: { submissionId: null, importedAt: { not: null } } }),
  ]);

  const duplicateSubmissions = await prisma.aimsScore.groupBy({
    by: ["submissionId"],
    where: { submissionId: { not: null } },
    _count: { _all: true },
    having: { submissionId: { _count: { gt: 1 } } },
    orderBy: { _count: { submissionId: "desc" } },
    take: LIMIT,
  });

  const aimsOnlyStudents = await prisma.student.findMany({
    where: { enrollproId: null },
    select: { id: true, lrn: true, firstName: true, lastName: true, aimsUserId: true },
    orderBy: { lastName: "asc" },
    take: LIMIT,
  });

  // A row can only match if it carries an EnrollPro id or a bound AIMS userId.
  const unmatchedCandidates = aimsOnlyStudents.filter((student) => !student.aimsUserId);

  console.log("=== AIMS identity dry run (read-only) ===");
  console.log(`Students                     : ${students}`);
  console.log(`  with enrollproId           : ${studentsWithEp} (${pct(studentsWithEp, students)})`);
  console.log(`  with aimsUserId            : ${studentsWithAims} (${pct(studentsWithAims, students)})`);
  console.log(`  without either (unmatchable): ${studentsUnmatchable}`);
  console.log("");
  console.log(`AimsScore rows               : ${scores}`);
  console.log(`  with submissionId          : ${scoresWithSubmission} (${pct(scoresWithSubmission, scores)})`);
  console.log(`  legacy imported, no submissionId: ${linkedScores}`);
  console.log(`  never imported, no submissionId : ${scores - scoresWithSubmission - linkedScores}`);
  console.log("");
  console.log(`Duplicate submissionId groups: ${duplicateSubmissions.length}`);
  for (const group of duplicateSubmissions) {
    console.log(`  ${group.submissionId} -> ${group._count._all} score rows`);
  }
  console.log("");
  console.log(`AIMS-only learners (enrollproId=null, first ${LIMIT}): ${aimsOnlyStudents.length}`);
  for (const student of aimsOnlyStudents) {
    console.log(
      `  ${student.aimsUserId ?? "(unbound)"} LRN=${student.lrn} ${student.lastName}, ${student.firstName}`,
    );
  }
  console.log("");
  console.log(`Unmatchable on next sync     : ${unmatchedCandidates.length}`);
  if (unmatchedCandidates.length > 0) {
    console.log("  These learners appear only in AIMS and have no bound AIMS userId yet.");
  }
  console.log("");
  console.log("No changes were written.");
}

main()
  .catch((error) => {
    console.error(`[report-aims-identity] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
