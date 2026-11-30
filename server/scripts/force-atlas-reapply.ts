/**
 * scripts/force-atlas-reapply.ts
 *
 * Clears the ATLAS applied-version bookmark and runs one sync cycle, so the
 * current effective feed is applied again. Used when a partial apply left the
 * version recorded while an assignment was missing (see FIL7 on 2026-11-30).
 *
 * Writes to the configured database. Run deliberately.
 */

import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { runUnifiedSync } from "../src/lib/syncCoordinator";

const YEAR = "2023-2024";
const SECTION_NAMES = ["AGUINALDO", "BONIFACIO", "MABINI"];

function dbName(): string {
  try {
    return new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    return "(unknown)";
  }
}

async function main() {
  console.log(`[reapply] database: ${dbName()}`);

  const before = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { atlasAppliedVersion: true, atlasAppliedScope: true, atlasAppliedAt: true },
  });
  console.log("[reapply] before:", JSON.stringify(before));

  await prisma.systemSettings.update({
    where: { id: "main" },
    data: { atlasAppliedVersion: null },
  });
  console.log("[reapply] version bookmark cleared; running one sync cycle");

  const result = await runUnifiedSync({ source: "manual-reapply" });
  console.log("[reapply] sync result:", JSON.stringify(result).slice(0, 500));

  const after = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { atlasAppliedVersion: true, atlasAppliedScope: true, atlasAppliedAt: true },
  });
  const fil = await prisma.classAssignment.findMany({
    where: { schoolYear: YEAR, subject: { code: { startsWith: "FIL" } }, section: { name: { in: SECTION_NAMES } } },
    select: { isActive: true, section: { select: { name: true } }, _count: { select: { grades: true } } },
    orderBy: { section: { name: "asc" } },
  });

  console.log("[reapply] after:", JSON.stringify(after));
  console.log("[reapply] fil rows:", JSON.stringify(fil, null, 2));
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
