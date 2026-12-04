import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { buildStudentSubjectRows } from "../src/lib/enrollproPublish";
import { evaluatePromotion, finalizeSubjectRows } from "../src/lib/promotion";
import { writeFileSync } from "node:fs";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

const PASSING = 75;

type SubjectRow = {
  code: string;
  name: string;
  T1: number | null;
  T2: number | null;
  T3: number | null;
  final: number | null;
  remarks: string | null;
  status: string;
  isCore: boolean;
  isProgramCore: boolean;
};

type Learner = {
  lrn: string | null;
  name: string;
  gradeLevel: string;
  section: string;
  sectionId: string;
  adviser: string | null;
  program: string;
  storedStatus: string | null;
  computedStatus: string | null;
  generalAverage: number | null;
  failingCount: number;
  failedAreas: string[];
  subjects: SubjectRow[];
  remedial: Array<{ subject: string; originalGrade: number; outcome: string | null; status: string }>;
};

function gradeLabel(gl: string): string {
  return gl.replace("GRADE_", "Grade ");
}

function mdEscape(value: string): string {
  return value.replace(/\|/g, "\\|");
}

function fmt(value: number | null): string {
  return value === null ? "—" : String(value);
}

function promotionLabel(status: string | null): string {
  switch (status) {
    case "PROMOTED":
      return "Promoted";
    case "CONDITIONALLY_PROMOTED":
      return "Conditionally Promoted";
    case "RETAINED":
      return "Retained";
    case "JHS_COMPLETER":
      return "JHS Completer";
    default:
      return status ?? "—";
  }
}

function category(learner: Learner): "ste-probation" | "bec-retained" | "bec-conditional" | "other" {
  if (learner.program === "STE" && learner.failingCount === 1) return "ste-probation";
  if (learner.program === "REGULAR" && learner.failingCount >= 3) return "bec-retained";
  if (learner.program === "REGULAR" && learner.failingCount >= 1 && learner.failingCount <= 2) {
    return "bec-conditional";
  }
  return "other";
}

function categoryTitle(key: ReturnType<typeof category>): string {
  switch (key) {
    case "ste-probation":
      return "STE probation";
    case "bec-retained":
      return "BEC/Regular retained";
    case "bec-conditional":
      return "BEC/Regular conditionally promoted";
    default:
      return "Other failing learner";
  }
}

function expectedAction(key: ReturnType<typeof category>): string {
  switch (key) {
    case "ste-probation":
      return "EnrollPro should apply the STE retention rule (DepEd Order No. 55, s. 2010): the learner missed the STE cut-off, so flag **1-year probation**, then transfer to BEC/Regular. Do not publish as a promoted STE learner.";
    case "bec-retained":
      return "EnrollPro should **retain** the learner in the same grade level (3 or more failing learning areas).";
    case "bec-conditional":
      return "EnrollPro should mark the learner **Conditionally Promoted** (1–2 failing learning areas) and require remedial completion before final promotion.";
    default:
      return "Unexpected category — review the seed.";
  }
}

