import { Router, Request, Response } from "express";
import { AuditAction, AuditSeverity, GradeLevel, Term } from "@prisma/client";
import { authenticateToken, AuthRequest } from "../../middleware/auth";
import { prisma } from "../../lib/prisma";
import { triggerImmediateSync, getUnifiedSyncStatus } from "../../lib/syncCoordinator";
import {
  getAllIntegrationV1Sections,
  getIntegrationV1LearnersPage,
  resolveEnrollProSchoolYear,
} from "../../lib/enrollproClient";
import { getActiveSchoolYearLabel, getActiveSchoolYear } from "../../lib/schoolYearResolver";
import { logger } from "../../lib/logger";
import { isExternalDown } from "../../lib/externalState";
import { createAuditLog } from "../../lib/audit";
import { maskId } from "../../lib/redact";
import { withSectionLock } from "../../lib/sectionLock";
import { validate } from "../../middleware/validate";
import { enrollmentStatusSchema, finalizeGradesSchema } from "../../schemas/registrar";
import { listUnfinalizedSections, canonicalSubjectKey, PASSING_GRADE } from "../../lib/promotion";
import { isBlockingDraftGrade } from "../../lib/rotationMetadata";
import { findSnapshotGapSections } from "../../lib/rollover";
import { getRemedialRolloverBlock } from "../../lib/remedial";
import {
  resolveCurrentSchoolYearLabel,
  getSyncFreshness,
  normalizeGradeLevel,
  normalizeSex,
  normalizeDisplaySex,
  studentsByGrace,
} from "./helpers";
import { getSectionRosterWithStatus, getCachedLearnersPage, getCachedIntegrationV1Sections } from "../../lib/syncCache";
import { normalizeProgramCode } from "../../lib/programCode";
import { classifyEpRow, classifyEpStatus, isEpTerminalStatus } from "../../lib/enrollproLifecycleStatus";
import { sectionDisplayName } from "../../lib/sectionVisibility";

// ── Archived school-year learners (Former Students) ─────────────────────────
// A learner transferred out at the end of a previous year, and not re-enrolled,
// only exists in that year's scoped EnrollPro learners feed. Fetching it on every
// alumni request is too expensive (the page also requests per-status counts), so
// the raw rows are memoised and the concurrent requests share one in-flight pull.
const ARCHIVED_LEARNER_CACHE_TTL_MS = 10 * 60 * 1000;
let archivedLearnerCache: { fetchedAt: number; rows: any[] } = { fetchedAt: 0, rows: [] };
let archivedLearnerPending: Promise<any[]> | null = null;

/** Test hook: clear the archived-year learner cache. */
export function clearArchivedLearnerCache(): void {
  archivedLearnerCache = { fetchedAt: 0, rows: [] };
  archivedLearnerPending = null;
}

async function getArchivedSchoolYearLearners(activeSchoolYearLabel: string): Promise<any[]> {
  if (Date.now() - archivedLearnerCache.fetchedAt < ARCHIVED_LEARNER_CACHE_TTL_MS) {
    return archivedLearnerCache.rows;
  }
  if (archivedLearnerPending) return archivedLearnerPending;

  archivedLearnerPending = (async () => {
    let rows: any[] = [];
    try {
      const years = await prisma.schoolYear.findMany({
        where: { externalId: { not: null } },
        select: { label: true, externalId: true },
      });
      const targets = years.filter(
        (year) => year.label !== activeSchoolYearLabel && Number(year.externalId) > 0,
      );
      const pages = await Promise.allSettled(
        targets.map(async (year) => {
          const yearRows: any[] = [];
          let page = 1;
          while (page <= 20) {
            const res = await getCachedLearnersPage(Number(year.externalId), page, 200);
            const data = res.data ?? [];
            yearRows.push(...data);
            const totalPages = Number(res.meta?.totalPages ?? 1);
            if (data.length === 0 || page >= totalPages) break;
            page++;
          }
          return yearRows;
        }),
      );
      for (const result of pages) {
        if (result.status === "fulfilled") rows.push(...result.value);
        else logger.warn(`[Alumni] Archived learners feed failed (non-fatal): ${result.reason?.message ?? result.reason}`);
      }
      archivedLearnerCache = { fetchedAt: Date.now(), rows };
    } catch (err: any) {
      // Do not cache a failure for the full TTL.
      logger.warn(`[Alumni] Archived school-year fetch failed (non-fatal): ${err.message}`);
      rows = [];
    }
    return rows;
  })().finally(() => {
    archivedLearnerPending = null;
  });

  return archivedLearnerPending;
}

