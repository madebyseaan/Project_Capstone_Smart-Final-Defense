/**
 * scripts/fix-tle-subject-types.ts
 *
 * Corrects the inferred Subject.type for TLE 7–10. The classifier guessed CORE
 * from the code prefix, so TLE classes resolve the CORE weights (20/50/30)
 * instead of the TLE weights (20/60/20) declared by the DepEd default config.
 *
 * Dry-run by default. Writes only with --apply, and always records an audit entry.
 *
 * Usage:
 *   pnpm exec ts-node --transpile-only scripts/fix-tle-subject-types.ts
 *   pnpm exec ts-node --transpile-only scripts/fix-tle-subject-types.ts --apply
 */

import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "../.env") });

import { prisma } from "../src/lib/prisma";
import { createAuditLog } from "../src/lib/audit";
import { AuditAction, AuditSeverity } from "@prisma/client";

const CODES = ["TLE7", "TLE8", "TLE9", "TLE10"];
const APPLY = process.argv.includes("--apply");

function dbName(): string {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "(unknown)";
  }
}

async function main() {
  console.log(`[tle] database: ${dbName()}`);
  console.log(`[tle] mode: ${APPLY ? "APPLY" : "dry-run"}`);

  const subjects = await prisma.subject.findMany({
    where: { code: { in: CODES } },
    select: { id: true, code: true, name: true, type: true },
    orderBy: { code: "asc" },
  });

  const planned = subjects.filter((subject) => subject.type !== "TLE");
  if (planned.length === 0) {
    console.log("[tle] nothing to do — all TLE subjects already typed TLE");
    return;
  }

  for (const subject of planned) {
    const grades = await prisma.grade.count({
      where: { classAssignment: { subjectId: subject.id } },
    });
    const assignments = await prisma.classAssignment.count({ where: { subjectId: subject.id } });
    console.log(
      `[tle] ${subject.code} (${subject.name}): ${subject.type} -> TLE | assignments=${assignments} grades=${grades}`,
    );
  }

  if (!APPLY) {
    console.log("[tle] dry-run only. Re-run with --apply to write.");
    return;
  }

  for (const subject of planned) {
    const grades = await prisma.grade.count({
      where: { classAssignment: { subjectId: subject.id } },
    });

    await prisma.subject.update({
      where: { id: subject.id },
      data: { type: "TLE" },
    });

    await createAuditLog(
      AuditAction.UPDATE,
      { id: "system", firstName: "System", lastName: "Maintenance", role: "ADMIN" },
      `Subject type corrected: ${subject.code} ${subject.type} -> TLE`,
      "Subject",
      `Inferred type CORE resolved the CORE weights (20/50/30) instead of the TLE weights (20/60/20). ` +
        `${grades} stored grade row(s) were computed before this correction and are not recomputed.`,
      undefined,
      AuditSeverity.WARNING,
      subject.id,
      { from: subject.type, to: "TLE", gradesNotRecomputed: grades },
    );
  }

  console.log(`[tle] applied ${planned.length} correction(s)`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
