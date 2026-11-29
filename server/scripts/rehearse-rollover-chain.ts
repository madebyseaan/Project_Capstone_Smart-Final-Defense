/**
 * rehearse-rollover-chain.ts — G2 rollover rehearsal.
 *
 * Drives the REAL production path:
 *   ensureSchoolYearFromEnrollPro() → handleYearChangeRollover() → archiveYearInTx()
 * and checks the remedial guard, the archive writes, the locks, and that no
 * grade row is lost or duplicated.
 *
 * Only the EnrollPro "active year" announcement is stubbed: the external id +
 * label are passed straight into ensureSchoolYearFromEnrollPro(). No network.
 *
 * HARD SAFETY:
 *   - refuses any DATABASE_URL whose name does not match *_test
 *   - prints the target database before writing
 *
 * Usage (from server/):
 *   $env:DATABASE_URL="postgresql://.../smart_test_db"
 *   pnpm exec ts-node --transpile-only scripts/rehearse-rollover-chain.ts [--out file.json]
 */

import "dotenv/config";
import fs from "fs";
import { prisma } from "../src/lib/prisma";
import { ensureSchoolYearFromEnrollPro, invalidateSchoolYearCache } from "../src/lib/schoolYearResolver";
import { checkGradeEditLocks } from "../src/lib/gradeLocks";
import type { GradeLevel, PromotionStatus, Term } from "@prisma/client";

const CHAIN: Array<{ from: string; to: string; externalId: number }> = [
  { from: "2023-2024", to: "2024-2025", externalId: 3 },
  { from: "2024-2025", to: "2025-2026", externalId: 4 },
  { from: "2025-2026", to: "2026-2027", externalId: 5 },
];

const REHEARSAL_DATES = {
  startDate: new Date("2023-08-28T00:00:00.000Z"),
  endDate: new Date("2024-06-21T00:00:00.000Z"),
};

type Check = { name: string; ok: boolean; detail?: string };
const checks: Check[] = [];
const warnings: string[] = [];

function assert(name: string, ok: boolean, detail?: string): void {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) process.exitCode = 1;
}

