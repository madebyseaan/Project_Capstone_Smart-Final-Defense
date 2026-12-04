/**
 * TEMPORARY read-only probe — live coveredBy shape for a given date.
 * Deleted after use. Touches no database.
 */
import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "../.env") });

const SCHOOL_ID = process.env.ATLAS_SCHOOL_ID ?? "1";
const YEAR_ID = process.env.ATLAS_SCHOOL_YEAR_ID ?? "2";
const DATE = process.argv[2] ?? "";

async function main() {
  const { atlasGet } = require("../src/lib/sync/httpClient") as typeof import("../src/lib/sync/httpClient");
  const query = `/faculty-assignments/effective?schoolId=${SCHOOL_ID}&schoolYearId=${YEAR_ID}${DATE ? `&date=${DATE}` : ""}`;
  const raw = await atlasGet(query, 1, 20000);
  if (raw == null) {
    console.log("[probe] no payload (404)");
    return;
  }
  const assignments = Array.isArray(raw?.assignments) ? raw.assignments : [];
  const roleCounts: Record<string, number> = {};
  for (const a of assignments) {
    const role = String(a?.role ?? "UNKNOWN");
    roleCounts[role] = (roleCounts[role] ?? 0) + 1;
  }
  const covers = assignments
    .filter((a: any) => a && a.coveredBy != null)
    .map((a: any) => ({
      facultyId: a.facultyId,
      facultyName: a.facultyName,
      sectionId: a.sectionId,
      sectionName: a.sectionName,
      subjectId: a.subjectId,
      subjectName: a.subjectName,
      role: a.role,
      coveredBy: a.coveredBy,
    }));

  console.log(JSON.stringify({
    date: DATE || "(today)",
    schoolId: SCHOOL_ID,
    schoolYearId: YEAR_ID,
    source: raw?.source ?? null,
    assignmentCount: assignments.length,
    roleCounts,
    nonNullCoverCount: covers.length,
    covers,
    reyes: assignments.filter((a: any) => a?.facultyId === 32).length,
    fernandez: assignments.filter((a: any) => a?.facultyId === 16).length,
  }, null, 2));
}

main().catch((error) => {
  console.error("[probe] failed:", error?.message ?? error);
  process.exit(1);
});