export default function registerMainRoutes(router: Router): void {

// Get registrar dashboard stats
router.get("/dashboard", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const currentSchoolYear = await resolveCurrentSchoolYearLabel();
    const syncStatus = getUnifiedSyncStatus();
    const syncFreshness = getSyncFreshness(syncStatus.lastSyncAt);

    if (syncFreshness.status === "stale" && syncFreshness.lastSyncedAt && !syncStatus.running && !syncStatus.circuitBreaker.open) {
      triggerImmediateSync("registrar_page_load");
    }

    // Get all sections for current school year (local fallback)
    const sections = await prisma.section.findMany({
      where: { schoolYear: currentSchoolYear, isPlaceholder: false },
      include: {
        _count: {
          select: { 
            enrollments: {
              where: { status: "ENROLLED", isArchived: false }
            }
          }
        },
        adviser: {
          include: {
            user: true
          }
        }
      }
    });

    // Local fallback metrics from SMART DB (deduped by student).
    const localEnrolledStudents = await prisma.enrollment.findMany({
      where: { 
        schoolYear: currentSchoolYear,
        status: "ENROLLED",
        isArchived: false,
      },
      distinct: ["studentId"],
      select: {
        studentId: true,
        student: { select: { gender: true, birthDate: true, lrn: true } },
      },
    });
    const localTotalStudents = localEnrolledStudents.length;

    // Preferred real-time metric from EnrollPro integration feed.
    let totalStudents = localTotalStudents;
    let totalSections = sections.length;
    let sectionSummary = sections.map(section => ({
      id: section.id,
      name: section.name,
      gradeLevel: section.gradeLevel,
      program: section.program,
      studentCount: section._count.enrollments,
      adviser: section.adviser ? `${section.adviser.user.firstName} ${section.adviser.user.lastName}` : null
    }));
    let maleCount = localEnrolledStudents.filter((row) => normalizeSex(row.student.gender) === "male").length;
    let femaleCount = localEnrolledStudents.filter((row) => normalizeSex(row.student.gender) === "female").length;
    const gradeStats: Record<string, number> = {
      GRADE_7: 0,
      GRADE_8: 0,
      GRADE_9: 0,
      GRADE_10: 0,
    };
    let totalStudentsSource: "enrollpro-realtime" | "smart-db-fallback" = "smart-db-fallback";

    // Compute local grade stats from section enrollments as fallback.
    const studentsByGrade = await prisma.enrollment.groupBy({
      by: ['sectionId'],
      where: {
        schoolYear: currentSchoolYear,
        status: "ENROLLED",
        isArchived: false,
      },
      _count: true
    });
    const sectionMap = new Map(sections.map(s => [s.id, s.gradeLevel]));
    studentsByGrace(studentsByGrade, sectionMap, gradeStats);

    try {
      // Two lightweight requests in parallel:
      // 1. learnersPage(limit=1)  → meta.total for accurate student count (no full fetch)
      // 2. getAllIntegrationV1Sections → paginated until ALL sections are returned (fixes 50-section cap)
      const resolvedSchoolYear = await resolveEnrollProSchoolYear(currentSchoolYear);
      const [learnersPage, epSections] = await Promise.all([
        getIntegrationV1LearnersPage(resolvedSchoolYear.id, 1, 1),
        getAllIntegrationV1Sections(resolvedSchoolYear.id),
      ]);

      const metaTotal = Number(learnersPage.meta?.total ?? NaN);
      if (Number.isFinite(metaTotal) && metaTotal >= 0) {
        totalStudents = metaTotal;
        totalStudentsSource = "enrollpro-realtime";
      }

      // Use full section list from EnrollPro (all pages)
      totalSections = epSections.length;
      sectionSummary = epSections.map((section: any) => ({
        id: String(section?.id ?? ''),
        name: String(section?.name ?? ''),
        gradeLevel: normalizeGradeLevel(section?.gradeLevel?.name) ?? "GRADE_7",
        program: normalizeProgramCode(section?.programType),
        studentCount: Number(section?.enrolledCount ?? 0),
        adviser: section?.advisingTeacher
          ? (
              `${String(section.advisingTeacher.firstName ?? '')} ${String(section.advisingTeacher.lastName ?? '')}`.trim() ||
              String(section.advisingTeacher.name ?? '').trim() ||
              null
            )
          : null,
      }));

      logger.info(`[RegistrarDashboard] EnrollPro: ${totalStudents} students, ${totalSections} sections (all pages fetched)`);

      // Live gender breakdown from EnrollPro learners (page 1 up to 500; fetch more if needed)
      try {
        if (isExternalDown('enrollpro')) {
          throw new Error('EnrollPro is marked unreachable — skipping live gender breakdown (DB fallback)');
        }
        const genderPage1 = await getCachedLearnersPage(resolvedSchoolYear.id, 1, 500);
        const allLearnerRows: any[] = [...(genderPage1.data ?? [])];
        const genderTotalPages = Number(genderPage1.meta?.totalPages ?? 1);
        for (let p = 2; p <= genderTotalPages; p++) {
          const pg = await getCachedLearnersPage(resolvedSchoolYear.id, p, 500);
          allLearnerRows.push(...(pg.data ?? []));
        }
        maleCount = allLearnerRows.filter((r: any) => {
          const s = r.learner?.sex ?? r.learner?.gender ?? r.sex ?? r.gender;
          return normalizeSex(s) === "male";
        }).length;
        femaleCount = allLearnerRows.filter((r: any) => {
          const s = r.learner?.sex ?? r.learner?.gender ?? r.sex ?? r.gender;
          return normalizeSex(s) === "female";
        }).length;
        // Recompute grade distribution from the officially-enrolled learner feed.
        // Do NOT use section.enrolledCount: after rollover it still counts
        // not-yet-enrolled roster rows (pending next-year applications), which
        // produces phantom grade counts while the learner feed total is 0.
        Object.keys(gradeStats).forEach(k => { gradeStats[k] = 0; });
        allLearnerRows.forEach((row: any) => {
          const gl = normalizeGradeLevel(
            row?.gradeLevel?.name ?? row?.gradeLevelName ?? row?.learner?.gradeLevel,
          );
          if (gl && gradeStats[gl] !== undefined) {
            gradeStats[gl] += 1;
          }
        });
      } catch (genderErr) {
        logger.warn("[RegistrarDashboard] Gender count fallback to local DB:", (genderErr as Error).message);
      }
    } catch (error) {
      logger.warn("[RegistrarDashboard] Falling back to SMART DB metrics:", (error as Error).message);
    }

    const missingBirthDate = localEnrolledStudents.filter((row) => !row.student.birthDate).length;
    const missingLrn = localEnrolledStudents.filter((row) => !row.student.lrn || String(row.student.lrn).trim().length === 0).length;

    // Enrollment status breakdown for current school year
    const enrollmentStatusCounts = await prisma.enrollment.groupBy({
      by: ['status'],
      where: { schoolYear: currentSchoolYear, isArchived: false },
      _count: true,
    });
    const statusMap = new Map(enrollmentStatusCounts.map((row) => [row.status, row._count]));
    const activeStudents = statusMap.get("ENROLLED") ?? 0;
    const droppedStudents = statusMap.get("DROPPED") ?? 0;
    const transferredStudents = statusMap.get("TRANSFERRED") ?? 0;
    const pendingStudents = statusMap.get("PENDING") ?? 0;

    // Transferee counts for the current SY (transferInDate != null = transferee marker)
    const transfereeEnrollments = await prisma.enrollment.findMany({
      where: {
        schoolYear: currentSchoolYear,
        status: "ENROLLED",
        transferInDate: { not: null },
        isArchived: false,
      },
      include: { student: { select: { birthDate: true, gender: true, previousSchool: true, transferCertNo: true } } },
    });
    const transfereeStudents = transfereeEnrollments.length;
    const incompleteTransferees = transfereeEnrollments.filter(
      (e) => !e.student.birthDate || !e.student.gender || !e.student.previousSchool || !e.student.transferCertNo
    ).length;

    // Real series for the KPI cards (replaces the client-side fabricated sparklines).
    // 1) Active enrollment per school year — the "Active Students" trend.
    const enrollmentTrendRows = await prisma.enrollment.groupBy({
      by: ['schoolYear'],
      where: { status: 'ENROLLED' },
      _count: true,
      orderBy: { schoolYear: 'asc' },
    });
    const enrollmentTrend = enrollmentTrendRows
      .map((row) => ({ label: row.schoolYear, count: row._count }))
      .slice(-6);

    // 2) Transferee arrivals bucketed by week — discrete events, so bars.
    const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const weekBuckets = new Map<string, { start: Date; count: number }>();
    for (const e of transfereeEnrollments) {
      if (!e.transferInDate) continue;
      const start = new Date(e.transferInDate);
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - start.getDay());
      const key = start.toISOString().slice(0, 10);
      const bucket = weekBuckets.get(key) ?? { start, count: 0 };
      bucket.count += 1;
      weekBuckets.set(key, bucket);
    }
    const transfereeWeekly = Array.from(weekBuckets.values())
      .sort((a, b) => a.start.getTime() - b.start.getTime())
      .slice(-12)
      .map((b) => ({ label: `${MONTH_ABBR[b.start.getMonth()]} ${b.start.getDate()}`, count: b.count }));

    // Grade performance stats: average grade and passing rate per section (current term)
    // "Failing" follows DepEd promotion rules — a learner fails when a subject
    // grade is below PASSING_GRADE, not when their term average is. A retained
    // learner averaging ≥75 can still have 3–4 failing subjects, so an average
    // check reports 100% passing while retention counts disagree.
    // Counting mirrors lib/promotion.ts: ONE row per subject — non-promotional
    // and homeroom (HG*) subjects excluded, rotation groups (e.g. Science/TLE
    // components rotating per term) collapse to the component matching the
    // current term, and duplicate class assignments never count twice.
    let gradePerformance: {
      term: string;
      overallPassingRate: number;
      overallAvgGrade: number;
      totalGraded: number;
      totalPassing: number;
      totalFailing: number;
      failingStudents: Array<{
        studentName: string;
        sectionName: string;
        gradeLevel: string;
        average: number;
        failingSubjects: number;
        totalSubjects: number;
      }>;
      bySection: Array<{
        sectionId: string;
        sectionName: string;
        gradeLevel: string;
        avgGrade: number | null;
        passingRate: number;
        totalStudents: number;
        failingCount: number;
        failingStudents: Array<{ studentName: string; average: number; failingSubjects: number; totalSubjects: number }>;
      }>;
    } = { term: "", overallPassingRate: 0, overallAvgGrade: 0, totalGraded: 0, totalPassing: 0, totalFailing: 0, failingStudents: [], bySection: [] };

    try {
      const settingsRow = await prisma.systemSettings.findUnique({ where: { id: "main" } });
      const currentTerm = (settingsRow?.currentTerm ?? "T1") as Term;

      const gradedEnrollments = await prisma.grade.findMany({
        where: {
          classAssignment: {
            section: { schoolYear: currentSchoolYear },
          },
          term: currentTerm,
          quarterlyGrade: { not: null },
          isArchived: false,
        },
        select: {
          quarterlyGrade: true,
          studentId: true,
          student: { select: { firstName: true, lastName: true } },
          classAssignment: {
            select: {
              sectionId: true,
              section: { select: { id: true, name: true, gradeLevel: true } },
              subject: {
                select: {
                  code: true,
                  name: true,
                  isNonPromotional: true,
                  rotationTermGroupId: true,
                  rotationTermRank: true,
                },
              },
            },
          },
        },
      });

      // Group grades by section, then by student. Each student keeps ONE grade
      // per subject, matching the promotion engine (lib/promotion.ts).
      const sectionStudentSubjects = new Map<string, {
        sectionName: string;
        gradeLevel: string;
        studentSubjects: Map<string, { subjectGrades: Map<string, number>; firstName: string; lastName: string }>;
      }>();

      // T1 → 1, T2 → 2, T3 → 3; rotation groups contribute only the component
      // whose rotationTermRank matches the current term.
      const termRank = Number(currentTerm.replace("T", ""));

      for (const rec of gradedEnrollments) {
        const subject = rec.classAssignment.subject;
        // Mirror the EOSY/promotion engine: non-promotional and homeroom (HG*)
        // subjects never count toward failing-subject totals.
        if (subject.isNonPromotional) continue;
        if ((subject.code ?? "").toUpperCase().startsWith("HG")) continue;

        // Rotation groups collapse to one subject per term (mergeRotationSubjects).
        const subjectKey = subject.rotationTermGroupId
          ? subject.rotationTermRank === termRank
            ? `rotation:${subject.rotationTermGroupId}`
            : null
          : canonicalSubjectKey(subject.code, subject.name);
        if (!subjectKey) continue;

        const secId = rec.classAssignment.sectionId;
        if (!sectionStudentSubjects.has(secId)) {
          sectionStudentSubjects.set(secId, {
            sectionName: rec.classAssignment.section.name,
            gradeLevel: rec.classAssignment.section.gradeLevel,
            studentSubjects: new Map(),
          });
        }
        const section = sectionStudentSubjects.get(secId)!;
        let student = section.studentSubjects.get(rec.studentId);
        if (!student) {
          student = {
            subjectGrades: new Map(),
            firstName: rec.student.firstName,
            lastName: rec.student.lastName,
          };
          section.studentSubjects.set(rec.studentId, student);
        }
        // One row per subject — a subject with duplicate class assignments
        // must not count twice (lib/promotion.ts takes the first non-null).
        if (!student.subjectGrades.has(subjectKey)) {
          student.subjectGrades.set(subjectKey, rec.quarterlyGrade!);
        }
      }

      // Compute per-student averages and section stats
      const allFailingStudents: Array<{
        studentName: string;
        sectionName: string;
        gradeLevel: string;
        average: number;
        failingSubjects: number;
        totalSubjects: number;
      }> = [];

      const bySection = Array.from(sectionStudentSubjects.entries()).map(([secId, data]) => {
        const studentAverages: number[] = [];
        let failingStudents = 0;
        const sectionFailingList: Array<{ studentName: string; average: number; failingSubjects: number; totalSubjects: number }> = [];

        for (const [, studentData] of data.studentSubjects) {
          const grades = Array.from(studentData.subjectGrades.values());
          const avg = Math.round(grades.reduce((s, g) => s + g, 0) / grades.length);
          const failingSubjects = grades.filter((g) => g < PASSING_GRADE).length;
          studentAverages.push(avg);
          if (failingSubjects > 0) {
            failingStudents++;
            const name = `${studentData.lastName}, ${studentData.firstName}`;
            sectionFailingList.push({ studentName: name, average: avg, failingSubjects, totalSubjects: grades.length });
            allFailingStudents.push({
              studentName: name,
              sectionName: data.sectionName,
              gradeLevel: data.gradeLevel,
              average: avg,
              failingSubjects,
              totalSubjects: grades.length,
            });
          }
        }

        const totalStudents = studentAverages.length;
        const passingStudents = totalStudents - failingStudents;
        const avgGrade = totalStudents > 0
          ? Math.round(studentAverages.reduce((s, g) => s + g, 0) / totalStudents)
          : null;

        return {
          sectionId: secId,
          sectionName: data.sectionName,
          gradeLevel: data.gradeLevel,
          avgGrade,
          passingRate: totalStudents > 0 ? Math.round((passingStudents / totalStudents) * 100) : 0,
          totalStudents,
          failingCount: failingStudents,
          failingStudents: sectionFailingList.sort((a, b) => b.failingSubjects - a.failingSubjects || a.studentName.localeCompare(b.studentName)),
        };
      }).sort((a, b) => a.sectionName.localeCompare(b.sectionName));

      // Overall stats: unique students across all sections. A learner is failing
      // when any subject grade is below PASSING_GRADE (matches promotion rules).
      const gradedStudents = Array.from(sectionStudentSubjects.values()).flatMap((data) =>
        Array.from(data.studentSubjects.values()).map((studentData) => {
          const grades = Array.from(studentData.subjectGrades.values());
          return {
            average: Math.round(grades.reduce((s, g) => s + g, 0) / grades.length),
            failingSubjects: grades.filter((g) => g < PASSING_GRADE).length,
          };
        })
      );
      const totalGraded = gradedStudents.length;
      const totalPassing = gradedStudents.filter((s) => s.failingSubjects === 0).length;
      const totalFailing = totalGraded - totalPassing;

      gradePerformance = {
        term: currentTerm,
        overallPassingRate: totalGraded > 0 ? Math.round((totalPassing / totalGraded) * 100) : 0,
        overallAvgGrade: totalGraded > 0 ? Math.round(gradedStudents.reduce((s, st) => s + st.average, 0) / totalGraded) : 0,
        totalGraded,
        totalPassing,
        totalFailing,
        failingStudents: allFailingStudents.sort((a, b) => b.failingSubjects - a.failingSubjects || a.studentName.localeCompare(b.studentName)),
        bySection,
      };
    } catch (gradeErr) {
      logger.warn("[RegistrarDashboard] Grade performance query failed:", (gradeErr as Error).message);
    }

    res.json({
      currentSchoolYear,
      stats: {
        totalStudents,
        totalStudentsSource,
        localTotalStudents,
        totalSections,
        maleCount,
        femaleCount,
        gradeStats,
        activeStudents,
        droppedStudents,
        transferredStudents,
        pendingStudents,
        transfereeStudents,
        incompleteTransferees,
      },
      sections: sectionSummary,
      enrollmentTrend,
      transfereeWeekly,
      sync: {
        running: syncStatus.running,
        ...syncFreshness,
        partial: syncStatus.lastResult?.partial ?? false,
        partialReason: syncStatus.lastResult?.partialReason ?? null,
      },
      dataCompleteness: {
        missingBirthDate,
        missingLrn,
        totalIssues: missingBirthDate + missingLrn,
      },
      gradePerformance,
    });
  } catch (error) {
    logger.error("Error fetching registrar dashboard:", error);
    res.status(500).json({ message: "Failed to fetch dashboard data" });
  }
});