async function main() {
  const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
  if (!settings?.schoolYearId) throw new Error("No active school year in SystemSettings");
  const sy = await prisma.schoolYear.findUnique({ where: { id: settings.schoolYearId } });
  if (!sy) throw new Error("Active school year row not found");

  const sections = await prisma.section.findMany({
    where: { schoolYear: sy.label },
    include: { adviser: { include: { user: true } } },
    orderBy: [{ gradeLevel: "asc" }, { name: "asc" }],
  });
  const sectionById = new Map(sections.map((s) => [s.id, s]));

  const enrollments = await prisma.enrollment.findMany({
    where: { schoolYear: sy.label, status: "ENROLLED", isArchived: false },
    include: { student: true, remedialClasses: true },
  });

  const classAssignments = await prisma.classAssignment.findMany({
    where: { schoolYear: sy.label },
    include: { subject: true, teacher: { include: { user: true } } },
  });

  const grades = await prisma.grade.findMany({
    where: { classAssignment: { schoolYear: sy.label } },
  });

  const assignmentsBySection = new Map<string, typeof classAssignments>();
  for (const ca of classAssignments) {
    const list = assignmentsBySection.get(ca.sectionId) ?? [];
    list.push(ca);
    assignmentsBySection.set(ca.sectionId, list);
  }

  const gradedAssignmentIdsByStudent = new Map<string, Set<string>>();
  for (const g of grades) {
    const set = gradedAssignmentIdsByStudent.get(g.studentId) ?? new Set<string>();
    set.add(g.classAssignmentId);
    gradedAssignmentIdsByStudent.set(g.studentId, set);
  }

  const publishGrades = grades.map((g) => ({
    id: g.id,
    studentId: g.studentId,
    classAssignmentId: g.classAssignmentId,
    term: g.term,
    quarterlyGrade: g.quarterlyGrade,
    finalizedAt: g.finalizedAt,
    createdAt: g.createdAt,
  }));

  const learners: Learner[] = [];

  for (const enr of enrollments) {
    const section = sectionById.get(enr.sectionId);
    if (!section) continue;

    const publishAssignments = (assignmentsBySection.get(section.id) ?? []).map((ca) => ({
      id: ca.id,
      isActive: ca.isActive,
      createdAt: ca.createdAt,
      teacherName: ca.teacher?.user
        ? `${ca.teacher.user.firstName ?? ""} ${ca.teacher.user.lastName ?? ""}`.trim()
        : "",
      subject: {
        code: ca.subject.code,
        name: ca.subject.name,
        isNonPromotional: ca.subject.isNonPromotional,
        rotationTermGroupId: ca.subject.rotationTermGroupId,
        rotationTermRank: ca.subject.rotationTermRank,
        rotationOutputLabel: ca.subject.rotationOutputLabel,
        isCoreCurriculum: ca.subject.isCoreCurriculum,
        programCodes: ca.subject.programCodes,
      },
    }));

    const rows = finalizeSubjectRows(
      buildStudentSubjectRows({
        assignments: publishAssignments,
        grades: publishGrades,
        studentId: enr.studentId,
        gradedAssignmentIds: gradedAssignmentIdsByStudent.get(enr.studentId) ?? new Set(),
        sectionProgram: section.program,
      }),
    );
    const decision = evaluatePromotion(section.gradeLevel, rows);
    const failed = rows.filter((r) => r.finalRating !== null && r.finalRating < PASSING);

    learners.push({
      lrn: enr.student.lrn,
      name: `${enr.student.lastName}, ${enr.student.firstName}`,
      gradeLevel: section.gradeLevel,
      section: section.name,
      sectionId: section.id,
      adviser: section.adviser?.user
        ? `${section.adviser.user.firstName ?? ""} ${section.adviser.user.lastName ?? ""}`.trim()
        : null,
      program: section.program,
      storedStatus: enr.promotionStatus,
      computedStatus: decision.promotionStatus,
      generalAverage: decision.generalAverage,
      failingCount: decision.failingCount,
      failedAreas: failed.map((r) => `${r.subjectName} (${r.finalRating})`),
      subjects: rows.map((r) => ({
        code: r.subjectCode,
        name: r.subjectName,
        T1: r.T1,
        T2: r.T2,
        T3: r.T3,
        final: r.finalRating,
        remarks: r.remarks,
        status: r.status,
        isCore: r.isCore === true,
        isProgramCore: r.isProgramCore === true,
      })),
      remedial: enr.remedialClasses.map((rc) => ({
        subject: rc.subjectName,
        originalGrade: rc.originalGrade,
        outcome: rc.outcome,
        status: rc.status,
      })),
    });
  }

  const specials = learners
    .filter((l) => l.failingCount > 0)
    .sort((a, b) =>
      `${a.gradeLevel}${a.section}${a.name}`.localeCompare(`${b.gradeLevel}${b.section}${b.name}`),
    );
  const groups = new Map<string, Learner[]>();
  for (const l of specials) {
    const key = category(l);
    const list = groups.get(key) ?? [];
    list.push(l);
    groups.set(key, list);
  }

  const now = new Date().toISOString().slice(0, 10);
  const lines: string[] = [];

  lines.push(`# SMART → EnrollPro — Seeded Test Cases (SY ${sy.label})`);
  lines.push("");
  lines.push(`Generated from SMART on ${now}. Grading mode: **${sy.gradingMode}**.`);
  lines.push("");
  lines.push("## Purpose");
  lines.push("");
  lines.push(
    "These are the intentional failing learners produced by the admin **EnrollPro cases** seed profile " +
      "(one STE probation, one BEC/Regular retained, and one BEC/Regular conditionally promoted learner per " +
      "grade level in Grades 7–9). Use them to verify EnrollPro's program-retention, probation, and promotion rules.",
  );
  lines.push("");
  lines.push("## How EnrollPro should read the data");
  lines.push("");
  lines.push("```http");
  lines.push(
    `POST {SMART_BASE_URL}/api/integration/smart/sections/{sectionId}/sync-grades?schoolYear=${sy.label}`,
  );
  lines.push("x-enrollpro-api-key: <shared service key>");
  lines.push("```");
  lines.push("");
  lines.push("- Only `FINALIZED` grades are returned.");
  lines.push("- `sectionId` accepts the SMART section ID listed below or the section name (case-insensitive).");
  lines.push("- `finalRating` = rounded average of the available T1/T2/T3 values.");
  lines.push("- Rotation strands are merged into one learning area (e.g. Science), so one merged row = one failure.");
  lines.push("- Remedial records are SMART-local and are **not** part of this payload. Judge from the grades.");
  lines.push("- `promotionStatus` in the payload is computed from the grades by SMART's DO 13 matrix, not read from a stored flag.");
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  const countOf = (key: ReturnType<typeof category>) => groups.get(key)?.length ?? 0;
  const expectedCounts = {
    "ste-probation": 3,
    "bec-retained": 3,
    "bec-conditional": 3,
    other: 0,
  } as const;
  lines.push("| Case | Expected | Found | Grades |");
  lines.push("|---|---:|---:|---|");
  lines.push(`| STE probation | 3 | ${countOf("ste-probation")} | 1 failing learning area each |`);
  lines.push(`| BEC/Regular retained | 3 | ${countOf("bec-retained")} | 4 failing learning areas each |`);
  lines.push(`| BEC/Regular conditionally promoted | 3 | ${countOf("bec-conditional")} | 1–2 failing learning areas each |`);
  lines.push(`| Everyone else | — | ${learners.length - specials.length} | No failing learning area |`);
  lines.push("");
  const seedOk =
    countOf("ste-probation") === expectedCounts["ste-probation"] &&
    countOf("bec-retained") === expectedCounts["bec-retained"] &&
    countOf("bec-conditional") === expectedCounts["bec-conditional"] &&
    countOf("other") === 0;
  lines.push(`**Seed check:** ${seedOk ? "PASS — the seeded data matches the intended profile." : "FAIL — re-seed with the corrected script before sending this file."}`);
  lines.push("");

  for (const key of ["ste-probation", "bec-retained", "bec-conditional", "other"] as const) {
    const list = groups.get(key);
    if (!list || list.length === 0) continue;

    lines.push(`## ${categoryTitle(key)}`);
    lines.push("");
    for (const l of list) {
      lines.push(`### ${gradeLabel(l.gradeLevel)} — ${l.section} — ${l.name}`);
      lines.push("");
      lines.push(`- **LRN:** ${l.lrn ?? "—"}`);
      lines.push(`- **Section ID:** \`${l.sectionId}\``);
      lines.push(`- **Section:** ${l.section} (${l.program})`);
      lines.push(`- **Adviser:** ${l.adviser ?? "—"}`);
      lines.push(`- **Payload promotionStatus (computed from grades):** ${promotionLabel(l.computedStatus)}`);
      lines.push(`- **SMART stored EOSY status (after remedial auto-completion):** ${promotionLabel(l.storedStatus)}`);
      lines.push(`- **General average:** ${l.generalAverage ?? "—"}`);
      lines.push(`- **Failing learning areas (${l.failingCount}):** ${l.failedAreas.join("; ")}`);
      lines.push("");
      lines.push("| Learning area | T1 | T2 | T3 | Final | Remarks | Core | Program-core |");
      lines.push("|---|---:|---:|---:|---:|---|---|---|");
      for (const s of l.subjects) {
        lines.push(
          `| ${mdEscape(s.name)} (\`${mdEscape(s.code)}\`) | ${fmt(s.T1)} | ${fmt(s.T2)} | ${fmt(s.T3)} | ` +
            `${fmt(s.final)} | ${s.remarks ?? "—"} | ${s.isCore ? "yes" : "no"} | ${s.isProgramCore ? "yes" : "no"} |`,
        );
      }
      lines.push("");
      if (l.remedial.length > 0) {
        lines.push(
          `SMART remedial tracker: ${l.remedial
            .map((r) => `${r.subject} (orig ${r.originalGrade}, ${r.outcome ?? "—"}, ${r.status})`)
            .join("; ")}. Not sent to EnrollPro.`,
        );
        lines.push("");
      }
      lines.push(`**Expected EnrollPro action:** ${expectedAction(key)}`);
      lines.push("");
    }
  }

  lines.push("## Verification checklist");
  lines.push("");
  lines.push("- [ ] All nine learners appear with the expected `promotionStatus`.");
  lines.push("- [ ] Each learner has exactly the failing learning areas listed (no extra failures).");
  lines.push("- [ ] `finalRating` matches the rounded average of T1–T3 for every subject.");
  lines.push("- [ ] Rotation strands (Science/TLE) appear as a single merged row.");
  lines.push("- [ ] STE learners have `isProgramCore = true` on STE specialized subjects plus Science, Mathematics, and English.");
  lines.push("- [ ] No learner outside the list has a failing final rating.");
  lines.push("- [ ] Every subject row is `GRADED` (three terms present).");
  lines.push("- [ ] EnrollPro applies 1-year probation to the three STE learners (DO 55 s. 2010).");
  lines.push("- [ ] EnrollPro retains the three BEC learners with 4 failing learning areas.");
  lines.push("- [ ] EnrollPro marks the three BEC learners with 1–2 failing learning areas as Conditionally Promoted.");
  lines.push("");
  lines.push("## Notes");
  lines.push("");
  lines.push(
    "- The seed clears and rewrites all grades for the active school year before seeding. Re-running it is safe for the demo.",
  );
  lines.push(
    "- After EOSY, SMART's own remedial tracker is auto-completed so the rollover guard stays clear. The published grades still show the original failing final ratings, which is what EnrollPro must use.",
  );
  lines.push(
    "- `Stored EOSY status` may read `PROMOTED` for a conditionally promoted learner whose remedial row was completed; the payload's computed `promotionStatus` remains `Conditionally Promoted`.",
  );
  lines.push("");

  const outIndex = process.argv.indexOf("--out");
  const outPath =
    outIndex >= 0 && process.argv[outIndex + 1]
      ? process.argv[outIndex + 1]
      : `../docs/ENROLLPRO_TEST_CASES_${sy.label}.md`;
  writeFileSync(outPath, lines.join("\n"), "utf8");
  console.log(`Wrote ${outPath}`);
  console.log(
    `Summary: ${specials.length} failing learners — ` +
      `STE probation ${groups.get("ste-probation")?.length ?? 0}, ` +
      `BEC retained ${groups.get("bec-retained")?.length ?? 0}, ` +
      `BEC conditional ${groups.get("bec-conditional")?.length ?? 0}, ` +
      `other ${groups.get("other")?.length ?? 0}`,
  );
}

main()
  .then(async () => {
    await prisma.$disconnect();
    process.exit(0);
  })
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
