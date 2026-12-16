/**
 * grades-sub/aims.ts — AIMS integration endpoints for the teacher ledger.
 */

import { Router, Response } from "express";
import { AuditAction, AuditSeverity, Prisma, Term } from "@prisma/client";
import { prisma } from "../../lib/prisma";
import { authenticateToken, AuthRequest, authorizeRoles } from "../../middleware/auth";
import { createAuditLog } from "../../lib/audit";
import { logger } from "../../lib/logger";
import { validate } from "../../middleware/validate";
import { syncCache } from "../../lib/syncCache";
import {
  isAimsConfigured,
  getAimsPublicScores,
  getAimsPublicCourses,
  AimsError,
  type AimsCourseSummary,
} from "../../lib/aimsClient";
import { aimsLinkSchema, aimsImportSchema, aimsResyncSchema } from "../../schemas/aims";
import {
  resolveCurrentTerm,
  isHomeroomGuidanceSubjectCode,
} from "./helpers";
import { checkGradeEditLocks, hasApprovedEditRequest } from "../../lib/gradeLocks";
import { getWriteBlock } from "../../lib/gradeFinalization";
import { assertTermWriteAction, sendTermWriteDenial } from "../../lib/termWriteGuard";
import { importAimsScoresToGrades } from "../../lib/aimsImport";
import { applyAimsUpdates, computeAimsDrift, countPendingAimsUpdates } from "../../lib/aimsResync";
import { computeCourseWarnings, rankCoursesForAssignment } from "../../lib/aimsCourseMatch";
import {
  computePendingAssessments,
  ledgerAimsAssessmentIds,
  overCapacityAssessments,
} from "../../lib/aimsLedgerState";
import { MAX_PT_COLUMNS, MAX_WW_COLUMNS } from "../../lib/assessmentColumns";

const VALID_TERMS = ["T1", "T2", "T3"] as const;

type AimsWriteAssignment = Prisma.ClassAssignmentGetPayload<{
  include: { subject: true; section: true };
}>;

export async function resolveAimsWriteContext(
  req: AuthRequest,
  classAssignmentId: string,
  term: Term,
): Promise<
  | { teacher: { id: string; userId: string }; classAssignment: AimsWriteAssignment }
  | { error: { status: number; body: Record<string, unknown> } }
> {
  const teacher = await prisma.teacher.findUnique({ where: { userId: req.user?.id } });
  if (!teacher) return { error: { status: 404, body: { message: "Teacher profile not found" } } };

  const classAssignment = await prisma.classAssignment.findFirst({
    // D6: the owner or the temporary substitute may import AIMS scores, matching
    // the manual grade routes. Linking/unlinking the AIMS course stays owner-only.
    where: {
      id: classAssignmentId,
      OR: [{ teacherId: teacher.id }, { coverTeacherId: teacher.id }],
    },
    include: { subject: true, section: true },
  });
  if (!classAssignment) return { error: { status: 403, body: { message: "Not authorized for this class" } } };

  if (classAssignment.isActive === false) {
    return {
      error: {
        status: 403,
        body: {
          code: "ASSIGNMENT_ARCHIVED",
          message: classAssignment.archivedReason === "ATLAS_REASSIGNED"
            ? "This class was transferred to another teacher."
            : "This class assignment is no longer active.",
        },
      },
    };
  }

  if (isHomeroomGuidanceSubjectCode(classAssignment.subject.code)) {
    return { error: { status: 400, body: { message: "Cannot import grades for HG." } } };
  }

  // FIX-03b: fail closed on an unverifiable / not-yet-active term before any
  // score write. Runs before the past-term comparison.
  const termDenial = await assertTermWriteAction(term);
  if (termDenial) {
    return { error: { status: 423, body: { ...termDenial } } };
  }

  const sampleGrade = await prisma.grade.findFirst({
    where: { classAssignmentId, term },
    select: { isArchived: true },
  });
  const lockBlock = await checkGradeEditLocks({
    teacherUserId: teacher.userId,
    schoolYearLabel: classAssignment.schoolYear,
    term,
    isArchived: sampleGrade?.isArchived ?? false,
    classAssignmentId,
  });
  if (lockBlock) {
    return { error: { status: 403, body: { code: lockBlock.code, message: lockBlock.message } } };
  }

  const termOrder: Record<string, number> = { T1: 1, T2: 2, T3: 3 };
  const currentTerm = await resolveCurrentTerm();
  const currentTermNum = termOrder[currentTerm] ?? 1;
  const requestTermNum = termOrder[term] ?? 0;
  if (requestTermNum > 0 && requestTermNum !== currentTermNum) {
    const hasEditAccess = await hasApprovedEditRequest(
      teacher.userId,
      term,
      classAssignment.schoolYear,
      classAssignmentId,
    );
    if (!hasEditAccess) {
      const relation = requestTermNum < currentTermNum ? "past" : "future";
      return { error: { status: 403, body: { message: `Cannot edit grades for ${term} (${relation} term).` } } };
    }
  }

  const finalizationBlock = await getWriteBlock({
    teacherUserId: teacher.userId,
    classAssignmentId,
    term,
    schoolYear: classAssignment.schoolYear,
  });
  if (finalizationBlock) return { error: { status: 403, body: finalizationBlock as any } };

  return { teacher: { id: teacher.id, userId: teacher.userId }, classAssignment };
}