// Get rollover/archive readiness for the previous school year (Registrar view)
router.get("/rollover-status", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const currentSY = await getActiveSchoolYear();
    const years = await prisma.schoolYear.findMany({ orderBy: { label: "desc" } });
    const previousYear = years.find((y) => y.id !== currentSY.id && y.status !== "ARCHIVED");

    let unfinalized: any[] = [];
    let snapshotGaps: any[] = [];
    let remedialBlock = { blocked: false, count: 0, students: [] as any[] };
    if (previousYear) {
      const [unfinalizedRes, gapsRes, remedialRes] = await Promise.all([
        listUnfinalizedSections(previousYear.label),
        findSnapshotGapSections(previousYear.label),
        getRemedialRolloverBlock(previousYear.label),
      ]);
      unfinalized = unfinalizedRes;
      snapshotGaps = gapsRes;
      remedialBlock = remedialRes;
    }

    res.json({
      currentSY: { id: currentSY.id, label: currentSY.label, status: currentSY.status },
      previousYear: previousYear
        ? { id: previousYear.id, label: previousYear.label, status: previousYear.status }
        : null,
      unfinalizedCount: unfinalized.length,
      unfinalizedSections: unfinalized.map((s) => ({
        sectionId: s.sectionId,
        sectionName: s.sectionName,
        gradeLevel: s.gradeLevel,
        draftBlockerCount: s.draftBlockerCount,
      })),
      snapshotGapCount: snapshotGaps.length,
      snapshotGapSections: snapshotGaps,
      remedialBlockCount: remedialBlock.count,
      remedialBlockStudents: remedialBlock.students,
      canArchive:
        unfinalized.length === 0 &&
        snapshotGaps.length === 0 &&
        remedialBlock.count === 0 &&
        !!previousYear,
    });
  } catch (error) {
    logger.error("Error fetching rollover status:", error);
    res.status(500).json({ message: "Failed to fetch rollover status" });
  }
});

// Get registrar sync freshness and status badge info.
router.get("/sync/status", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const syncStatus = getUnifiedSyncStatus();
    res.json({
      running: syncStatus.running,
      ...getSyncFreshness(syncStatus.lastSyncAt),
      cycleCount: syncStatus.cycleCount,
      lastResult: syncStatus.lastResult,
    });
  } catch (error) {
    logger.error("Error fetching registrar sync status:", error);
    res.status(500).json({ message: "Failed to fetch sync status" });
  }
});

// Trigger force sync for registrar workflows (fire-and-forget).
router.post("/sync/run", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    triggerImmediateSync("registrar_manual");
    const syncStatus = getUnifiedSyncStatus();

    res.json({
      message: "Sync queued",
      running: syncStatus.running,
      ...getSyncFreshness(syncStatus.lastSyncAt),
    });
  } catch (error) {
    logger.error("Error triggering registrar sync:", error);
    res.status(500).json({ message: "Failed to trigger sync" });
  }
});

// Get available school years
router.get("/school-years", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    // Get unique school years from sections
    const sections = await prisma.section.findMany({
      select: { schoolYear: true },
      distinct: ['schoolYear'],
      orderBy: { schoolYear: 'desc' }
    });

    const schoolYears = sections.map(s => s.schoolYear);

    // DB-only: this endpoint must stay fast. The active year is already synced
    // into the DB on every EnrollPro sync, so a live EnrollPro lookup here only
    // adds seconds of latency (and times out on slow/offline networks).
    const allYears = new Set(schoolYears);

    let activeSchoolYear: string | null = null;
    try {
      activeSchoolYear = await getActiveSchoolYearLabel();
    } catch {
      // ignore — fallback to null
    }
    if (activeSchoolYear) allYears.add(activeSchoolYear);

    res.json({
      schoolYears: Array.from(allYears).sort().reverse(),
      activeSchoolYear,
    });
  } catch (error) {
    logger.error("Error fetching school years:", error);
    res.status(500).json({ message: "Failed to fetch school years" });
  }
});

// Get students by school year
router.get("/students", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const { schoolYear, gradeLevel, sectionId, search, includeInactive } = req.query;
    const currentSchoolYear = (schoolYear as string) || await resolveCurrentSchoolYearLabel();
    const includeInactiveStudents =
      includeInactive === "1" || includeInactive === "true";

    // Trigger sync if stale, similar to dashboard
    const syncStatus = getUnifiedSyncStatus();
    const syncFreshness = getSyncFreshness(syncStatus.lastSyncAt);
    if (syncFreshness.status === "stale" && syncFreshness.lastSyncedAt && !syncStatus.running && !syncStatus.circuitBreaker.open) {
      logger.info(`[RegistrarStudents] Data is stale (${syncFreshness.minutesSinceLastSync}m), triggering background sync...`);
      triggerImmediateSync("registrar_students_load");
    }

    // Build where clause for enrollments. Default stays ENROLLED-only so every
    // existing caller (Student Records, SF1/SF5 pickers) is unchanged. The
    // SF9/SF10 picker opts in with includeInactive=1 to print former learners.
    const enrollmentWhere: any = {
      schoolYear: currentSchoolYear,
      ...(includeInactiveStudents
        ? { status: { in: ["ENROLLED", "DROPPED", "TRANSFERRED"] } }
        : { status: "ENROLLED" }),
    };

    if (sectionId && sectionId !== "all") {
      enrollmentWhere.sectionId = sectionId;
    }

    // Get enrollments with student and section data
    const enrollments = await prisma.enrollment.findMany({
      where: enrollmentWhere,
      include: {
        student: true,
        section: {
          include: {
            adviser: {
              include: { user: true }
            }
          }
        }
      },
      orderBy: [
        { student: { lastName: 'asc' } },
        { student: { firstName: 'asc' } }
      ]
    });

    // Filter by grade level if specified
    let filteredEnrollments = enrollments;
    if (gradeLevel && gradeLevel !== "all") {
      filteredEnrollments = enrollments.filter(e => e.section.gradeLevel === gradeLevel);
    }

    // Filter by search query
    if (search) {
      const searchLower = (search as string).toLowerCase();
      filteredEnrollments = filteredEnrollments.filter(e => {
        const fullName = `${e.student.lastName} ${e.student.firstName} ${e.student.middleName || ""}`.toLowerCase();
        return fullName.includes(searchLower) || e.student.lrn.includes(searchLower);
      });
    }

    // Deduplicate by studentId to prevent overcounting if stale enrollments exist.
    // When inactive rows are included, an ENROLLED row always wins over a
    // DROPPED/TRANSFERRED row from the same school year (section move).
    const uniqueEnrollmentsMap = new Map<string, typeof filteredEnrollments[0]>();
    for (const e of filteredEnrollments) {
      const existing = uniqueEnrollmentsMap.get(e.studentId);
      if (!existing) {
        uniqueEnrollmentsMap.set(e.studentId, e);
      } else if (existing.status !== "ENROLLED" && e.status === "ENROLLED") {
        uniqueEnrollmentsMap.set(e.studentId, e);
      }
    }
    const uniqueFilteredEnrollments = Array.from(uniqueEnrollmentsMap.values());

    // Transform data
    const students = uniqueFilteredEnrollments.map(e => ({
      id: e.student.id,
      enrollmentId: e.id,
      lrn: e.student.lrn,
      firstName: e.student.firstName,
      middleName: e.student.middleName,
      lastName: e.student.lastName,
      suffix: e.student.suffix,
      gender: normalizeDisplaySex(e.student.gender),
      birthDate: e.student.birthDate,
      address: e.student.address,
      guardianName: e.student.guardianName,
      guardianContact: e.student.guardianContact,
      gradeLevel: e.section.gradeLevel,
      sectionId: e.section.id,
      sectionName: e.section.name,
      program: e.section.program,
      schoolYear: e.schoolYear,
      status: e.status,
      dropOutDate: e.dropOutDate,
      dropOutReason: e.dropOutReason,
      exitReason: e.exitReason,
      exitEffectiveDate: e.exitEffectiveDate,
      transferOutDate: e.transferOutDate,
      transferInDate: e.transferInDate,
      adviser: e.section.adviser ? `${e.section.adviser.user.firstName} ${e.section.adviser.user.lastName}` : null
    }));

    // Get sections for filter
    const sections = await prisma.section.findMany({
      where: { schoolYear: currentSchoolYear, isPlaceholder: false },
      select: {
        id: true,
        name: true,
        gradeLevel: true,
        program: true
      },
      orderBy: [
        { gradeLevel: 'asc' },
        { name: 'asc' }
      ]
    });

    // Stats stay active-only. includeInactive is a picker mode; it must not
    // inflate Student Records counts or SF1/SF5 summaries.
    const activeStudents = students.filter((s) => s.status === "ENROLLED");
    const missingBirthDate = activeStudents.filter(s => !s.birthDate).length;
    const missingLrn = activeStudents.filter(s => !s.lrn || String(s.lrn).trim().length === 0).length;

    const stats = {
      total: activeStudents.length,
      byGrade: {
        GRADE_7: activeStudents.filter(s => s.gradeLevel === "GRADE_7").length,
        GRADE_8: activeStudents.filter(s => s.gradeLevel === "GRADE_8").length,
        GRADE_9: activeStudents.filter(s => s.gradeLevel === "GRADE_9").length,
        GRADE_10: activeStudents.filter(s => s.gradeLevel === "GRADE_10").length
      },
      byGender: {
        male: activeStudents.filter(s => s.gender?.toLowerCase() === "male").length,
        female: activeStudents.filter(s => s.gender?.toLowerCase() === "female").length
      },
      dataCompleteness: {
        missingBirthDate,
        missingLrn,
        totalIssues: missingBirthDate + missingLrn,
      }
    };

    const statusCounts = {
      enrolled: students.filter((s) => s.status === "ENROLLED").length,
      dropped: students.filter((s) => s.status === "DROPPED").length,
      transferred: students.filter((s) => s.status === "TRANSFERRED").length,
    };

    res.json({
      students,
      sections,
      stats,
      statusCounts,
      schoolYear: currentSchoolYear,
      source: "smart-db-fallback"
    });
  } catch (error) {
    logger.error("Error fetching students:", error);
    res.status(500).json({ message: "Failed to fetch students" });
  }
});

// Trigger EnrollPro sync from registrar portal
router.post("/sync-enrollpro", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }
    triggerImmediateSync("registrar-sync");
    res.json({ message: "EnrollPro sync triggered. Data will update shortly." });
  } catch (error: any) {
    res.status(500).json({ message: "Failed to trigger sync" });
  }
});

// Map EnrollPro grade level name to SMART GradeLevel enum
function mapGradeLevel(name: string | null | undefined): GradeLevel | null {
  const n = (name ?? '').toLowerCase();
  if (n.includes('10')) return 'GRADE_10';
  if (n.includes('7'))  return 'GRADE_7';
  if (n.includes('8'))  return 'GRADE_8';
  if (n.includes('9'))  return 'GRADE_9';
  return null;
}

// Keyword-based EnrollPro status classification lives in
// lib/enrollproLifecycleStatus so every feed (learners, SMART lifecycle, EOSY)
// reads `status` / `enrollmentStatus` / `eosyStatus` consistently.

