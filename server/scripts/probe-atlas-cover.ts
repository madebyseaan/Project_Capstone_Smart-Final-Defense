/**
 * scripts/probe-atlas-cover.ts — READ-ONLY diagnostic.
 *
 * Calls the ATLAS effective teaching-load endpoint directly (no Zod strip) and
 * reports whether the raw payload contains a `coveredBy` key, and what shape it
 * has. Touches no database.
 *
 * Usage:
 *   pnpm exec ts-node --transpile-only scripts/probe-atlas-cover.ts
 */

import path from "path";
import dotenv from "dotenv";

// Load env BEFORE requiring httpClient: that module reads school-scoped env vars
// at import time and throws when they are missing.
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const SCHOOL_ID = process.env.ATLAS_SCHOOL_ID ?? "1";
const YEAR_ID = process.env.ATLAS_SCHOOL_YEAR_ID ?? "2";

function collectCoverKeys(node: unknown, out: Set<string>, depth = 0): void {
  if (depth > 6 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectCoverKeys(item, out, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (/cover/i.test(key)) out.add(key);
    collectCoverKeys(value, out, depth + 1);
  }
}

async function main() {
  // Deliberate require: httpClient reads school-scoped env at import time, and
  // this probe must run it *after* dotenv.config() above.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { atlasGet } = require("../src/lib/sync/httpClient") as typeof import("../src/lib/sync/httpClient");
  const asOf = process.argv[2];
  const pathName = `/faculty-assignments/effective?schoolId=${SCHOOL_ID}&schoolYearId=${YEAR_ID}${asOf ? `&date=${asOf}` : ""}`;
  console.log(`[probe] GET ${pathName}`);
  const raw = await atlasGet(pathName, 1, 20000);
  if (raw == null) {
    console.log("[probe] no payload (404)");
    return;
  }

  const assignments = Array.isArray(raw?.assignments) ? raw.assignments : [];
  const sample = assignments.slice(0, 3);
  const keys = new Set<string>();
  collectCoverKeys(raw, keys);

  const coverValues = [];
  for (const assignment of assignments) {
    for (const [key, value] of Object.entries(assignment ?? {})) {
      if (/cover/i.test(key)) {
        coverValues.push({ facultyId: assignment.facultyId, sectionId: assignment.sectionId, key, value });
      }
    }
  }

  const roleCounts: Record<string, number> = {};
  for (const assignment of assignments) {
    const role = String(assignment?.role ?? "UNKNOWN");
    roleCounts[role] = (roleCounts[role] ?? 0) + 1;
  }

  console.log(JSON.stringify({
    sourceVersion: raw?.source?.version ?? null,
    assignments: assignments.length,
    roleCounts,
    nonNullCovers: coverValues.filter((entry) => entry.value !== null).length,
    assignmentKeys: assignments.length ? Object.keys(assignments[0]).sort() : [],
    coverKeysAnywhere: [...keys],
    coverValuesSample: coverValues.filter((entry) => entry.value !== null).slice(0, 5),
    coverValueCount: coverValues.length,
    sample,
  }, null, 2));
}

main().catch((error) => {
  console.error("[probe] failed:", error?.message ?? error);
  process.exit(1);
});