export default function registerAims(router: Router): void {

  // One import per class+term at a time. Allocation is computed from a snapshot,
  // so concurrent imports (two tabs, owner + cover teacher) could interleave.
  const activeAimsImports = new Set<string>();

  // GET /aims-scores/:classAssignmentId?term=T1
  router.get(
    "/aims-scores/:classAssignmentId",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const classAssignmentId = String(req.params.classAssignmentId);
        const termRaw = String(req.query.term ?? "T1");

        // P2-3: Validate term
        if (!VALID_TERMS.includes(termRaw as any)) {
          res.status(400).json({ message: "Invalid term. Must be T1, T2, or T3." });
          return;
        }
        const term = termRaw as Term;

        const teacher = await prisma.teacher.findUnique({
          where: { userId: req.user?.id },
        });
        if (!teacher) { res.status(404).json({ message: "Teacher profile not found" }); return; }

        const classAssignment = await prisma.classAssignment.findFirst({
          where: { id: classAssignmentId, teacherId: teacher.id },
          include: { section: { select: { name: true } }, subject: { select: { name: true } } },
        });
        if (!classAssignment) { res.status(403).json({ message: "Not authorized for this class" }); return; }

        const linked = !!classAssignment.aimsCourseId;

        if (!linked) {
          res.json({
            linked: false, course: null, weights: null, lastSyncedAt: null,
            aimsOffline: !isAimsConfigured(), unmatchedStudents: [], assessments: [], rows: [], warnings: [],
            pendingUpdates: 0,
            pendingAssessmentCount: 0,
            overCapacityAssessmentIds: [],
            assessmentCapacity: { ww: MAX_WW_COLUMNS, pt: MAX_PT_COLUMNS },
          });
          return;
        }

        const courseId = classAssignment.aimsCourseId!;

        // P2-2: Cache-miss refetch for course metadata
        let courseMeta = syncCache.get<any>(`aims:course:${courseId}`);
        let courseWeights: { ww: number; pt: number } | null = null;

        if (!courseMeta) {
          // Try to refetch and re-populate cache
          try {
            const refetchData = await getAimsPublicScores(courseId);
            if (refetchData) {
              courseMeta = refetchData.course;
              courseWeights = refetchData.weights;
              syncCache.set(`aims:course:${courseId}`, courseMeta, 3600_000);
              syncCache.set(`aims:weights:${courseId}`, courseWeights, 3600_000);
            }
          } catch {
            // Degrade to stub — non-fatal
          }
        }

        // Read weights from cache if not already fetched
        if (!courseWeights) {
          courseWeights = syncCache.get<any>(`aims:weights:${courseId}`) ?? null;
        }

        const scores = await prisma.aimsScore.findMany({
          where: { classAssignmentId, term },
          include: { student: { select: { id: true, firstName: true, lastName: true } } },
          orderBy: { assessmentTitle: "asc" },
        });

        // Ledger-derived import state: `importedAt` is provenance only, so a
        // removed column / cleared cell / deleted grade row must not keep
        // reporting the score as imported.
        const ledgerGrades = await prisma.grade.findMany({
          where: { classAssignmentId, term },
          select: {
            studentId: true,
            writtenWorkScores: true,
            perfTaskScores: true,
            quarterlyAssessScore: true,
            qaSource: true,
            qaAssessmentId: true,
          },
        });
        const ledgerByStudent = new Map(ledgerGrades.map((g) => [g.studentId, g]));
        const expectedPointsByAssessment = new Map<string, number | null>();
        for (const s of scores) {
          if (!expectedPointsByAssessment.has(s.assessmentId) || expectedPointsByAssessment.get(s.assessmentId) === null) {
            expectedPointsByAssessment.set(s.assessmentId, s.importedPointsEarned);
          }
        }
        const ledgerIdsByStudent = new Map(
          ledgerGrades.map((g) => [g.studentId, ledgerAimsAssessmentIds(g, expectedPointsByAssessment)]),
        );

        const assessmentMap = new Map<string, { assessmentId: string; title: string; type: string; category: string; maxPoints: number }>();
        for (const s of scores) {
          if (!assessmentMap.has(s.assessmentId)) {
            assessmentMap.set(s.assessmentId, {
              assessmentId: s.assessmentId, title: s.assessmentTitle,
              type: s.type, category: s.category, maxPoints: s.maxPoints,
            });
          }
        }
        const assessments = Array.from(assessmentMap.values()).sort((a, b) => {
          if (a.category !== b.category) return a.category === "WW" ? -1 : 1;
          return a.title.localeCompare(b.title);
        });

        const studentMap = new Map<string, { studentId: string; firstName: string; lastName: string; scores: any[] }>();
        for (const s of scores) {
          const ledgerIds = ledgerIdsByStudent.get(s.studentId);
          const inLedger = ledgerIds?.has(s.assessmentId) ?? false;
          let entry = studentMap.get(s.studentId);
          if (!entry) {
            entry = { studentId: s.studentId, firstName: s.student.firstName, lastName: s.student.lastName, scores: [] };
            studentMap.set(s.studentId, entry);
          }
          entry.scores.push({
            assessmentId: s.assessmentId, pointsEarned: s.pointsEarned, maxPoints: s.maxPoints,
            score: s.score, isRemedial: s.isRemedial, attemptNumber: s.attemptNumber,
            gradedAt: s.gradedAt?.toISOString() ?? null,
            // Derived: present in the ledger ⇒ imported (fall back to the sync
            // time for rows written before stamping existed).
            importedAt: inLedger ? (s.importedAt?.toISOString() ?? s.syncedAt.toISOString()) : null,
          });
        }
        const rows = Array.from(studentMap.values());

        const pendingAssessments = computePendingAssessments(scores, ledgerByStudent, expectedPointsByAssessment);
        // Capacity is class-wide: count every staged assessment in the
        // category, then report only those still missing from at least one
        // learner's ledger. Filtering the input to missing rows first would
        // make 2 over-cap rows look like they fit under the cap of 5.
        const pendingIds = new Set(pendingAssessments.map((a) => a.assessmentId));
        const overCapacityAssessmentIds = overCapacityAssessments(scores, {
          ww: MAX_WW_COLUMNS,
          pt: MAX_PT_COLUMNS,
        }).filter((id) => pendingIds.has(id));

        const lastSyncAgg = await prisma.aimsScore.aggregate({
          where: { classAssignmentId },
          _max: { syncedAt: true },
        });
        const lastSyncedAt = lastSyncAgg._max?.syncedAt?.toISOString() ?? null;
        const pendingUpdates = await countPendingAimsUpdates(classAssignmentId, term);

        const { getLastUnifiedSyncResult } = await import("../../lib/syncCoordinator");
        const lastResult = getLastUnifiedSyncResult();
        const unmatchedStudents = (lastResult?.aims?.unmatched ?? [])
          .filter((u: any) => u.classAssignmentId === classAssignmentId)
          .map((u: any) => ({ enrollproId: u.enrollproId, studentName: u.studentName, studentEmail: u.studentEmail }));

        // P2-7: Persistent warnings (recomputed on every GET, not just link-time)
        const warnings = courseMeta
          ? computeCourseWarnings(
              { schoolYear: courseMeta.schoolYear, sectionName: courseMeta.sectionName, subject: courseMeta.subject },
              { schoolYear: classAssignment.schoolYear, sectionName: classAssignment.section?.name, subjectName: classAssignment.subject?.name },
            )
          : [];

        res.json({
          linked: true,
          course: courseMeta ?? { id: courseId, name: "Unknown", code: "", subject: "", gradeLevel: "", sectionName: "", schoolYear: "" },
          weights: courseWeights, lastSyncedAt,
          aimsOffline: !isAimsConfigured() || (lastResult?.aims?.status === "offline"),
          unmatchedStudents, assessments, rows, warnings, pendingUpdates,
          pendingAssessmentCount: pendingAssessments.length,
          overCapacityAssessmentIds,
          assessmentCapacity: { ww: MAX_WW_COLUMNS, pt: MAX_PT_COLUMNS },
        });
      } catch (error) {
        logger.error("Error fetching AIMS scores:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // GET /grades/aims-courses (P2-6: course picker)
  router.get(
    "/aims-courses",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        if (!isAimsConfigured()) {
          res.json({ courses: [], scope: "none", suggestedCourseId: null });
          return;
        }

        const user = await prisma.user.findUnique({ where: { id: req.user?.id }, select: { email: true } });
        const teacher = await prisma.teacher.findUnique({
          where: { userId: req.user?.id },
          select: { id: true, employeeId: true },
        });
        const employeeId = teacher?.employeeId?.trim();

        // Optional class context — used to rank/preselect the best course for the class.
        const classAssignmentId = typeof req.query.classAssignmentId === "string" ? req.query.classAssignmentId : undefined;
        let assignment: { schoolYear: string; sectionName: string | null; subjectName: string | null; gradeLevel: string | null } | null = null;
        if (classAssignmentId && teacher) {
          const classAssignment = await prisma.classAssignment.findFirst({
            where: { id: classAssignmentId, teacherId: teacher.id },
            include: {
              section: { select: { name: true, gradeLevel: true } },
              subject: { select: { name: true } },
            },
          });
          if (classAssignment) {
            assignment = {
              schoolYear: classAssignment.schoolYear,
              sectionName: classAssignment.section?.name ?? null,
              subjectName: classAssignment.subject?.name ?? null,
              gradeLevel: classAssignment.section?.gradeLevel ?? null,
            };
          }
        }

        // Resolve current school year for scoping
        const { getActiveSchoolYearLabel } = await import("../../lib/schoolYearResolver");
        let schoolYear: string;
        try {
          schoolYear = await getActiveSchoolYearLabel();
        } catch {
          // No active school year — fail-soft
          res.json({ courses: [], scope: "none", suggestedCourseId: null });
          return;
        }

        // WARNING: AIMS AND-combines teacherUsername + teacherEmail when both are passed.
        // We want either-or matching, so these must be sequential separate calls.
        // NEVER send both in the same getAimsPublicCourses() call.

        let courses: AimsCourseSummary[] = [];
        let scope: "teacher" | "school" | "none" = "none";

        // 1st try: match by employee number (teacherUsername)
        if (employeeId) {
          courses = await getAimsPublicCourses({ teacherUsername: employeeId, schoolYear });
          if (courses.length > 0) scope = "teacher";
        }

        // 2nd try: match by email (catches legacy null-username accounts)
        if (courses.length === 0 && user?.email) {
          courses = await getAimsPublicCourses({ teacherEmail: user.email, schoolYear });
          if (courses.length > 0) scope = "teacher";
        }

        // 3rd try: school-wide fallback
        if (courses.length === 0) {
          courses = await getAimsPublicCourses({ schoolYear });
          if (courses.length > 0) scope = "school";
        }

        if (!assignment) {
          res.json({ courses, scope, suggestedCourseId: null });
          return;
        }

        const ranked = rankCoursesForAssignment(courses, assignment);
        res.json({ courses: ranked.courses, scope, suggestedCourseId: ranked.suggestedCourseId });
      } catch (error) {
        logger.error("Error fetching AIMS courses:", error);
        res.json({ courses: [], scope: "none", suggestedCourseId: null }); // Fail-soft
      }
    }
  );

  // POST /aims-link/:classAssignmentId  (body: { aimsCourseId })
  router.post(
    "/aims-link/:classAssignmentId",
    authenticateToken,
    authorizeRoles("TEACHER"),
    validate(aimsLinkSchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const classAssignmentId = String(req.params.classAssignmentId);
        const { aimsCourseId } = req.body;

        const teacher = await prisma.teacher.findUnique({ where: { userId: req.user?.id } });
        if (!teacher) { res.status(404).json({ message: "Teacher profile not found" }); return; }

        const classAssignment = await prisma.classAssignment.findFirst({
          where: { id: classAssignmentId, teacherId: teacher.id },
          include: { section: { select: { name: true } }, subject: { select: { name: true } } },
        });
        if (!classAssignment) { res.status(403).json({ message: "Not authorized for this class" }); return; }

        let scoresData;
        try {
          scoresData = await getAimsPublicScores(aimsCourseId);
        } catch (err) {
          if (err instanceof AimsError && err.statusCode === 404) {
            res.status(400).json({ message: "AIMS course not found" }); return;
          }
          if (err instanceof AimsError && err.statusCode === 503) {
            res.status(503).json({ message: "AIMS integration not configured (EXTERNAL_API_KEY missing on AIMS)." }); return;
          }
          throw err;
        }
        if (!scoresData) { res.status(400).json({ message: "AIMS course not found" }); return; }

        // P2-7: Compute warnings for the response
        const warnings = computeCourseWarnings(
          { schoolYear: scoresData.course.schoolYear, sectionName: scoresData.course.sectionName, subject: scoresData.course.subject },
          { schoolYear: classAssignment.schoolYear, sectionName: classAssignment.section?.name, subjectName: classAssignment.subject?.name },
        );

        await prisma.classAssignment.update({ where: { id: classAssignmentId }, data: { aimsCourseId } });
        syncCache.set(`aims:course:${aimsCourseId}`, scoresData.course, 3600_000);
        syncCache.set(`aims:weights:${aimsCourseId}`, scoresData.weights, 3600_000);

        const user = await prisma.user.findUnique({ where: { id: req.user?.id } });
        if (user) {
          await createAuditLog(
            AuditAction.UPDATE,
            { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
            `AIMS Course Link: ${classAssignment.subject?.name} — ${classAssignment.section?.name}`,
            "Grades", `Linked AIMS course ${aimsCourseId} to class assignment ${classAssignmentId}`,
            req.ip as string, AuditSeverity.INFO, classAssignmentId,
          );
        }

        // P2-1: Sync staging rows before responding. The teacher is taken
        // straight to the import step after linking, so the assessments must
        // already exist — a fire-and-forget sync raced that refetch and left
        // the import list empty.
        let syncedScores = 0;
        try {
          const { syncAimsScoresForAssignment } = await import("../../lib/aimsScoreSync");
          const syncResult = await syncAimsScoresForAssignment(classAssignmentId);
          syncedScores = syncResult.scoresUpserted;
        } catch (err: any) {
          logger.warn(`[AIMS Link] Immediate sync failed: ${err.message}`);
        }

        res.json({ success: true, warnings, syncedScores });
      } catch (error) {
        logger.error("Error linking AIMS course:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // DELETE /aims-link/:classAssignmentId
  router.delete(
    "/aims-link/:classAssignmentId",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const classAssignmentId = String(req.params.classAssignmentId);

        const teacher = await prisma.teacher.findUnique({ where: { userId: req.user?.id } });
        if (!teacher) { res.status(404).json({ message: "Teacher profile not found" }); return; }

        const classAssignment = await prisma.classAssignment.findFirst({
          where: { id: classAssignmentId, teacherId: teacher.id },
          include: { section: { select: { name: true } }, subject: { select: { name: true } } },
        });
        if (!classAssignment) { res.status(403).json({ message: "Not authorized for this class" }); return; }

        await prisma.classAssignment.update({ where: { id: classAssignmentId }, data: { aimsCourseId: null } });

        const user = await prisma.user.findUnique({ where: { id: req.user?.id } });
        if (user) {
          await createAuditLog(
            AuditAction.UPDATE,
            { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
            `AIMS Course Unlink: ${classAssignment.subject?.name} — ${classAssignment.section?.name}`,
            "Grades", `Unlinked AIMS course from class assignment ${classAssignmentId}`,
            req.ip as string, AuditSeverity.INFO, classAssignmentId,
          );
        }

        res.json({ success: true });
      } catch (error) {
        logger.error("Error unlinking AIMS course:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // POST /aims-import/:classAssignmentId  (body: { term, assessmentIds? })
  router.post(
    "/aims-import/:classAssignmentId",
    authenticateToken,
    authorizeRoles("TEACHER"),
    validate(aimsImportSchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
      const classAssignmentId = String(req.params.classAssignmentId);
      const { term, assessmentIds } = req.body as { term: Term; assessmentIds?: string[] };

      const importKey = `${classAssignmentId}:${term}`;
      if (activeAimsImports.has(importKey)) {
        res.status(409).json({
          message: "An AIMS import is already running for this class and term. Wait for it to finish.",
        });
        return;
      }
      activeAimsImports.add(importKey);

      try {
        const ctx = await resolveAimsWriteContext(req, classAssignmentId, term);
        if ("error" in ctx) { res.status(ctx.error.status).json(ctx.error.body); return; }

        // Delegate to lib (guards above, data work below)
        const result = await importAimsScoresToGrades({
          classAssignmentId,
          term,
          assessmentIds,
          teacherId: ctx.teacher.id,
          teacherUserId: ctx.teacher.userId,
        });

        res.json(result);
      } catch (error) {
        logger.error("Error importing AIMS scores:", error);
        res.status(500).json({ message: "Internal server error" });
      } finally {
        activeAimsImports.delete(importKey);
      }
    }
  );

  // GET /aims-changes/:classAssignmentId?term=T1 — diff imported ledger vs current AIMS
  router.get(
    "/aims-changes/:classAssignmentId",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const classAssignmentId = String(req.params.classAssignmentId);
        const termRaw = String(req.query.term ?? "T1");
        if (!VALID_TERMS.includes(termRaw as any)) {
          res.status(400).json({ message: "Invalid term. Must be T1, T2, or T3." });
          return;
        }
        const term = termRaw as Term;

        const teacher = await prisma.teacher.findUnique({ where: { userId: req.user?.id } });
        if (!teacher) { res.status(404).json({ message: "Teacher profile not found" }); return; }

        const classAssignment = await prisma.classAssignment.findFirst({
          where: { id: classAssignmentId, teacherId: teacher.id },
          select: { aimsCourseId: true },
        });
        if (!classAssignment) { res.status(403).json({ message: "Not authorized for this class" }); return; }

        if (!classAssignment.aimsCourseId) {
          res.json({ linked: false, term, checkedAt: new Date().toISOString(), lastSyncedAt: null, changes: [] });
          return;
        }

        const report = await computeAimsDrift(classAssignmentId, term);
        res.json({ linked: true, term, ...report });
      } catch (error) {
        logger.error("Error computing AIMS changes:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // POST /aims-resync/:classAssignmentId — apply reviewed AIMS score updates
  router.post(
    "/aims-resync/:classAssignmentId",
    authenticateToken,
    authorizeRoles("TEACHER"),
    validate(aimsResyncSchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const classAssignmentId = String(req.params.classAssignmentId);
        const { term, changes } = req.body as {
          term: Term;
          changes: Array<{ studentId: string; assessmentId: string }>;
        };

        const ctx = await resolveAimsWriteContext(req, classAssignmentId, term);
        if ("error" in ctx) { res.status(ctx.error.status).json(ctx.error.body); return; }

        const result = await applyAimsUpdates({
          classAssignmentId,
          term,
          changes,
          teacherId: ctx.teacher.id,
          teacherUserId: ctx.teacher.userId,
        });

        res.json(result);
      } catch (error) {
        logger.error("Error resyncing AIMS scores:", error);
        res.status(500).json({ message: "Internal server error" });
      }
    }
  );

  // POST /aims-sync/:classAssignmentId — "Refresh from AIMS" button
  // In-memory 60s per-class cooldown
  const syncCooldowns = new Map<string, number>();
  const COOLDOWN_MS = 60_000;

  router.post(
    "/aims-sync/:classAssignmentId",
    authenticateToken,
    authorizeRoles("TEACHER"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const classAssignmentId = String(req.params.classAssignmentId);

        // Cooldown check
        const lastSync = syncCooldowns.get(classAssignmentId) ?? 0;
        if (Date.now() - lastSync < COOLDOWN_MS) {
          res.status(429).json({ message: "Synced recently — try again in a moment" });
          return;
        }

        const teacher = await prisma.teacher.findUnique({
          where: { userId: req.user?.id },
        });
        if (!teacher) { res.status(404).json({ message: "Teacher profile not found" }); return; }

        const classAssignment = await prisma.classAssignment.findFirst({
          where: { id: classAssignmentId, teacherId: teacher.id },
          select: { aimsCourseId: true },
        });
        if (!classAssignment) { res.status(403).json({ message: "Not authorized for this class" }); return; }

        if (!classAssignment.aimsCourseId) {
          res.status(400).json({ message: "No AIMS course linked" });
          return;
        }

        // FIX-03b: staging writes still require an active, verified term.
        const termDenial = await assertTermWriteAction();
        if (termDenial) { sendTermWriteDenial(res, termDenial); return; }

        // Set cooldown before sync to prevent concurrent hammering
        syncCooldowns.set(classAssignmentId, Date.now());

        const { syncAimsScoresForAssignment } = await import("../../lib/aimsScoreSync");
        const result = await syncAimsScoresForAssignment(classAssignmentId);

        res.json({
          status: 'ok' as const,
          scoresUpserted: result.scoresUpserted,
          unmatchedCount: result.unmatched.length,
        });
      } catch (error) {
        logger.error("Error syncing AIMS scores:", error);
        // Fail-soft: AIMS offline is a known state, not a 500
        res.json({
          status: 'offline' as const,
          scoresUpserted: 0,
          unmatchedCount: 0,
        });
      }
    }
  );
}