// Lightweight sync: fetch inactive students (TRANSFERRED/DROPPED) directly from EnrollPro
// Uses both the learners feed AND the SMART students lifecycle feed to catch all inactive students.
router.post("/sync-inactive-students", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const { getAllIntegrationV1Learners, getSmartStudentsFeed } = await import("../../lib/enrollproClient");
    const schoolYearLabel = await getActiveSchoolYearLabel();

    // ── Source 1: learners feed (keyword-based matching) ─────────────────
    const allLearners = await getAllIntegrationV1Learners();
    logger.info(`[Registrar] Inactive sync: fetched ${allLearners.length} learners from EnrollPro`);

    const inactiveFromFeed: Array<{ record: any; smartStatus: 'TRANSFERRED' | 'DROPPED' | 'GRADUATED' }> = [];
    for (const record of allLearners) {
      const classified = classifyEpRow(record);
      if (classified === 'TRANSFERRED' || classified === 'DROPPED' || classified === 'GRADUATED') {
        inactiveFromFeed.push({ record, smartStatus: classified });
      }
    }

    logger.info(`[Registrar] Inactive sync: found ${inactiveFromFeed.length} inactive students from learners feed`);

    // ── Source 1b: Unscoped learners feed (no SY filter — catches inactive students
    //    that may not appear in the scoped learners feed)
    try {
      const unscopedLearners = await getAllIntegrationV1Learners(null);
      logger.info(`[Registrar] Inactive sync: fetched ${unscopedLearners.length} learners from unscoped feed`);
      for (const record of unscopedLearners) {
        const l = record.learner ?? record;
        const lrn = String(l.lrn ?? '').trim();
        if (!lrn) continue;
        const classified = classifyEpRow(record);
        if (classified === 'TRANSFERRED' || classified === 'DROPPED' || classified === 'GRADUATED') {
          // Dedup by LRN — only add if not already found from scoped feed
          const alreadyFound = inactiveFromFeed.some(e => {
            const eLrn = String((e.record.learner ?? e.record).lrn ?? '').trim();
            return eLrn === lrn;
          });
          if (!alreadyFound) {
            inactiveFromFeed.push({ record, smartStatus: classified });
          }
        }
      }
    } catch (unscopedErr: any) {
      logger.warn(`[Registrar] Inactive sync: unscoped learners feed failed (non-fatal): ${unscopedErr.message}`);
    }

    // ── Source 2: SMART students lifecycle feed (catches transferred-out students
    //    that may not appear in the learners feed). Paginated — fetches all pages.
    const lifecycleInactive: Array<{ lrn: string; smartStatus: 'TRANSFERRED' | 'DROPPED' | 'GRADUATED'; transferOutDate?: Date | null; dropOutDate?: Date | null; dropOutReason?: string | null; studentData?: any }> = [];
    try {
      const smartStudents = await getSmartStudentsFeed();
      for (const s of smartStudents) {
        const classified = classifyEpRow(s);
        if (classified !== 'TRANSFERRED' && classified !== 'DROPPED' && classified !== 'GRADUATED') continue;

        const lrn = String(s.lrn ?? '').trim();
        if (!lrn) continue;

        lifecycleInactive.push({
          lrn,
          smartStatus: classified,
          transferOutDate: s.transferOutDate ? new Date(s.transferOutDate) : null,
          dropOutDate: s.dropOutDate ? new Date(s.dropOutDate) : null,
          dropOutReason: s.dropOutReason ?? null,
          studentData: s,
        });
      }
      logger.info(`[Registrar] Inactive sync: found ${lifecycleInactive.length} inactive students from lifecycle feed`);
    } catch (lifecycleErr: any) {
      logger.warn(`[Registrar] Inactive sync: lifecycle feed failed (non-fatal): ${lifecycleErr.message}`);
    }

    // ── Merge both sources, dedup by LRN ────────────────────────────────
    let upserted = 0;
    const processedLrns = new Set<string>();

    // Process learners feed first
    for (const { record, smartStatus } of inactiveFromFeed) {
      const l = record.learner ?? record;
      const lrn = String(l.lrn ?? '').trim();
      if (!lrn || processedLrns.has(lrn)) continue;
      processedLrns.add(lrn);

      // Find or create student
      let student = await prisma.student.findUnique({ where: { lrn } });
      if (!student) {
        student = await prisma.student.create({
          data: {
            lrn,
            firstName: l.firstName ?? '',
            lastName: l.lastName ?? '',
            middleName: l.middleName ?? null,
            suffix: l.suffix ?? null,
            gender: String(l.sex ?? '').toUpperCase().startsWith('F') ? 'FEMALE' : 'MALE',
            birthDate: l.birthdate ? new Date(l.birthdate) : null,
          },
        });
      }

      // Find section for this student in current SY
      const existingEnrollment = await prisma.enrollment.findFirst({
        where: { studentId: student.id, schoolYear: schoolYearLabel },
        include: { section: true },
      });

      if (existingEnrollment) {
        if (existingEnrollment.status !== smartStatus) {
          await prisma.enrollment.update({
            where: { id: existingEnrollment.id },
            data: { status: smartStatus as any },
          });
          upserted++;
        }
      } else {
        const sectionName = l.sectionName ?? l.section?.name ?? l.advisoryName ?? null;
        if (sectionName) {
          const section = await prisma.section.findFirst({
            where: { name: sectionName, schoolYear: schoolYearLabel },
          });
          if (section) {
            await prisma.enrollment.create({
              data: {
                studentId: student.id,
                sectionId: section.id,
                schoolYear: schoolYearLabel,
                status: smartStatus as any,
              },
            });
            upserted++;
          }
        }
      }
    }

    // Process lifecycle feed students not already handled
    for (const entry of lifecycleInactive) {
      if (processedLrns.has(entry.lrn)) continue;
      processedLrns.add(entry.lrn);

      const sData = entry.studentData ?? {};
      let student = await prisma.student.findUnique({ where: { lrn: entry.lrn } });
      if (!student) {
        student = await prisma.student.create({
          data: {
            lrn: entry.lrn,
            firstName: sData.firstName ?? '',
            lastName: sData.lastName ?? '',
            middleName: sData.middleName ?? null,
            suffix: sData.extensionName ?? null,
            gender: String(sData.sex ?? '').toUpperCase().startsWith('F') ? 'FEMALE' : 'MALE',
          },
        });
      }

      const existingEnrollment = await prisma.enrollment.findFirst({
        where: { studentId: student.id, schoolYear: schoolYearLabel },
      });

      if (existingEnrollment) {
        const updateData: Record<string, any> = {};
        if (existingEnrollment.status !== entry.smartStatus) updateData.status = entry.smartStatus;
        if (entry.transferOutDate && !existingEnrollment.transferOutDate) updateData.transferOutDate = entry.transferOutDate;
        if (entry.dropOutDate && !existingEnrollment.dropOutDate) updateData.dropOutDate = entry.dropOutDate;
        if (entry.dropOutReason && !existingEnrollment.dropOutReason) updateData.dropOutReason = entry.dropOutReason;
        if (Object.keys(updateData).length > 0) {
          await prisma.enrollment.update({ where: { id: existingEnrollment.id }, data: updateData });
          upserted++;
        }
      } else {
        // Find section from SMART feed data or from prior enrollment
        let sectionId: string | null = null;

        // Try from SMART feed: sData.section.name + sData.gradeLevel.name
        const epSectionName = sData.section?.name;
        const epGradeLevelName = sData.gradeLevel?.name;
        if (epSectionName && epGradeLevelName) {
          const mappedGrade = mapGradeLevel(epGradeLevelName);
          if (mappedGrade) {
            const section = await prisma.section.findFirst({
              where: { name: epSectionName, gradeLevel: mappedGrade, schoolYear: schoolYearLabel },
            });
            if (section) sectionId = section.id;
          }
        }

        // Fallback: any prior enrollment section
        if (!sectionId) {
          const priorEnrollment = await prisma.enrollment.findFirst({
            where: { studentId: student.id },
            orderBy: { schoolYear: 'desc' },
          });
          sectionId = priorEnrollment?.sectionId ?? null;
        }

        if (sectionId) {
          await prisma.enrollment.create({
            data: {
              studentId: student.id,
              sectionId,
              schoolYear: schoolYearLabel,
              status: entry.smartStatus as any,
              transferOutDate: entry.transferOutDate ?? null,
              dropOutDate: entry.dropOutDate ?? null,
              dropOutReason: entry.dropOutReason ?? null,
            },
          });
          upserted++;
        } else {
          logger.warn(`[Registrar] Inactive sync: no section found for ${maskId(entry.lrn)}, skipping enrollment creation`);
        }
      }
    }

    // ── Source 3: archived school years (explicit schoolYearId per year) ──
    // The active-year and unscoped feeds only return the active year. A learner
    // transferred out at the end of a previous year — and never re-enrolled — is
    // visible only through that year's scoped feed, with the terminal state on
    // `learner.learnerStatus` (application status is "ARCHIVED", EOSY is a
    // promotion outcome). Apply it to the learner's LATEST enrollment only so
    // completed history is never rewritten.
    try {
      const smartYears = await prisma.schoolYear.findMany({
        where: { externalId: { not: null } },
        select: { label: true, externalId: true },
        orderBy: { label: 'desc' },
      });

      type ArchivedTerminal = {
        lrn: string;
        schoolYear: string;
        status: 'TRANSFERRED' | 'DROPPED';
        transferOutDate: Date | null;
        dropOutDate: Date | null;
        dropOutReason: string | null;
      };
      const archivedTerminal = new Map<string, ArchivedTerminal>();

      for (const year of smartYears) {
        if (year.label === schoolYearLabel) continue; // covered by Sources 1/2
        const externalId = Number(year.externalId);
        if (!Number.isFinite(externalId) || externalId <= 0) continue;
        try {
          const rows = await getAllIntegrationV1Learners(externalId);
          for (const record of rows) {
            const l = record.learner ?? record;
            const lrn = String(l.lrn ?? '').trim();
            const classified = classifyEpRow(record);
            if (!lrn || (classified !== 'TRANSFERRED' && classified !== 'DROPPED')) continue;
            const prev = archivedTerminal.get(lrn);
            if (prev && prev.schoolYear > year.label) continue;
            archivedTerminal.set(lrn, {
              lrn,
              schoolYear: year.label,
              status: classified,
              transferOutDate: record.transferOutDate ? new Date(record.transferOutDate) : null,
              dropOutDate: record.dropOutDate ? new Date(record.dropOutDate) : null,
              dropOutReason: record.dropOutReason ?? null,
            });
          }
        } catch (yearErr: any) {
          logger.warn(`[Registrar] Inactive sync: learners feed for SY ${year.label} failed (non-fatal): ${yearErr.message}`);
        }
      }

      for (const entry of archivedTerminal.values()) {
        const student = await prisma.student.findUnique({
          where: { lrn: entry.lrn },
          select: {
            id: true,
            enrollments: {
              orderBy: { schoolYear: 'desc' },
              take: 1,
              select: { id: true, schoolYear: true, status: true, transferOutDate: true, dropOutDate: true, dropOutReason: true },
            },
          },
        });
        const latest = student?.enrollments[0];
        // Only the latest year is a lifecycle statement about the learner today.
        if (!latest || latest.schoolYear !== entry.schoolYear) continue;

        const updateData: Record<string, any> = {};
        if (latest.status !== entry.status) updateData.status = entry.status;
        if (entry.transferOutDate && !latest.transferOutDate) updateData.transferOutDate = entry.transferOutDate;
        if (entry.dropOutDate && !latest.dropOutDate) updateData.dropOutDate = entry.dropOutDate;
        if (entry.dropOutReason && !latest.dropOutReason) updateData.dropOutReason = entry.dropOutReason;
        if (Object.keys(updateData).length > 0) {
          await prisma.enrollment.update({ where: { id: latest.id }, data: updateData });
          upserted++;
        }
      }
    } catch (archivedErr: any) {
      logger.warn(`[Registrar] Inactive sync: archived-year reconcile failed (non-fatal): ${archivedErr.message}`);
    }

    // Force the Former Students archived-year pull to refetch after an explicit sync.
    archivedLearnerCache = { fetchedAt: 0, rows: [] };

    res.json({
      message: `Inactive sync complete: ${upserted} students updated`,
      fetched: allLearners.length,
      inactive: processedLrns.size,
      upserted,
    });
  } catch (error: any) {
    logger.error("[Registrar] Inactive sync failed:", error.message);
    res.status(500).json({ message: "Failed to sync inactive students" });
  }
});

