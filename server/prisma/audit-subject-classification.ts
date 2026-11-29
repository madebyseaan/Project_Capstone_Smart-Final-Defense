/**
 * prisma/audit-subject-classification.ts — A6 read-only audit.
 *
 * Reports classification coverage/counts and program mismatches for one school
 * year. Makes no writes and never changes SUBJECT_CLASSIFICATION_MODE.
 *
 * Usage:
 *   pnpm exec ts-node prisma/audit-subject-classification.ts
 *   pnpm exec ts-node prisma/audit-subject-classification.ts --school-year 2026-2027
 *   pnpm exec ts-node prisma/audit-subject-classification.ts --json
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { getActiveSchoolYearLabel } from "../src/lib/schoolYearResolver";
import {
  auditSubjectClassification,
  type SubjectClassificationAuditReport,
} from "../src/lib/subjectClassificationAudit";

interface CliOptions {
  schoolYear?: string;
  json: boolean;
  help: boolean;
}

function printUsage(): void {
  console.log(`
Usage: pnpm exec ts-node prisma/audit-subject-classification.ts [flags]

Flags:
  --school-year <YYYY-YYYY>  Target school year (default: active school year)
  --json                     Print the full report as JSON
  --help                     Show this help
`);
}

function fail(message: string): never {
  console.error(`\n[subject-audit] ${message}`);
  printUsage();
  process.exit(1);
}

function parseOptions(argv: string[]): CliOptions {
  const options: CliOptions = { json: false, help: false };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      options.json = true;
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

  if (options.schoolYear !== undefined && options.schoolYear.length === 0) {
    fail("--school-year must not be empty.");
  }
  return options;
}

function printCounts(label: string, counts: Record<string, number>): void {
  const entries = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b));
  console.log(`\n${label}:`);
  if (entries.length === 0) {
    console.log("  (none)");
    return;
  }
  for (const [key, count] of entries) {
    console.log(`  ${key.padEnd(28)} ${count}`);
  }
}

function printReport(report: SubjectClassificationAuditReport): void {
  console.log(`\nSubject Classification Audit — SY ${report.schoolYear}`);
  console.log(`Generated: ${report.generatedAt}`);
  console.log(`Subjects: ${report.subjects}`);
  console.log(`Active-year subjects: ${report.activeYearSubjectCount}`);

  printCounts("By Subject.type", report.counts.byType);
  printCounts("By gradingProfileKey", report.counts.byProfile);
  printCounts("By classificationSource", report.counts.bySource);
  printCounts("By needsReviewReason", report.counts.byReviewReason);
  console.log(`\nRetired subjects: ${report.counts.retired}`);

  console.log(`\nActive subjects without an effective profile: ${report.activeSubjectsWithoutProfile.length}`);
  for (const subject of report.activeSubjectsWithoutProfile) {
    console.log(`  ${subject.code.padEnd(28)} ${subject.type.padEnd(14)} ${subject.name}`);
  }

  console.log(`\nProgram mismatches: ${report.programMismatches.length}`);
  for (const mismatch of report.programMismatches) {
    console.log(
      `  ${mismatch.code.padEnd(28)} declared=[${mismatch.programCodes.join(", ")}] ` +
        `sections=[${mismatch.sectionPrograms.join(", ")}]`,
    );
  }

  console.log(`\nSpecial codes without a profile: ${report.specialCodesWithoutProfile.length}`);
  for (const special of report.specialCodesWithoutProfile) {
    console.log(
      `  ${special.code.padEnd(28)} ${special.activeThisYear ? "active" : "not active"} ` +
        `reason=${special.needsReviewReason ?? "none"}`,
    );
  }

  console.log("\nNo writes were made.");
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    printUsage();
    return;
  }

  const schoolYear = options.schoolYear ?? (await getActiveSchoolYearLabel());
  const report = await auditSubjectClassification(prisma, { schoolYear });

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
  }
}

main()
  .catch((error) => {
    console.error("\n[subject-audit] FATAL:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
