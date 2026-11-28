/**
 * recompute-stale-grades.ts — Re-derive stored initialGrade/quarterlyGrade for
 * every grade using the current GradingConfig weights and TransmutationEntry
 * table (mirrors the class-record ledger and POST /api/grades/grade).
 *
 * DANGER: this is the explicit all-years repair path. Historical grades
 * (pre-2026-2027) are frozen by default (DEC-0); running this rewrites them.
 * Writes a CRITICAL audit entry.
 *
 * Run after replacing the transmutation table / weights outside the admin UI,
 * or to repair historical drift:
 *   cd server && npx ts-node --files prisma/recompute-stale-grades.ts
 */
import "dotenv/config";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { prisma } from "../src/lib/prisma";
import { recomputeStoredGrades } from "../src/lib/gradeRecalc";
import { createAuditLog } from "../src/lib/audit";

async function main() {
  const summary = await recomputeStoredGrades({ allYears: true });
  await createAuditLog(
    AuditAction.CONFIG,
    { id: "system", firstName: "Grade", lastName: "Recalc", role: "SYSTEM" },
    "Grading Weights",
    "Config",
    `CLI all-years grade recompute: ${summary.updated}/${summary.scanned} updated ` +
      `(${summary.unrecomputable} skipped for missing PS values).`,
    undefined,
    AuditSeverity.CRITICAL,
    undefined,
    { scope: "ALL_YEARS", source: "prisma/recompute-stale-grades.ts" },
  );
  console.log("=== Stored grade realignment complete (ALL school years) ===");
  console.log(`Scanned:  ${summary.scanned}`);
  console.log(`Updated:  ${summary.updated}`);
  console.log(`Skipped (missing PS values): ${summary.unrecomputable}`);
  console.log(`TRANSMUTED grades: ${summary.byMode.TRANSMUTED}`);
  console.log(`ZERO_BASED grades: ${summary.byMode.ZERO_BASED}`);
  console.log(`Duration: ${summary.durationMs}ms`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