// Get alumni / graduated students (students no longer enrolled)
// Also fetches inactive students directly from EnrollPro as fallback
router.get("/alumni", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const { search, gradeLevel, status, limit: limitParam, offset: offsetParam } = req.query;
    const limit = Math.min(parseInt(limitParam as string) || 50, 200);
    const offset = parseInt(offsetParam as string) || 0;

    // Get the current school year
    const currentSchoolYear = await resolveCurrentSchoolYearLabel();

    // Get all students who have enrollments
    const allEnrollments = await prisma.enrollment.findMany({
      include: {
        student: true,
        section: true,
      },
      orderBy: { schoolYear: 'desc' },
    });

    // Get all student IDs who are currently enrolled in the current year
    const currentlyEnrolled = new Set<string>();
    for (const enr of allEnrollments) {
      if (enr.schoolYear === currentSchoolYear && enr.status === 'ENROLLED') {
        currentlyEnrolled.add(enr.studentId);
      }
    }

    // Group by student, keep the latest enrollment
    const studentMap = new Map<string, any>();
    for (const enr of allEnrollments) {
      const existing = studentMap.get(enr.studentId);
      if (!existing || enr.schoolYear > existing.schoolYear) {
        studentMap.set(enr.studentId, enr);
      }
    }

    // Only include students who are NOT currently enrolled.
    // Also exclude promoted/retained students awaiting re-enrollment (not alumni).
    // The predicate is exported and unit-tested; keep the route on it so the
    // two copies cannot drift.
    let students = Array.from(studentMap.values())
      .filter((enr: any) =>
        isStudentAlumni(enr, allEnrollments, currentlyEnrolled, currentSchoolYear),
      )
      .map((enr: any) => ({
        id: enr.student.id,
        enrollmentId: enr.id,
        lrn: enr.student.lrn,
        firstName: enr.student.firstName,
        middleName: enr.student.middleName,
        lastName: enr.student.lastName,
        suffix: enr.student.suffix,
        gender: enr.student.gender,
        lastGradeLevel: enr.section.gradeLevel,
        lastSection: sectionDisplayName(enr.section),
        lastSchoolYear: enr.schoolYear,
        lastProgram: enr.section.program || 'REGULAR',
        enrollmentStatus: enr.status,
        dropOutDate: enr.dropOutDate ?? null,
        dropOutReason: enr.dropOutReason ?? null,
        exitReason: enr.exitReason ?? null,
        exitEffectiveDate: enr.exitEffectiveDate ?? null,
        transferOutDate: enr.transferOutDate ?? null,
        birthDate: enr.student.birthDate,
        homeAddress: enr.student.address,
        guardianName: enr.student.guardianName,
      }));

    logger.info(`[Alumni] DB query: ${students.length} alumni from ${allEnrollments.length} total enrollments, ${currentlyEnrolled.size} currently enrolled, schoolYear=${currentSchoolYear}`);

    // Also fetch inactive students directly from EnrollPro and reconcile them into
    // the DB list. EnrollPro is the lifecycle source of truth: a learner SMART still
    // lists as ENROLLED can already be TRANSFERRED_OUT upstream, and a mid-year
    // transfer carries the status on `enrollmentStatus` while `eosyStatus` is null.
    try {
      const { getAllIntegrationV1Learners, getSmartStudentsFeed } = await import("../../lib/enrollproClient");

      type EpTerminalRow = {
        lrn: string;
        enrollmentStatus: 'TRANSFERRED' | 'DROPPED' | 'GRADUATED';
        firstName: string;
        middleName: string | null;
        lastName: string;
        suffix: string | null;
        gender: string | null;
        lastGradeLevel: string;
        lastSection: string;
        lastSchoolYear: string;
        lastProgram: string;
        dropOutDate: string | null;
        dropOutReason: string | null;
        transferOutDate: string | null;
      };

      const terminalByLrn = new Map<string, EpTerminalRow>();
      const addTerminal = (row: EpTerminalRow) => {
        if (!row.lrn) return;
        const prev = terminalByLrn.get(row.lrn);
        if (!prev) {
          terminalByLrn.set(row.lrn, row);
          return;
        }
        // Keep the newest school year; on a tie keep the first terminal status
        // and fill in whatever the other source is missing.
        if (row.lastSchoolYear < prev.lastSchoolYear) return;
        if (row.lastSchoolYear === prev.lastSchoolYear) {
          terminalByLrn.set(row.lrn, {
            ...prev,
            enrollmentStatus: prev.enrollmentStatus,
            firstName: prev.firstName || row.firstName,
            middleName: prev.middleName ?? row.middleName,
            lastName: prev.lastName || row.lastName,
            suffix: prev.suffix ?? row.suffix,
            gender: prev.gender ?? row.gender,
            lastGradeLevel: prev.lastGradeLevel && prev.lastGradeLevel !== 'GRADE_7' ? prev.lastGradeLevel : row.lastGradeLevel,
            lastSection: prev.lastSection && prev.lastSection !== '—' ? prev.lastSection : row.lastSection,
            lastProgram: prev.lastProgram && prev.lastProgram !== 'REGULAR' ? prev.lastProgram : row.lastProgram,
            dropOutDate: prev.dropOutDate ?? row.dropOutDate,
            dropOutReason: prev.dropOutReason ?? row.dropOutReason,
            transferOutDate: prev.transferOutDate ?? row.transferOutDate,
          });
          return;
        }
        terminalByLrn.set(row.lrn, row);
      };

      // Collects terminal rows from any learners-feed shape (active years use
      // `status`, archived years use `status: "ARCHIVED"` + `learner.learnerStatus`).
      const collectLearnerRows = (records: any[]) => {
        for (const record of records) {
          const l = record.learner ?? record;
          const lrn = String(l.lrn ?? '').trim();
          const epStatus = classifyEpRow(record);
          if (!lrn || !isEpTerminalStatus(epStatus)) continue;
          const epGradeName = typeof record.gradeLevel === 'object' && record.gradeLevel !== null
            ? record.gradeLevel.name
            : (record.gradeLevel ?? (typeof l.gradeLevel === 'object' ? l.gradeLevel?.name : l.gradeLevel));
          addTerminal({
            lrn,
            enrollmentStatus: epStatus,
            firstName: l.firstName ?? '',
            middleName: l.middleName ?? null,
            lastName: l.lastName ?? '',
            suffix: l.extensionName ?? l.suffix ?? null,
            gender: l.sex ?? record.sex ?? null,
            lastGradeLevel: mapGradeLevel(epGradeName) ?? 'GRADE_7',
            lastSection: record.section?.name ?? l.section?.name ?? l.sectionName ?? '—',
            lastSchoolYear: record.schoolYear?.yearLabel ?? currentSchoolYear,
            lastProgram: record.section?.programType ?? l.program ?? 'REGULAR',
            dropOutDate: record.dropOutDate ?? l.dropOutDate ?? null,
            dropOutReason: record.dropOutReason ?? l.dropOutReason ?? null,
            transferOutDate: record.transferOutDate ?? l.transferOutDate ?? null,
          });
        }
      };

      // Source 1: learners feed scoped to the active school year.
      const allLearners = await getAllIntegrationV1Learners();
      collectLearnerRows(allLearners);

      // Source 2: SMART students lifecycle feed (application status in
      // `enrollmentStatus`, EOSY outcome in `eosyStatus`).
      try {
        const smartStudents = await getSmartStudentsFeed();
        for (const s of smartStudents) {
          const lrn = String(s.lrn ?? '').trim();
          const epStatus = classifyEpRow(s);
          if (!lrn || !isEpTerminalStatus(epStatus)) continue;
          const epGradeName = typeof s.gradeLevel === 'object' && s.gradeLevel !== null
            ? s.gradeLevel.name
            : s.gradeLevel;
          addTerminal({
            lrn,
            enrollmentStatus: epStatus,
            firstName: s.firstName ?? '',
            middleName: s.middleName ?? null,
            lastName: s.lastName ?? '',
            suffix: s.extensionName ?? s.suffix ?? null,
            gender: s.sex ?? null,
            lastGradeLevel: mapGradeLevel(epGradeName) ?? 'GRADE_7',
            lastSection: s.section?.name ?? s.sectionName ?? '—',
            lastSchoolYear: s.schoolYear?.yearLabel ?? currentSchoolYear,
            lastProgram: s.section?.programType ?? 'REGULAR',
            dropOutDate: s.dropOutDate ?? null,
            dropOutReason: s.dropOutReason ?? null,
            transferOutDate: s.transferOutDate ?? null,
          });
        }
      } catch (lifecycleErr: any) {
        logger.warn(`[Alumni] Lifecycle feed fallback failed (non-fatal): ${lifecycleErr.message}`);
      }

      // Source 3: unscoped learners feed (no school year filter).
      try {
        collectLearnerRows(await getAllIntegrationV1Learners(null));
      } catch (unscopedErr: any) {
        logger.warn(`[Alumni] Unscoped learners feed failed (non-fatal): ${unscopedErr.message}`);
      }

      // Source 4: archived school years (one scoped feed per year, memoised above).
      // This is the only place a learner transferred out in a previous school year
      // (and not re-enrolled) becomes visible — the active/scoped feeds never
      // return those rows, and their terminal state sits on `learner.learnerStatus`.
      try {
        collectLearnerRows(await getArchivedSchoolYearLearners(currentSchoolYear));
      } catch (archivedErr: any) {
        logger.warn(`[Alumni] Archived school-year fetch failed (non-fatal): ${archivedErr.message}`);
      }

      // Learners SMART still lists as ENROLLED this year.
      const enrolledLrns = new Set<string>();
      for (const enr of allEnrollments) {
        if (enr.schoolYear === currentSchoolYear && enr.status === 'ENROLLED') {
          enrolledLrns.add(enr.student.lrn);
        }
      }

      // 1) Correct DB rows that EnrollPro has already terminated for the same or
      //    a newer school year (their SMART row is stale).
      for (const s of students as any[]) {
        const ep = terminalByLrn.get(s.lrn);
        if (!ep || ep.lastSchoolYear < s.lastSchoolYear) continue;
        s.enrollmentStatus = ep.enrollmentStatus;
        s.transferOutDate = ep.transferOutDate ?? s.transferOutDate ?? null;
        s.dropOutDate = ep.dropOutDate ?? s.dropOutDate ?? null;
        s.dropOutReason = ep.dropOutReason ?? s.dropOutReason ?? null;
        if (!s.lastSection || s.lastSection === '—') s.lastSection = ep.lastSection;
        if (!s.lastGradeLevel) s.lastGradeLevel = ep.lastGradeLevel;
        if (!s.lastProgram) s.lastProgram = ep.lastProgram;
      }

      // 2) Add terminal learners absent from the DB alumni list.
      const mergedLrns = new Set(students.map((s: any) => s.lrn));
      for (const ep of terminalByLrn.values()) {
        if (mergedLrns.has(ep.lrn)) continue;
        // A current-year ENROLLED learner is only superseded by an EnrollPro row
        // for the current year; an older terminal row must not hide a re-enrollment.
        if (enrolledLrns.has(ep.lrn) && ep.lastSchoolYear !== currentSchoolYear) continue;
        students.push({
          id: `ep-${ep.lrn}`,
          enrollmentId: `ep-${ep.lrn}`,
          lrn: ep.lrn,
          firstName: ep.firstName,
          middleName: ep.middleName,
          lastName: ep.lastName,
          suffix: ep.suffix,
          gender: ep.gender,
          lastGradeLevel: ep.lastGradeLevel,
          lastSection: ep.lastSection,
          lastSchoolYear: ep.lastSchoolYear,
          lastProgram: ep.lastProgram,
          enrollmentStatus: ep.enrollmentStatus,
          dropOutDate: ep.dropOutDate,
          dropOutReason: ep.dropOutReason,
          exitReason: null,
          exitEffectiveDate: null,
          transferOutDate: ep.transferOutDate,
          birthDate: null,
          homeAddress: null,
          guardianName: null,
        });
        mergedLrns.add(ep.lrn);
      }
    } catch (err: any) {
      logger.warn(`[Alumni] EnrollPro fallback fetch failed (non-fatal): ${err.message}`);
    }

    logger.info(`[Alumni] After EnrollPro merge: ${students.length} total students, statuses: ${JSON.stringify(students.reduce((acc: Record<string, number>, s: any) => { acc[s.enrollmentStatus] = (acc[s.enrollmentStatus] || 0) + 1; return acc; }, {}))}`);

    // Filter by search
    if (search) {
      const searchLower = (search as string).toLowerCase();
      students = students.filter((s: any) => {
        const fullName = `${s.lastName} ${s.firstName} ${s.middleName || ""}`.toLowerCase();
        return fullName.includes(searchLower) || s.lrn.includes(searchLower);
      });
    }

    // Filter by grade level
    if (gradeLevel && gradeLevel !== 'all') {
      students = students.filter((s: any) => s.lastGradeLevel === gradeLevel);
    }

    // Filter by status (graduated = GRADUATED or ENROLLED in latest year,
    // transferred = TRANSFERRED, GRADUATED = EP Graduated). The lowercase
    // `graduated` tab value is preserved; everything else is case-insensitive
    // so `status=DROPPED` and `status=dropped` behave the same.
    if (status && status !== 'all') {
      if (status === 'graduated') {
        // Graduated = students whose last enrollment was GRADUATED or ENROLLED (meaning they completed the year)
        students = students.filter((s: any) => s.enrollmentStatus === 'GRADUATED' || s.enrollmentStatus === 'ENROLLED');
      } else if (String(status).toUpperCase() === 'GRADUATED') {
        // EP Graduated = students explicitly marked as GRADUATED from EnrollPro
        students = students.filter((s: any) => s.enrollmentStatus === 'GRADUATED');
      } else {
        const wantedStatus = String(status).toUpperCase();
        students = students.filter((s: any) => s.enrollmentStatus === wantedStatus);
      }
    }

    const total = students.length;
    students = students.slice(offset, offset + limit);

    res.json({ students, total });
  } catch (error) {
    logger.error("Error fetching alumni:", error);
    res.status(500).json({ message: "Failed to fetch alumni" });
  }
});

