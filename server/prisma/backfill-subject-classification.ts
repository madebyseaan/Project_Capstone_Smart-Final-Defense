/**
 * prisma/backfill-subject-classification.ts — B5 CLI.
 *
 * Fills current-year Subject.gradingProfileKey from legacy Subject.type and
 * snapshots ClassAssignment.gradingProfileKey. Dry-run by default; writes
 * only with --apply. Historical years, grades, codes, names, and
 * declaredGradingProfileKey are never touched.
 *
 * Usage:
 *   pnpm exec ts-node prisma/backfill-subject-classification.ts --dry-run
 *   pnpm exec ts-node prisma/backfill-subject-classification.ts --apply
 *   pnpm exec ts-node prisma/backfill-subject-classification.ts --apply --school-year 2026-2027
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { getActiveSchoolYearLabel } from "../src/lib/schoolYearResolver";
import {
  BackfillMissingProfilesError,
  runSubjectClassificationBackfill,
  type BackfillResult,
} from "../src/lib/subjectClassificationBackfill";

interface CliOptions {
  apply: boolean;
  dryRun: boolean;
  schoolYear?: string;
  help: boolean;
}

function printUsage(): void {
  console.log(`
Usage: pnpm exec ts-node prisma/backfill-subject-classification.ts [flags]

Flags:
  --dry-run                 Plan only; no writes (default)
  --apply                   Write subject keys and assignment snapshots
  --school-year <YYYY-YYYY> Target school year (default: active school year)
  --help                    Show this help
`);
}

function fail(message: string): never {
  console.error(`\n[backfill] ${message}`);
  printUsage();
  process.exit(1);
}

function parseCliOptions(argv: string[]): CliOptions {
  const options: CliOptions = { apply: false, dryRun: false, help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") {
      options.apply = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--school-year") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) fail("--school-year requires a value.");
      options.schoolYear = value.trim();
      i += 1;
    } else if (arg.startsWith("--school-year=")) {
      options.schoolYear = arg.slice("--school-year=".length).trim();
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      fail(`Unknown flag: ${arg}`);
    }
  }

  if (options.apply && options.dryRun) {
    fail("Use either --apply or --dry-run, not both.");
  }
  if (options.schoolYear !== undefined && options.schoolYear.length === 0) {
    fail("--school-year must not be empty.");
  }

  return options;
}

function typeCountsLabel(plan: BackfillResult["plan"]): string {
  return Object.entries(plan.countsByType)
    .filter(([, count]) => count > 0)
    .map(([type, count]) => `${type}=${count}`)
    .join(", ");
}

function printResult(result: BackfillResult): void {
  const { plan } = result;
  const counts = typeCountsLabel(plan) || "none";

  console.log(
    `\n[backfill] SY ${plan.schoolYear} — ${result.dryRun ? "DRY RUN (no writes)" : "APPLY"}`,
  );
  console.log(`  Active-year subjects already classified: ${plan.alreadyClassifiedSubjects}`);
  console.log(`  Subjects to update: ${plan.subjects.length} (${counts})`);
  console.log(`  Assignments already snapshotted: ${plan.alreadySnapshottedAssignments}`);
  console.log(`  Assignments to snapshot: ${plan.assignments.length}`);

  if (plan.subjects.length > 0) {
    console.log("  Sample subjects:");
    for (const subject of plan.subjects.slice(0, 10)) {
      console.log(`    ${subject.code.padEnd(24)} ${subject.type.padEnd(13)} -> ${subject.targetProfileKey}`);
    }
    if (plan.subjects.length > 10) {
      console.log(`    ... and ${plan.subjects.length - 10} more`);
    }
  }

  if (plan.assignments.length > 0) {
    console.log("  Sample assignments:");
    for (const assignment of plan.assignments.slice(0, 10)) {
      console.log(
        `    ${assignment.subjectCode.padEnd(24)} ${assignment.sectionName.padEnd(18)} -> ${assignment.targetProfileKey}`,
      );
    }
    if (plan.assignments.length > 10) {
      console.log(`    ... and ${plan.assignments.length - 10} more`);
    }
  }

  if (result.dryRun) {
    console.log("  No changes written. Re-run with --apply to write.");
    return;
  }

  console.log(
    `  Applied: ${result.applied.subjects} subject key(s), ${result.applied.assignments} assignment snapshot(s).`,
  );
  if (result.applied.subjects === 0 && result.applied.assignments === 0) {
    console.log("  Nothing to do — backfill is already complete for this school year.");
  }
}

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const schoolYear = options.schoolYear ?? (await getActiveSchoolYearLabel());
  const result = await runSubjectClassificationBackfill(prisma, {
    schoolYear,
    apply: options.apply,
  });
  printResult(result);
}

main()
  .catch((error) => {
    if (error instanceof BackfillMissingProfilesError) {
      console.error(`\n[backfill] ABORT: ${error.message}\n`);
    } else {
      console.error("\n[backfill] FATAL:", error instanceof Error ? error.message : error);
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