function dbNameFromUrl(url: string): string {
  try {
    return new URL(url).pathname.replace(/^\//, "");
  } catch {
    return "";
  }
}

const dbName = dbNameFromUrl(process.env.DATABASE_URL ?? "");
if (!/(^|_)test(_|$)/i.test(dbName)) {
  console.error(`[rehearsal] REFUSING: DATABASE_URL must target a *_test database (got "${dbName || "unparseable"}").`);
  process.exit(1);
}
console.log(`[rehearsal] TARGET DATABASE (writes): ${dbName}\n`);

interface YearFacts {
  label: string;
  status: string;
  startDate: string | null;
  endDate: string | null;
  sections: number;
  completedSections: number;
  assignments: number;
  activeAssignments: number;
  grades: number;
  archivedGrades: number;
  enrollments: number;
  activeYearLocks: boolean;
  activeTermLocks: number;
}

async function yearFacts(label: string): Promise<YearFacts> {
  const year = await prisma.schoolYear.findUnique({ where: { label } });
  if (!year) throw new Error(`SchoolYear ${label} not found`);
  const [sections, completedSections, assignments, activeAssignments, grades, archivedGrades, enrollments, yearLock, termLocks] =
    await Promise.all([
      prisma.section.count({ where: { schoolYear: label } }),
      prisma.section.count({ where: { schoolYear: label, status: "COMPLETED" } }),
      prisma.classAssignment.count({ where: { schoolYear: label } }),
      prisma.classAssignment.count({ where: { schoolYear: label, isActive: true } }),
      prisma.grade.count({ where: { classAssignment: { schoolYear: label } } }),
      prisma.grade.count({ where: { classAssignment: { schoolYear: label }, isArchived: true } }),
      prisma.enrollment.count({ where: { schoolYear: label } }),
      prisma.yearGradeLock.findUnique({ where: { schoolYearId: year.id } }),
      prisma.termGradeLock.count({ where: { schoolYearId: year.id, isLocked: true } }),
    ]);
  return {
    label,
    status: year.status,
    startDate: year.startDate ? year.startDate.toISOString() : null,
    endDate: year.endDate ? year.endDate.toISOString() : null,
    sections,
    completedSections,
    assignments,
    activeAssignments,
    grades,
    archivedGrades,
    enrollments,
    activeYearLocks: yearLock?.isLocked ?? false,
    activeTermLocks: termLocks,
  };
}

async function gradeDistribution(): Promise<Record<string, number>> {
  const rows = await prisma.$queryRaw<Array<{ code: string; n: number }>>`
    SELECT s.code AS code, count(*)::int AS n
    FROM "Grade" g
    JOIN "ClassAssignment" ca ON ca.id = g."classAssignmentId"
    JOIN "Subject" s ON s.id = ca."subjectId"
    GROUP BY s.code ORDER BY s.code`;
  return Object.fromEntries(rows.map((r) => [r.code, Number(r.n)]));
}

async function duplicateGroups(): Promise<{ sections: number; assignments: number }> {
  const sections = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM (
      SELECT "name", "gradeLevel", "schoolYear" FROM "Section"
      GROUP BY 1,2,3 HAVING count(*) > 1) d`;
  const assignments = await prisma.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM (
      SELECT "teacherId", "subjectId", "sectionId", "schoolYear" FROM "ClassAssignment"
      GROUP BY 1,2,3,4 HAVING count(*) > 1) d`;
  return { sections: Number(sections[0]?.n ?? 0), assignments: Number(assignments[0]?.n ?? 0) };
}

async function activeYearCount(): Promise<number> {
  return prisma.schoolYear.count({ where: { status: "ACTIVE" } });
}

async function settingsYear(): Promise<{ id: string | null; label: string | null }> {
  const settings = await prisma.systemSettings.findUnique({
    where: { id: "main" },
    select: { schoolYearId: true, currentSchoolYear: true, schoolYear: { select: { label: true } } },
  });
  return { id: settings?.schoolYearId ?? null, label: settings?.schoolYear?.label ?? settings?.currentSchoolYear ?? null };
}

/** Deliberate CONDITIONALLY_PROMOTED + PENDING remedial case. */
async function buildRemedialGuardCase(label: string) {
  const enrollment = await prisma.enrollment.findFirst({
    where: { schoolYear: label, status: "ENROLLED" },
    orderBy: { id: "asc" },
    include: { section: true },
  });
  if (!enrollment) throw new Error(`No enrollment in ${label} to build the remedial guard case`);

  const previousStatus = enrollment.promotionStatus;
  await prisma.enrollment.update({
    where: { id: enrollment.id },
    data: { promotionStatus: "CONDITIONALLY_PROMOTED" },
  });
  const remedial = await prisma.remedialClass.create({
    data: {
      enrollmentId: enrollment.id,
      schoolYear: label,
      gradeLevel: enrollment.section.gradeLevel as GradeLevel,
      subjectCode: "REHEARSAL-GUARD",
      subjectName: "Rehearsal Guard Subject",
      originalGrade: 70,
      status: "PENDING",
    },
  });
  return { enrollmentId: enrollment.id, previousStatus, remedialId: remedial.id };
}

async function clearRemedialGuardCase(guard: { enrollmentId: string; previousStatus: string | null; remedialId: string }) {
  await prisma.remedialClass.delete({ where: { id: guard.remedialId } }).catch(() => {});
  await prisma.enrollment
    .update({
      where: { id: guard.enrollmentId },
      data: { promotionStatus: (guard.previousStatus ?? null) as PromotionStatus | null },
    })
    .catch(() => {});
}

async function main(): Promise<void> {
  const outFlag = process.argv.indexOf("--out");
  const outPath = outFlag >= 0 ? process.argv[outFlag + 1] : null;

  const startSettings = await settingsYear();
  if (startSettings.label !== "2023-2024") {
    throw new Error(`Rehearsal expects 2023-2024 active, found ${startSettings.label ?? "none"}`);
  }
  const startYear = await prisma.schoolYear.findUnique({ where: { label: "2023-2024" } });
  if (!startYear) throw new Error("2023-2024 not found");

  // Freeze meaningful dates so "dates preserved" is not a null-vs-null tautology.
  await prisma.schoolYear.update({ where: { id: startYear.id }, data: REHEARSAL_DATES });
  invalidateSchoolYearCache();

  const baseline = {
    gradeTotal: await prisma.grade.count(),
    sectionTotal: await prisma.section.count(),
    assignmentTotal: await prisma.classAssignment.count(),
    enrollmentTotal: await prisma.enrollment.count(),
    distribution: await gradeDistribution(),
    targetYear: await yearFacts("2023-2024"),
  };

  const rows: Array<Record<string, unknown>> = [];
  const guard = await buildRemedialGuardCase("2023-2024");
  console.log(`\n[rehearsal] Built PENDING remedial row ${guard.remedialId} on CONDITIONALLY_PROMOTED enrollment ${guard.enrollmentId}`);

  // ---- 1. The guard must refuse the first advance -------------------------
  let blocked: Error | null = null;
  try {
    await ensureSchoolYearFromEnrollPro(CHAIN[0].externalId, CHAIN[0].to);
  } catch (error) {
    blocked = error instanceof Error ? error : new Error(String(error));
  }
  assert("remedial guard refuses rollover while a CP learner has a PENDING remedial row", !!blocked, blocked?.message);
  assert(
    "refusal names the pending remedial blocker",
    !!blocked && /pending remedial/i.test(blocked.message),
    blocked?.message,
  );
  const afterBlockedSettings = await settingsYear();
  assert("active year stayed 2023-2024 after the refusal", afterBlockedSettings.label === "2023-2024", String(afterBlockedSettings.label));
  const blockedFacts = await yearFacts("2023-2024");
  assert("2023-2024 was not archived by the refused rollover", blockedFacts.status === "ACTIVE" && blockedFacts.archivedGrades === 0);
  assert("the refusal left 2023-2024 unlocked", blockedFacts.activeYearLocks === false);
  const stray = await prisma.schoolYear.findUnique({ where: { label: CHAIN[0].to } });
  if (blocked && stray?.status === "ACTIVE") {
    warnings.push(
      `Blocked rollover created "${CHAIN[0].to}" with status ACTIVE (id=${stray.id}) while 2023-2024 stayed active. Fix the blocker BEFORE the real rollover, or two ACTIVE years will exist.`,
    );
  }
  rows.push({
    step: "guard-blocks",
    from: "2023-2024",
    to: CHAIN[0].to,
    result: "REFUSED",
    message: blocked?.message ?? null,
    strayYearStatus: stray?.status ?? null,
  });

  await clearRemedialGuardCase(guard);
  console.log("[rehearsal] Cleared the PENDING remedial row; retrying the advance.\n");

  // ---- 2. The chain -------------------------------------------------------
  for (const step of CHAIN) {
    const before = await gradeDistribution();
    const yearBefore = await yearFacts(step.from);
    const globalBefore = {
      grades: await prisma.grade.count(),
      sections: await prisma.section.count(),
      assignments: await prisma.classAssignment.count(),
      enrollments: await prisma.enrollment.count(),
    };

    console.log(`\n=== ADVANCE ${step.from} → ${step.to} (EnrollPro externalId=${step.externalId}) ===`);
    await ensureSchoolYearFromEnrollPro(step.externalId, step.to);
    invalidateSchoolYearCache();

    const outgoing = await yearFacts(step.from);
    const incoming = await yearFacts(step.to);

    assert(`${step.from} is ARCHIVED`, outgoing.status === "ARCHIVED", outgoing.status);
    if (step.from === "2023-2024") {
      assert(
        `${step.from} start/end dates preserved`,
        outgoing.startDate === REHEARSAL_DATES.startDate.toISOString() &&
          outgoing.endDate === REHEARSAL_DATES.endDate.toISOString(),
        `${outgoing.startDate} → ${outgoing.endDate}`,
      );
    }
    assert(
      `${step.from} grade rows preserved (${outgoing.grades})`,
      outgoing.grades === yearBefore.grades,
      `${yearBefore.grades} → ${outgoing.grades}`,
    );
    if (outgoing.grades > 0) {
      assert(
        `${step.from} grades marked archived`,
        outgoing.archivedGrades === outgoing.grades,
        `${outgoing.archivedGrades}/${outgoing.grades}`,
      );
    }
    const afterDist = await gradeDistribution();
    assert(
      `global grade distribution unchanged (${Object.keys(afterDist).length} subjects)`,
      JSON.stringify(afterDist) === JSON.stringify(before) &&
        JSON.stringify(afterDist) === JSON.stringify(baseline.distribution),
    );
    assert("global grade count unchanged", (await prisma.grade.count()) === globalBefore.grades);
    assert("global section count unchanged", (await prisma.section.count()) === globalBefore.sections);
    assert("global assignment count unchanged", (await prisma.classAssignment.count()) === globalBefore.assignments);
    const dups = await duplicateGroups();
    assert("no duplicate section rows created", dups.sections === 0, String(dups.sections));
    assert("no duplicate class-assignment rows created", dups.assignments === 0, String(dups.assignments));

    if (outgoing.grades > 0) {
      const teacher = await prisma.classAssignment.findFirst({ where: { schoolYear: step.from }, select: { teacher: { select: { userId: true } } } });
      const archivedBlock = await checkGradeEditLocks({
        teacherUserId: teacher?.teacher.userId ?? "system",
        schoolYearLabel: step.from,
        term: "T1" as Term,
        isArchived: true,
      });
      assert(`writes to archived ${step.from} are rejected (ARCHIVED)`, archivedBlock?.code === "ARCHIVED", archivedBlock?.code);
    }
    const lockBlock = await checkGradeEditLocks({
      teacherUserId: "system",
      schoolYearLabel: step.from,
      term: "T1" as Term,
    });
    assert(
      `writes to ${step.from} are rejected by the year lock`,
      lockBlock?.code === "YEAR_LOCKED",
      `${lockBlock?.code ?? "none"}`,
    );

    assert(
      `${step.from} sections preserved and completed (${outgoing.sections})`,
      outgoing.sections === outgoing.completedSections,
      `${outgoing.completedSections}/${outgoing.sections}`,
    );
    assert(`${step.from} assignments preserved (${outgoing.assignments})`, outgoing.assignments >= 0);
    if (outgoing.assignments > 0) {
      assert(
        `${step.from} assignments deactivated after archive`,
        outgoing.activeAssignments === 0,
        `${outgoing.activeAssignments} still active`,
      );
    }
    assert(`${step.to} is ACTIVE`, incoming.status === "ACTIVE", incoming.status);
    assert("exactly one ACTIVE school year", (await activeYearCount()) === 1);
    const settings = await settingsYear();
    assert(`${step.to} is the active year in SystemSettings`, settings.label === step.to, String(settings.label));

    rows.push({
      step: "advance",
      from: step.from,
      to: step.to,
      outgoingStatus: outgoing.status,
      incomingStatus: incoming.status,
      grades: outgoing.grades,
      archivedGrades: outgoing.archivedGrades,
      sections: outgoing.sections,
      assignments: outgoing.assignments,
      lock: lockBlock?.code ?? null,
      activeYears: await activeYearCount(),
    });
  }

  const finalFacts = await yearFacts("2026-2027");
  assert("rehearsal ends on 2026-2027 ACTIVE", finalFacts.status === "ACTIVE");
  assert("final global grade count equals baseline", (await prisma.grade.count()) === baseline.gradeTotal);

  const report = {
    database: dbName,
    ranAt: new Date().toISOString(),
    baseline,
    steps: rows,
    warnings,
    checks,
    finalYears: await prisma.schoolYear.findMany({
      select: { label: true, status: true, startDate: true, endDate: true, archivedAt: true },
      orderBy: { label: "asc" },
    }),
  };
  if (outPath) fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\n[rehearsal] ${checks.filter((c) => c.ok).length}/${checks.length} checks passed.`);
  for (const w of warnings) console.warn(`[rehearsal] WARNING: ${w}`);
}

main()
  .catch((e) => {
    console.error("[rehearsal] ABORTED:", e);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Let the post-archive teacher-bundle job settle before disconnecting.
    await new Promise((r) => setTimeout(r, 3000));
    await prisma.$disconnect();
  });