// Update enrollment status (DROPPED ↔ TRANSFERRED)
// FIX-05a: a registrar-recorded exit (DECEASED) sets the reason + effective
// date on a DROPPED enrollment. The reason is never a status value, and a
// recorded exit cannot be reverted back to ENROLLED/TRANSFERRED here (409).
router.put("/enrollment/:enrollmentId/status", authenticateToken, validate(enrollmentStatusSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const enrollmentId = req.params.enrollmentId as string;
    const { status, exitReason, exitEffectiveDate } = req.body;

    if (!['ENROLLED', 'DROPPED', 'TRANSFERRED'].includes(status)) {
      res.status(400).json({ message: "Invalid status. Must be ENROLLED, DROPPED, or TRANSFERRED" });
      return;
    }

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { student: { select: { firstName: true, lastName: true, lrn: true } } },
    });
    if (!enrollment) {
      res.status(404).json({ message: "Enrollment not found" });
      return;
    }

    if (exitReason && status !== "DROPPED") {
      res.status(400).json({
        message: "An exit reason can only be recorded with status DROPPED",
        code: "EXIT_REASON_REQUIRES_DROPPED",
      });
      return;
    }

    if (enrollment.exitReason && status !== "DROPPED") {
      res.status(409).json({
        message: "This enrollment already has a recorded exit and cannot be reopened through this route",
        code: "EXIT_RECORDED",
      });
      return;
    }

    // Calendar date (Manila): `${YYYY-MM-DD}T00:00:00.000Z` lands on the same
    // calendar day in a @db.Date column.
    const exitEffective =
      exitReason && exitEffectiveDate ? new Date(`${exitEffectiveDate}T00:00:00.000Z`) : null;

    const data: {
      status: typeof status;
      dropOutDate?: Date;
      exitReason?: string;
      exitEffectiveDate?: Date;
    } = { status };
    if (exitReason && exitEffective) {
      data.dropOutDate = exitEffective;
      data.exitReason = exitReason;
      data.exitEffectiveDate = exitEffective;
    }

    const updated = await prisma.enrollment.update({
      where: { id: enrollmentId },
      data,
    });

    const studentName =
      [enrollment.student.firstName, enrollment.student.lastName].filter(Boolean).join(" ") ||
      enrollment.student.lrn;
    const exitSuffix = exitReason
      ? ` — exit recorded: ${exitReason} effective ${exitEffectiveDate}`
      : "";
    await createAuditLog(
      AuditAction.UPDATE,
      user,
      `Enrollment status: ${studentName}`,
      "Enrollment",
      `Changed enrollment status for ${studentName} (${enrollment.schoolYear}) from ${enrollment.status} to ${status}${exitSuffix}`,
      (req.ip as string) || req.socket?.remoteAddress,
      AuditSeverity.WARNING,
      enrollmentId,
      {
        previousStatus: enrollment.status,
        newStatus: status,
        exitReason: exitReason ?? null,
        exitEffectiveDate: exitEffectiveDate ?? null,
        schoolYear: enrollment.schoolYear,
      },
    );

    res.json({ enrollment: updated });
  } catch (error) {
    logger.error("Error updating enrollment status:", error);
    res.status(500).json({ message: "Failed to update enrollment status" });
  }
});

// Finalize grades for a section/term/subject (DRAFT → FINALIZED)
router.post("/finalize-grades", authenticateToken, validate(finalizeGradesSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const { sectionId, term, subjectId, schoolYear } = req.body;

    const lockResult = await withSectionLock(`finalize-grades:${sectionId}:${term}:${subjectId}`, async () => {
      // RL-1a: explicit schoolYear lets the registrar finalize an outgoing year
      // even after the active year has moved on (rollover recovery).
      const schoolYearLabel = schoolYear ?? await getActiveSchoolYearLabel();

      // Find ALL class assignments for this section/subject/year (handles teacher changes)
      const classAssignments = await prisma.classAssignment.findMany({
        where: {
          sectionId,
          subjectId,
          schoolYear: schoolYearLabel,
        },
      });

      if (classAssignments.length === 0) {
        return { status: 404 as const, body: { message: "No class assignment found for this section/subject/year" } };
      }

      const caIds = classAssignments.map((ca) => ca.id);

      // Find all DRAFT grades across ALL class assignments for this section/subject/term
      const draftGrades = await prisma.grade.findMany({
        where: {
          classAssignmentId: { in: caIds },
          term: term as Term,
          status: "DRAFT",
        },
      });

      if (draftGrades.length === 0) {
        return { status: 200 as const, body: { message: "No draft grades to finalize", finalizedCount: 0 } };
      }

      // Finalize all draft grades across all matching class assignments
      const result = await prisma.grade.updateMany({
        where: {
          classAssignmentId: { in: caIds },
          term: term as Term,
          status: "DRAFT",
        },
        data: {
          status: "FINALIZED",
          finalizedBy: user.id,
          finalizedAt: new Date(),
        },
      });

      logger.info(`[Registrar] ${user.username} finalized ${result.count} grades for section ${sectionId}, ${term}, subject ${subjectId}`);

      await createAuditLog(
        AuditAction.UPDATE,
        { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
        `Grades finalized: section ${sectionId} ${term} subject ${subjectId}`,
        "Grade",
        `${user.username} finalized ${result.count} grade(s) for section ${sectionId}, ${term}, subject ${subjectId} (SY ${schoolYearLabel}).`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
      );

      // EOSY is an explicit year-end action on the EOSY page. Term-level grade
      // finalization must never create promotion snapshots as a side effect.
      return {
        status: 200 as const,
        body: {
          message: `Finalized ${result.count} grades`,
          finalizedCount: result.count,
          sectionId,
          term,
          subjectId,
        },
      };
    });

    res.status(lockResult.status).json(lockResult.body);
  } catch (error) {
    logger.error("Error finalizing grades:", error);
    res.status(500).json({ message: "Failed to finalize grades" });
  }
});

// Unfinalize grades (FINALIZED → DRAFT) — registrar can unlock
router.post("/unfinalize-grades", authenticateToken, validate(finalizeGradesSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const { sectionId, term, subjectId, schoolYear } = req.body;

    const lockResult = await withSectionLock(`unfinalize-grades:${sectionId}:${term}:${subjectId}`, async () => {
      // RL-1a: see finalize-grades — explicit year for rollover recovery.
      const schoolYearLabel = schoolYear ?? await getActiveSchoolYearLabel();

      const classAssignments = await prisma.classAssignment.findMany({
        where: {
          sectionId,
          subjectId,
          schoolYear: schoolYearLabel,
        },
      });

      if (classAssignments.length === 0) {
        return { status: 404 as const, body: { message: "No class assignment found for this section/subject/year" } };
      }

      const caIds = classAssignments.map((ca) => ca.id);

      const result = await prisma.grade.updateMany({
        where: {
          classAssignmentId: { in: caIds },
          term: term as Term,
          status: "FINALIZED",
        },
        data: {
          status: "DRAFT",
          finalizedBy: null,
          finalizedAt: null,
        },
      });

      logger.info(`[Registrar] ${user.username} unfinalized ${result.count} grades for section ${sectionId}, ${term}, subject ${subjectId}`);

      await createAuditLog(
        AuditAction.UPDATE,
        { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
        `Grades unfinalized: section ${sectionId} ${term} subject ${subjectId}`,
        "Grade",
        `${user.username} unfinalized ${result.count} grade(s) for section ${sectionId}, ${term}, subject ${subjectId} (SY ${schoolYearLabel}).`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
      );

      return {
        status: 200 as const,
        body: {
          message: `Unfinalized ${result.count} grades`,
          unfinalizedCount: result.count,
        },
      };
    });

    res.status(lockResult.status).json(lockResult.body);
  } catch (error) {
    logger.error("Error unfinalizing grades:", error);
    res.status(500).json({ message: "Failed to unfinalize grades" });
  }
});

// Get finalization status for a section/term
router.get("/finalize-status/:sectionId/:term", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const sectionId = req.params.sectionId as string;
    const term = req.params.term as string;

    // Get all class assignments for this section (explicit year supports past-term review)
    const schoolYearLabel =
      (req.query.schoolYear as string) || (await getActiveSchoolYearLabel());
    const classAssignments = await prisma.classAssignment.findMany({
      where: {
        sectionId,
        schoolYear: schoolYearLabel,
      },
      include: {
        subject: true,
        grades: {
          where: { term: term as Term },
          select: { status: true },
        },
      },
    });

    const status = classAssignments
      .filter((ca: any) => isBlockingDraftGrade({ term, subject: ca.subject }))
      .map((ca: any) => {
      const grades = ca.grades || [];
      const draftCount = grades.filter((g: any) => g.status === "DRAFT").length;
      const finalizedCount = grades.filter((g: any) => g.status === "FINALIZED").length;
      const lockedCount = grades.filter((g: any) => g.status === "LOCKED").length;

      return {
        subjectId: ca.subjectId,
        subjectName: ca.subject?.name || "",
        subjectCode: ca.subject?.code || "",
        total: grades.length,
        draft: draftCount,
        finalized: finalizedCount,
        locked: lockedCount,
        isComplete: draftCount === 0 && grades.length > 0,
      };
    });

    res.json({ sectionId, term, subjects: status });
  } catch (error) {
    logger.error("Error getting finalize status:", error);
    res.status(500).json({ message: "Failed to get finalize status" });
  }
});

// Get finalize status for ALL terms at once (T1, T2, T3) — used by EOSY page
// Groups rotational subjects (TLE, Science) into a single row
router.get("/finalize-status-all/:sectionId", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const sectionId = req.params.sectionId as string;
    const schoolYearLabel =
      (req.query.schoolYear as string) || (await getActiveSchoolYearLabel());

    const classAssignments = await prisma.classAssignment.findMany({
      where: {
        sectionId,
        schoolYear: schoolYearLabel,
      },
      include: {
        subject: true,
        grades: {
          where: { term: { in: ['T1', 'T2', 'T3'] } },
          select: { status: true, term: true },
        },
      },
    });

    const terms = ['T1', 'T2', 'T3'] as const;

    // Helper: extract base subject name for grouping
    // "TLE Exploratory - Agriculture and Fishery Arts 7" → "TLE Exploratory 7"
    // "Science - Earth Science 7" → "Science 7"
    // "Filipino 7" → "Filipino 7"
    const getBaseName = (name: string): string => {
      const dashIdx = name.indexOf(' - ');
      if (dashIdx === -1) return name;
      const prefix = name.substring(0, dashIdx).trim();
      // Extract grade level suffix from the full name (e.g., " 7", " 8")
      const gradeMatch = name.match(/\s+(\d+)\s*$/);
      const gradeSuffix = gradeMatch ? ` ${gradeMatch[1]}` : '';
      return `${prefix}${gradeSuffix}`;
    };

    // Build per-classAssignment rows first
    const rows = classAssignments
      .filter((ca: any) => !(ca.subject?.code ?? '').toUpperCase().startsWith('HG'))
      .map((ca: any) => {
      const allGrades = ca.grades || [];
      const termStatus: Record<string, { draft: number; finalized: number; locked: number; total: number; isComplete: boolean }> = {} as any;

      for (const t of terms) {
        // Rotation components only offer their own rank term. Counting stray
        // out-of-term rows here is what made EOSY disagree with Term
        // Finalization after the rotation fix.
        const termGrades = isBlockingDraftGrade({ term: t, subject: ca.subject })
          ? allGrades.filter((g: any) => g.term === t)
          : [];
        const draftCount = termGrades.filter((g: any) => g.status === "DRAFT").length;
        const finalizedCount = termGrades.filter((g: any) => g.status === "FINALIZED").length;
        const lockedCount = termGrades.filter((g: any) => g.status === "LOCKED").length;
        termStatus[t] = {
          draft: draftCount,
          finalized: finalizedCount,
          locked: lockedCount,
          total: termGrades.length,
          isComplete: draftCount === 0 && termGrades.length > 0,
        };
      }

      return {
        baseName: getBaseName(ca.subject?.name || ''),
        subjectId: ca.subjectId,
        subjectName: ca.subject?.name || '',
        subjectCode: ca.subject?.code || '',
        terms: termStatus,
      };
    });

    // Group by base name — rotational subjects (TLE, Science) have multiple components
    // but each student only has ONE grade per term across all components
    const grouped = new Map<string, {
      subjectName: string;
      subjectIds: string[];
      terms: Record<string, { draft: number; finalized: number; locked: number; total: number; isComplete: boolean }>;
    }>();

    for (const row of rows) {
      const existing = grouped.get(row.baseName);
      if (existing) {
        existing.subjectIds.push(row.subjectId);
        // For rotational subjects, each component only has grades in ONE term
        // Use MAX for all counts — students are shared across components, not duplicated
        for (const t of terms) {
          existing.terms[t].draft = Math.max(existing.terms[t].draft, row.terms[t].draft);
          existing.terms[t].finalized = Math.max(existing.terms[t].finalized, row.terms[t].finalized);
          existing.terms[t].locked = Math.max(existing.terms[t].locked, row.terms[t].locked);
          existing.terms[t].total = Math.max(existing.terms[t].total, row.terms[t].total);
          existing.terms[t].isComplete = existing.terms[t].draft === 0 && existing.terms[t].total > 0;
        }
      } else {
        grouped.set(row.baseName, {
          subjectName: row.baseName,
          subjectIds: [row.subjectId],
          terms: {
            T1: { ...row.terms.T1 },
            T2: { ...row.terms.T2 },
            T3: { ...row.terms.T3 },
          },
        });
      }
    }

    const status = Array.from(grouped.values()).map((g) => {
      const totalDraft = terms.reduce((sum, t) => sum + g.terms[t].draft, 0);
      const totalFinalized = terms.reduce((sum, t) => sum + g.terms[t].finalized, 0);
      const totalLocked = terms.reduce((sum, t) => sum + g.terms[t].locked, 0);
      const totalGrades = terms.reduce((sum, t) => sum + g.terms[t].total, 0);

      return {
        subjectId: g.subjectIds.length === 1 ? g.subjectIds[0] : g.subjectIds.join(','),
        subjectName: g.subjectName,
        subjectIds: g.subjectIds,
        terms: g.terms,
        totalDraft,
        totalFinalized,
        totalLocked,
        totalGrades,
        isComplete: totalDraft === 0 && totalGrades > 0,
      };
    });

    res.json({ sectionId, subjects: status });
  } catch (error) {
    logger.error("Error getting all-term finalize status:", error);
    res.status(500).json({ message: "Failed to get finalize status" });
  }
});

// Get per-student grades for a section/term (read-only, for registrar EOSY view)
router.get("/student-grades/:sectionId/:term", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const sectionId = req.params.sectionId as string;
    const term = req.params.term as Term | "FINAL";
    const isFinal = term === "FINAL";

    if (!["T1", "T2", "T3", "FINAL"].includes(term)) {
      res.status(400).json({ message: "Invalid term. Must be T1, T2, T3, or FINAL." });
      return;
    }

    // Explicit year keeps the registrar's grade preview correct for past terms
    // and after rollover (year-scoped only — never isActive/isArchived).
    const schoolYearLabel =
      (req.query.schoolYear as string) || (await getActiveSchoolYearLabel());
    // Term finalization touches every grade row in the class record, including
    // learners who later dropped/transferred. `includeInactive=1` makes the
    // preview match that scope; the default stays ENROLLED-only for EOSY.
    const includeInactive =
      req.query.includeInactive === "1" || req.query.includeInactive === "true";
    // EOSY/SF9 merge rotation components into one subject row. Term
    // finalization needs the raw component rows because every row is finalized.
    const mergeRotations =
      req.query.mergeRotations !== "0" && req.query.mergeRotations !== "false";

    // Get all enrollments for this section
    const enrollments = await prisma.enrollment.findMany({
      where: {
        sectionId,
        schoolYear: schoolYearLabel,
        ...(includeInactive ? {} : { status: "ENROLLED" as const }),
      },
      include: {
        student: true,
      },
      orderBy: {
        student: { lastName: "asc" },
      },
    });

    if (enrollments.length === 0) {
      res.json({ sectionId, term, students: [] });
      return;
    }

    const studentIds = enrollments.map((e) => e.studentId);

    // For FINAL: fetch all terms so we can average; otherwise single term
    const gradeWhereClause = isFinal
      ? { studentId: { in: studentIds }, term: { in: ["T1", "T2", "T3"] as Term[] } }
      : { studentId: { in: studentIds }, term };

    // Get all class assignments for this section/year with grades for the term(s)
    // (schoolYear only — year-scoped historical view, must survive rollover archiving)
    const classAssignments = (await prisma.classAssignment.findMany({
      where: {
        sectionId,
        schoolYear: schoolYearLabel,
      },
      include: {
        subject: true,
        _count: { select: { grades: true } },
        grades: {
          where: gradeWhereClause,
          select: {
            studentId: true,
            term: true,
            quarterlyGrade: true,
            status: true,
            initialGrade: true,
            writtenWorkPS: true,
            perfTaskPS: true,
            quarterlyAssessPS: true,
          },
        },
      },
      orderBy: {
        subject: { name: "asc" },
      },
    })).filter((ca: any) => {
      const code = (ca.subject?.code ?? "").toUpperCase();
      if (code.startsWith("HG")) return false;
      // Match the term-finalization overview: inactive assignments with no
      // grades at all are stale ATLAS rows (retired TLE Exploratory / ComEd).
      // They cannot be finalized and must not appear as phantom "No grades".
      if (!ca.isActive && ca._count.grades === 0) return false;
      return true;
    });

    // Build per-student grade map
    const students = enrollments.map((enrollment) => {
      // Deduplicate by subjectId — keep the one with a grade if duplicates exist
      const subjectGradeMap = new Map<string, any>();
      for (const ca of classAssignments) {
        if (isFinal) {
          // FINAL mode: average all term grades for this subject+student
          const studentGrades = ca.grades.filter((g) => g.studentId === enrollment.studentId);
          if (studentGrades.length > 0) {
            const gradesWithValues = studentGrades.filter((g) => g.quarterlyGrade !== null);
            const avgGrade = gradesWithValues.length > 0
              ? Math.round(gradesWithValues.reduce((sum, g) => sum + (g.quarterlyGrade as number), 0) / gradesWithValues.length)
              : null;
            const latestStatus = gradesWithValues.length > 0
              ? gradesWithValues[gradesWithValues.length - 1].status
              : studentGrades[0]?.status ?? "NO_GRADE";
            const latestGrade = gradesWithValues.length > 0 ? gradesWithValues[gradesWithValues.length - 1] : studentGrades[0];
            const existing = subjectGradeMap.get(ca.subjectId);
            if (!existing || (avgGrade !== null && (existing.quarterlyGrade === null || avgGrade !== null))) {
              subjectGradeMap.set(ca.subjectId, {
                subjectId: ca.subjectId,
                subjectName: ca.subject.name,
                subjectCode: ca.subject.code,
                quarterlyGrade: avgGrade,
                initialGrade: latestGrade?.initialGrade ?? null,
                writtenWorkPS: latestGrade?.writtenWorkPS ?? null,
                perfTaskPS: latestGrade?.perfTaskPS ?? null,
                quarterlyAssessPS: latestGrade?.quarterlyAssessPS ?? null,
                status: latestStatus,
                rotationTermGroupId: (ca.subject as any).rotationTermGroupId ?? null,
                rotationTermRank: (ca.subject as any).rotationTermRank ?? null,
                rotationOutputLabel: (ca.subject as any).rotationOutputLabel ?? null,
              });
            }
          }
        } else {
          // Single-term mode
          const grade = ca.grades.find((g) => g.studentId === enrollment.studentId);
          const existing = subjectGradeMap.get(ca.subjectId);
          if (!existing || (grade && !existing.grade)) {
            subjectGradeMap.set(ca.subjectId, { ca, grade });
          }
        }
      }

      let rawSubjectGrades: any[];
      if (isFinal) {
        rawSubjectGrades = Array.from(subjectGradeMap.values());
      } else {
        rawSubjectGrades = Array.from(subjectGradeMap.values()).map(({ ca, grade }) => ({
          subjectId: ca.subjectId,
          subjectName: ca.subject.name,
          subjectCode: ca.subject.code,
          quarterlyGrade: grade?.quarterlyGrade ?? null,
          initialGrade: grade?.initialGrade ?? null,
          writtenWorkPS: grade?.writtenWorkPS ?? null,
          perfTaskPS: grade?.perfTaskPS ?? null,
          quarterlyAssessPS: grade?.quarterlyAssessPS ?? null,
          status: grade?.status ?? "NO_GRADE",
          rotationTermGroupId: (ca.subject as any).rotationTermGroupId ?? null,
          rotationTermRank: (ca.subject as any).rotationTermRank ?? null,
          rotationOutputLabel: (ca.subject as any).rotationOutputLabel ?? null,
        }));
      }

      // Merge rotation sub-subjects (e.g. Science-Biology, Science-Chemistry, Science-EarthScience)
      // into a single "Science" row
      const rotationGroups: Record<string, typeof rawSubjectGrades> = {};
      const standaloneRows: typeof rawSubjectGrades = [];

      for (const row of rawSubjectGrades) {
        if (row.rotationTermGroupId) {
          if (!rotationGroups[row.rotationTermGroupId]) {
            rotationGroups[row.rotationTermGroupId] = [];
          }
          rotationGroups[row.rotationTermGroupId].push(row);
        } else {
          standaloneRows.push(row);
        }
      }

      const mergedRotationRows: typeof rawSubjectGrades = [];
      for (const [, groupRows] of Object.entries(rotationGroups)) {
        const sorted = [...groupRows].sort((a, b) => (a.rotationTermRank ?? 0) - (b.rotationTermRank ?? 0));

        let bestSub: typeof sorted[0];
        let mergedGrade: number | null;

        if (isFinal) {
          // FINAL: average all sub-subject grades across the rotation group
          const gradesWithValues = sorted.filter((s) => s.quarterlyGrade !== null);
          mergedGrade = gradesWithValues.length > 0
            ? Math.round(gradesWithValues.reduce((sum, s) => sum + (s.quarterlyGrade as number), 0) / gradesWithValues.length)
            : null;
          bestSub = sorted.find((s) => s.quarterlyGrade !== null) || sorted[0];
        } else {
          // Single term: use the current term's grade
          const termRank = parseInt(term.replace("T", ""), 10);
          const currentTermSub = sorted.find((s) => s.rotationTermRank === termRank);
          const fallbackSub = sorted.find((s) => s.quarterlyGrade !== null);
          bestSub = currentTermSub || fallbackSub || sorted[0];
          mergedGrade = bestSub.quarterlyGrade;
        }

        mergedRotationRows.push({
          subjectId: bestSub.subjectId,
          subjectName: bestSub.rotationOutputLabel
            ? bestSub.rotationOutputLabel.charAt(0) + bestSub.rotationOutputLabel.slice(1).toLowerCase()
            : bestSub.subjectName,
          subjectCode: bestSub.rotationOutputLabel ?? bestSub.subjectCode,
          quarterlyGrade: mergedGrade,
          initialGrade: bestSub.initialGrade,
          writtenWorkPS: bestSub.writtenWorkPS,
          perfTaskPS: bestSub.perfTaskPS,
          quarterlyAssessPS: bestSub.quarterlyAssessPS,
          status: bestSub.status,
          rotationTermGroupId: bestSub.rotationTermGroupId,
          rotationTermRank: null,
          rotationOutputLabel: bestSub.rotationOutputLabel,
        });
      }

      const mergedSubjectGrades = [...standaloneRows, ...mergedRotationRows].sort((a, b) =>
        a.subjectName.localeCompare(b.subjectName)
      );
      const subjectGrades = mergeRotations
        ? mergedSubjectGrades
        : [...rawSubjectGrades].sort((a, b) => a.subjectName.localeCompare(b.subjectName));

      // Calculate average from available term/final grades
      const gradedSubjects = subjectGrades.filter(
        (sg) => sg.quarterlyGrade !== null && sg.quarterlyGrade !== undefined
      );
      const average =
        gradedSubjects.length > 0
          ? Math.round(
              gradedSubjects.reduce((sum, sg) => sum + (sg.quarterlyGrade as number), 0) /
                gradedSubjects.length
            )
          : null;

      return {
        studentId: enrollment.studentId,
        firstName: enrollment.student.firstName,
        lastName: enrollment.student.lastName,
        middleName: enrollment.student.middleName,
        lrn: enrollment.student.lrn,
        enrollmentStatus: enrollment.status,
        subjects: subjectGrades,
        average,
        totalSubjects: subjectGrades.length,
        gradedSubjects: gradedSubjects.length,
      };
    });

    res.json({ sectionId, term, students });
  } catch (error) {
    logger.error("Error getting student grades:", error);
    res.status(500).json({ message: "Failed to get student grades" });
  }
});

// Get single student details
router.get("/student/:studentId", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const studentId = req.params.studentId as string;

    const student = await prisma.student.findUnique({
      where: { id: studentId },
      include: {
        enrollments: {
          include: {
            section: true
          },
          orderBy: { schoolYear: 'desc' }
        }
      }
    });

    if (!student) {
      res.status(404).json({ message: "Student not found" });
      return;
    }

    res.json({ student });
  } catch (error) {
    logger.error("Error fetching student:", error);
    res.status(500).json({ message: "Failed to fetch student" });
  }
});

// Get sections list — also tries to include EnrollPro numeric IDs for roster viewer
router.get("/sections", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const { schoolYear, gradeLevel } = req.query;
    const currentSchoolYear = (schoolYear as string) || await resolveCurrentSchoolYearLabel();

    const whereClause: any = { schoolYear: currentSchoolYear, isPlaceholder: false };
    if (gradeLevel && gradeLevel !== "all") {
      whereClause.gradeLevel = gradeLevel;
    }

    const sections = await prisma.section.findMany({
      where: whereClause,
      include: {
        adviser: {
          include: { user: true }
        },
        _count: {
          select: { 
            enrollments: {
              where: { status: "ENROLLED" }
            }
          }
        }
      },
      orderBy: [
        { gradeLevel: 'asc' },
        { name: 'asc' }
      ]
    });

    // Also fetch EnrollPro sections to map their numeric IDs (needed for roster viewer)
    const epSectionNameToId = new Map<string, number>();
    try {
      const resolvedSY = await resolveEnrollProSchoolYear(currentSchoolYear);
      const epSections = await getCachedIntegrationV1Sections(resolvedSY.id);
      for (const ep of epSections) {
        if (ep.name && ep.id) {
          epSectionNameToId.set(String(ep.name), Number(ep.id));
        }
      }
    } catch {
      // EnrollPro unreachable — roster viewer will show error when it tries
    }

    res.json(sections.map(s => ({
      id: s.id,
      name: s.name,
      gradeLevel: s.gradeLevel,
      schoolYear: s.schoolYear,
      program: s.program,
      adviser: s.adviser
        ? `${s.adviser.user.firstName} ${s.adviser.user.lastName}`
        : null,
      _count: s._count,
      enrollProId: epSectionNameToId.get(s.name) ?? null, // numeric EnrollPro section ID for roster
    })));
  } catch (error) {
    logger.error("Error fetching sections:", error);
    res.status(500).json({ message: "Failed to fetch sections" });
  }
});

// Section Roster — fetch learners for a section from EnrollPro
router.get("/section-roster/:enrollProId", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = req.user;
    if (!user || user.role !== "REGISTRAR") {
      res.status(403).json({ message: "Access denied. Registrar only." });
      return;
    }

    const enrollProId = Number(req.params.enrollProId);
    if (!Number.isFinite(enrollProId) || enrollProId <= 0) {
      res.status(400).json({ message: "Invalid EnrollPro section ID." });
      return;
    }

    const { learners, stale, ageMs } = await getSectionRosterWithStatus(enrollProId);
    res.json({
      section: { enrollProId },
      learners,
      total: learners.length,
      stale,
      ageMs,
    });
  } catch (error: any) {
    logger.error("[registrar/section-roster]", error.message);
    res.status(500).json({ message: error.message ?? "Failed to fetch roster from EnrollPro." });
  }
});

} // end registerMainRoutes

// ── Alumni classification predicate (testable pure function) ─────────────────
// Determines whether a student's latest enrollment qualifies them as alumni.
// Exported for unit testing; no behavior change to the route.
export interface EnrollmentRecord {
  studentId: string;
  promotionStatus: string | null;
  status: string;
  schoolYear: string;
}

export function isStudentAlumni(
  latestEnrollment: EnrollmentRecord,
  allEnrollments: EnrollmentRecord[],
  currentlyEnrolled: Set<string>,
  currentSchoolYear: string,
): boolean {
  // Currently enrolled students are never alumni. The route builds this set
  // from any current-year ENROLLED row, so a same-year section move does not
  // leak a superseded DROPPED row into the alumni list.
  if (currentlyEnrolled.has(latestEnrollment.studentId)) {
    return false;
  }
  // JHS completers are always alumni
  if (latestEnrollment.promotionStatus === "JHS_COMPLETER") return true;
  // A terminal status on the latest enrollment is the lifecycle outcome, even if
  // a stale promotion result (PROMOTED/RETAINED, recorded before the learner
  // transferred out) is still attached to the row.
  const statusIsTerminal =
    latestEnrollment.status === "TRANSFERRED" || latestEnrollment.status === "DROPPED";
  // PROMOTED/CONDITIONALLY_PROMOTED/RETAINED without current-year enrollment
  // are awaiting re-enrollment, not alumni — unless they have a terminal enrollment.
  // Students with null promotionStatus + ENROLLED status are also awaiting
  // re-enrollment (e.g. after EnrollPro rollover where EOSY wasn't finalized in SMART).
  const ps = latestEnrollment.promotionStatus;
  const isContinuing = ps === "PROMOTED" || ps === "CONDITIONALLY_PROMOTED" || ps === "RETAINED";
  const isPendingPromotion = ps === null && latestEnrollment.status === "ENROLLED";
  if (!statusIsTerminal && (isContinuing || isPendingPromotion)) {
    const hasTerminal = allEnrollments.some(
      (e) =>
        e.studentId === latestEnrollment.studentId &&
        e.schoolYear > latestEnrollment.schoolYear &&
        (e.status === "TRANSFERRED" || e.status === "DROPPED"),
    );
    if (!hasTerminal) return false;
  }
  return true;
}
