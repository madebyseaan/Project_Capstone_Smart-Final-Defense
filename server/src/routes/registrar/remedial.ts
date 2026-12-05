/**
 * remedial.ts — Remedial class CRUD routes.
 *
 * All routes are REGISTRAR-only.
 * Remedial records are SMART-local (never pushed to EnrollPro).
 */

import { Router, Request, Response } from "express";
import { authenticateToken, AuthRequest } from "../../middleware/auth";
import { serviceAuth } from "../../middleware/serviceAuth";
import { validate } from "../../middleware/validate";
import {
  remedialUpdateSchema,
  remedialCompleteSchema,
  remedialManualCreateSchema,
  remedialPendingQuerySchema,
  remedialSyncSchema,
  remedialDeferSchema,
  remedialHistoryQuerySchema,
} from "../../schemas/remedial";
import { prisma } from "../../lib/prisma";
import { createAuditLog } from "../../lib/audit";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { completeRemedial, buildCertificate, computeRfg, determineOutcome, syncBackSubjectsFromEnrollPro, deferRemedialCycles, reconcileRemedialRows, getRemedialRolloverBlock } from "../../lib/remedial";
import { logger } from "../../lib/logger";

export default function registerRemedialRoutes(router: Router): void {

// GET /registrar/remedial/pending — open remedial cycles for learners enrolled
// in the selected school year.
//
// Enrollment-gated (rule R1/R2): a learner only appears once they are enrolled
// in the selected SY. Rows stay owned by the failed-year enrollment (SF10), so
// the response carries both ids plus the cycle year.
router.get("/remedial/pending", authenticateToken, validate(remedialPendingQuerySchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const { schoolYear, gradeLevel, page, limit } = req.query as {
      schoolYear?: string;
      gradeLevel?: string;
      page?: string;
      limit?: string;
    };

    let effectiveSY = schoolYear;
    if (!effectiveSY) {
      const { getActiveSchoolYearLabel } = await import("../../lib/schoolYearResolver");
      effectiveSY = await getActiveSchoolYearLabel();
    }

    const pageNum = Math.max(1, parseInt(page || "1", 10));
    const pageSize = Math.min(500, Math.max(1, parseInt(limit || "25", 10)));
    const skip = (pageNum - 1) * pageSize;

    // Students with at least one open cycle anywhere. Rows stay owned by the
    // failed-year enrollment, so this is a learner-level lookup, not a
    // relation filter on the current enrollment.
    const openRows = await prisma.remedialClass.findMany({
      where: { status: { in: ["PENDING", "DEFERRED"] } },
      select: { enrollment: { select: { studentId: true } } },
    });
    const openStudentIds = [...new Set(openRows.map((r) => r.enrollment.studentId))];

    const where: any = {
      schoolYear: effectiveSY,
      status: "ENROLLED",
      studentId: { in: openStudentIds },
    };
    if (gradeLevel) where.section = { gradeLevel };

    const [enrollments, total, cycleStudentRows] = await Promise.all([
      prisma.enrollment.findMany({
        where,
        include: { section: true, student: true },
        orderBy: { student: { lastName: "asc" } },
        skip,
        take: pageSize,
      }),
      prisma.enrollment.count({ where }),
      // Every learner in scope (not just this page) for server-side stats.
      prisma.enrollment.findMany({ where, select: { studentId: true } }),
    ]);

    const inScopeStudentIds = [...new Set(cycleStudentRows.map((e) => e.studentId))];

    const remedialRows = inScopeStudentIds.length === 0 ? [] : await prisma.remedialClass.findMany({
      where: {
        status: { in: ["PENDING", "DEFERRED"] },
        enrollment: { studentId: { in: inScopeStudentIds } },
      },
      include: {
        enrollment: { select: { id: true, studentId: true, schoolYear: true, promotionStatus: true } },
      },
      orderBy: { subjectName: "asc" },
    });

    const rowsByStudent = new Map<string, typeof remedialRows>();
    for (const rc of remedialRows) {
      const list = rowsByStudent.get(rc.enrollment.studentId) ?? [];
      list.push(rc);
      rowsByStudent.set(rc.enrollment.studentId, list);
    }

    const items: any[] = [];
    for (const e of enrollments) {
      const studentRows = rowsByStudent.get(e.studentId) ?? [];
      const byCycle = new Map<string, typeof remedialRows>();
      for (const rc of studentRows) {
        const list = byCycle.get(rc.schoolYear) ?? [];
        list.push(rc);
        byCycle.set(rc.schoolYear, list);
      }

      for (const [cycleSchoolYear, rows] of byCycle) {
        const owner = rows[0].enrollment;
        items.push({
          enrollmentId: e.id,
          cycleEnrollmentId: owner.id,
          cycleSchoolYear,
          studentId: e.studentId,
          lrn: e.student.lrn,
          firstName: e.student.firstName,
          lastName: e.student.lastName,
          middleName: e.student.middleName,
          sex: e.student.gender,
          gradeLevel: e.section.gradeLevel,
          section: { name: e.section.name },
          schoolYear: e.schoolYear,
          promotionStatus: owner.promotionStatus,
          remedialClasses: rows.map((rc) => ({
            id: rc.id,
            cycleEnrollmentId: rc.enrollment.id,
            cycleSchoolYear: rc.schoolYear,
            subjectCode: rc.subjectCode,
            subjectName: rc.subjectName,
            originalGrade: rc.originalGrade,
            remedialMark: rc.remedialMark,
            recomputedGrade: rc.recomputedGrade,
            outcome: rc.outcome,
            status: rc.status,
            conductedFrom: rc.conductedFrom,
            conductedTo: rc.conductedTo,
          })),
        });
      }
    }

    const cycleKeys = new Set(remedialRows.map((rc) => `${rc.enrollment.studentId}::${rc.schoolYear}`));

    // Rule R1 surface: learners EnrollPro/previous year says are CP but who are
    // NOT enrolled in this SY. Hidden from the table, reported as a count only.
    const [enrolledInSelected, pendingBefore] = await Promise.all([
      prisma.enrollment.findMany({
        where: { schoolYear: effectiveSY, status: "ENROLLED" },
        select: { studentId: true },
      }),
      prisma.remedialClass.findMany({
        where: { status: "PENDING", schoolYear: { lt: effectiveSY } },
        select: { enrollment: { select: { studentId: true } } },
      }),
    ]);
    const enrolledSet = new Set(enrolledInSelected.map((e) => e.studentId));
    const awaitingEnrollment = new Set(
      pendingBefore
        .filter((rc) => !enrolledSet.has(rc.enrollment.studentId))
        .map((rc) => rc.enrollment.studentId),
    ).size;

    res.json({
      items,
      meta: {
        total,
        page: pageNum,
        limit: pageSize,
        totalPages: Math.ceil(total / pageSize),
        schoolYear: effectiveSY,
        stats: {
          learners: inScopeStudentIds.length,
          cycles: cycleKeys.size,
          pendingRows: remedialRows.filter((rc) => rc.status === "PENDING").length,
          deferredRows: remedialRows.filter((rc) => rc.status === "DEFERRED").length,
          awaitingEnrollment,
        },
      },
    });
  } catch (err: any) {
    logger.error("[registrar/remedial/pending]", err.message);
    res.status(500).json({ message: "Failed to fetch pending remedial list" });
  }
});

// GET /registrar/remedial/history — remedial records for a given school year (read-only)
router.get("/remedial/history", authenticateToken, validate(remedialHistoryQuerySchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const { schoolYear, page, limit } = req.query as {
      schoolYear?: string;
      page?: string;
      limit?: string;
    };

    const pageNum = Math.max(1, parseInt(page || "1", 10));
    const pageSize = Math.min(100, Math.max(1, parseInt(limit || "25", 10)));
    const skip = (pageNum - 1) * pageSize;

    const where: any = {};
    if (schoolYear) where.schoolYear = schoolYear;

    const remedialRows = await prisma.remedialClass.findMany({
      where,
      include: {
        enrollment: {
          include: {
            student: true,
            section: true,
          },
        },
      },
      orderBy: { enrollment: { student: { lastName: "asc" } } },
      skip,
      take: pageSize,
    });

    const total = await prisma.remedialClass.count({ where });

    const enrollmentMap = new Map<string, any>();
    for (const rc of remedialRows) {
      const eid = rc.enrollmentId;
      if (!enrollmentMap.has(eid)) {
        enrollmentMap.set(eid, {
          enrollmentId: eid,
          studentId: rc.enrollment.studentId,
          lrn: rc.enrollment.student.lrn,
          firstName: rc.enrollment.student.firstName,
          lastName: rc.enrollment.student.lastName,
          middleName: rc.enrollment.student.middleName,
          sex: rc.enrollment.student.gender,
          gradeLevel: rc.enrollment.section.gradeLevel,
          section: { name: rc.enrollment.section.name },
          schoolYear: rc.schoolYear,
          promotionStatus: rc.enrollment.promotionStatus,
          remedialClasses: [],
        });
      }
      enrollmentMap.get(eid).remedialClasses.push({
        id: rc.id,
        subjectCode: rc.subjectCode,
        subjectName: rc.subjectName,
        originalGrade: rc.originalGrade,
        remedialMark: rc.remedialMark,
        recomputedGrade: rc.recomputedGrade,
        outcome: rc.outcome,
        status: rc.status,
        conductedFrom: rc.conductedFrom,
        conductedTo: rc.conductedTo,
      });
    }

    const items = Array.from(enrollmentMap.values());

    res.json({
      items,
      meta: {
        total,
        page: pageNum,
        limit: pageSize,
        totalPages: Math.ceil(total / pageSize),
      },
    });
  } catch (err: any) {
    logger.error("[registrar/remedial/history]", err.message);
    res.status(500).json({ message: "Failed to fetch remedial history" });
  }
});

// GET /registrar/remedial/rollover-block — EnrollPro pre-rollover guardrail.
// 200 { blocked: false } when clear; 409 { blocked: true, count, students } otherwise.
router.get("/remedial/rollover-block", serviceAuth, async (req: Request, res: Response): Promise<void> => {
  try {
    const { schoolYear } = req.query as { schoolYear?: string };
    const result = await getRemedialRolloverBlock(schoolYear);
    res.status(result.blocked ? 409 : 200).json(result);
  } catch (err: any) {
    logger.error("[registrar/remedial/rollover-block]", err.message);
    res.status(500).json({ message: "Failed to evaluate rollover block" });
  }
});

// POST /registrar/remedial/sync-from-enrollpro — pull back-subjects from EnrollPro
router.post("/remedial/sync-from-enrollpro", authenticateToken, validate(remedialSyncSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const { schoolYear } = req.body as { schoolYear?: string };
    let effectiveSY = schoolYear;
    if (!effectiveSY) {
      const { getActiveSchoolYearLabel } = await import("../../lib/schoolYearResolver");
      effectiveSY = await getActiveSchoolYearLabel();
    }

    const result = await syncBackSubjectsFromEnrollPro(
      effectiveSY,
      { id: user.id, name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username, role: user.role },
    );

    res.json({
      message: "Back-subjects sync complete",
      ...result,
    });
  } catch (err: any) {
    // Never report a transport/auth failure as "0 conditionally promoted".
    if (String(err?.message ?? "").startsWith("EnrollPro remedial feed unavailable")) {
      res.status(503).json({
        message: "EnrollPro is unreachable right now — the CP list could not be read. Nothing was changed.",
        detail: err.message,
      });
      return;
    }
    logger.error("[registrar/remedial/sync-from-enrollpro]", err.message);
    res.status(500).json({ message: "Failed to sync back-subjects from EnrollPro" });
  }
});

// POST /registrar/remedial/defer — carry open cycles to the next SY without
// completing them (escape hatch for learners who will not re-enroll).
router.post("/remedial/defer", authenticateToken, validate(remedialDeferSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const { schoolYear, studentIds } = req.body as { schoolYear?: string; studentIds?: string[] };
    let effectiveSY = schoolYear;
    if (!effectiveSY) {
      const { getActiveSchoolYearLabel } = await import("../../lib/schoolYearResolver");
      effectiveSY = await getActiveSchoolYearLabel();
    }

    const result = await deferRemedialCycles({
      schoolYear: effectiveSY,
      actor: { id: user.id, name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username, role: user.role },
      studentIds,
    });

    res.json({
      message: `Deferred ${result.rowsDeferred} remedial row(s) for ${result.studentsDeferred} learner(s)`,
      ...result,
    });
  } catch (err: any) {
    logger.error("[registrar/remedial/defer]", err.message);
    res.status(500).json({ message: "Failed to defer remedial cycles" });
  }
});

// POST /registrar/remedial/reconcile — remove orphaned PENDING rows (self-heal)
router.post("/remedial/reconcile", authenticateToken, validate(remedialSyncSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const { schoolYear } = req.body as { schoolYear?: string };
    const result = await reconcileRemedialRows({
      schoolYear,
      actor: { id: user.id, name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username, role: user.role },
    });
    res.json({
      message: `Reconciled: ${result.rowsDeleted} orphaned remedial row(s) removed, ${result.needsAttention.length} enrollment(s) need attention`,
      ...result,
    });
  } catch (err: any) {
    logger.error("[registrar/remedial/reconcile]", err.message);
    res.status(500).json({ message: "Failed to reconcile remedial records" });
  }
});

// PATCH /registrar/remedial/:id — update single remedial row (RCM, dates)
router.patch("/remedial/:id", authenticateToken, validate(remedialUpdateSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const id = String(req.params.id);
    const { remedialMark, conductedFrom, conductedTo } = req.body;

    const existing = await prisma.remedialClass.findUnique({ where: { id } });
    if (!existing) {
      res.status(404).json({ message: "Remedial record not found" });
      return;
    }
    // Marks are locked once COMPLETED; conducted dates remain editable so SF10 can be completed.
    if (existing.status === "COMPLETED" && remedialMark !== undefined) {
      res.status(400).json({ message: "Cannot edit the mark of a completed remedial record" });
      return;
    }

    const updated = await prisma.remedialClass.update({
      where: { id },
      data: {
        ...(remedialMark !== undefined ? { remedialMark } : {}),
        ...(conductedFrom ? { conductedFrom: new Date(`${conductedFrom}T00:00:00.000Z`) } : {}),
        ...(conductedTo ? { conductedTo: new Date(`${conductedTo}T00:00:00.000Z`) } : {}),
      },
    });

    await createAuditLog(
      AuditAction.UPDATE,
      user,
      `Remedial Update: ${existing.subjectName}`,
      "RemedialClass",
      `Updated ${existing.subjectName}: mark ${existing.remedialMark ?? "null"} -> ${remedialMark ?? existing.remedialMark ?? "null"}` +
        `${conductedFrom ? `, conductedFrom=${conductedFrom}` : ""}` +
        `${conductedTo ? `, conductedTo=${conductedTo}` : ""}`,
      req.ip,
      AuditSeverity.INFO,
      id
    );

    res.json({ message: "Remedial record updated", remedial: updated });
  } catch (err: any) {
    logger.error("[registrar/remedial/:id]", err.message);
    res.status(500).json({ message: "Failed to update remedial record" });
  }
});

// POST /registrar/remedial/:enrollmentId/complete — finalize remedial for enrollment
router.post("/remedial/:enrollmentId/complete", authenticateToken, validate(remedialCompleteSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const enrollmentId = req.params.enrollmentId as string;
    const { retentionOverride, conductedFrom, conductedTo, cycleSchoolYear } = req.body as {
      retentionOverride?: boolean;
      conductedFrom?: string;
      conductedTo?: string;
      cycleSchoolYear?: string;
    };

    const result = await completeRemedial(
      enrollmentId,
      { id: user.id, name: [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username, role: user.role },
      { retentionOverride, conductedFrom, conductedTo, cycleSchoolYear }
    );

    res.json({
      message: `Remedial completed: ${result.previousStatus} -> ${result.newStatus}`,
      ...result,
    });
  } catch (err: any) {
    if (err.message?.startsWith("MISSING_RCM")) {
      res.status(400).json({ message: err.message });
      return;
    }
    if (err.message === "ENROLLMENT_NOT_CONDITIONALLY_PROMOTED") {
      res.status(400).json({ message: "Enrollment is not conditionally promoted" });
      return;
    }
    if (err.message === "NO_PENDING_REMEDIAL_RECORDS") {
      res.status(400).json({ message: "No pending remedial records for this enrollment" });
      return;
    }
    if (err.message === "AMBIGUOUS_REMEDIAL_CYCLE") {
      res.status(409).json({ message: "This learner has open remedial cycles in more than one school year — specify the cycle year." });
      return;
    }
    logger.error("[registrar/remedial/complete]", err.message);
    res.status(500).json({ message: "Failed to complete remedial" });
  }
});

// POST /registrar/remedial/:enrollmentId/manual-create — escape hatch for manual entry
router.post("/remedial/:enrollmentId/manual-create", authenticateToken, validate(remedialManualCreateSchema), async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const enrollmentId = req.params.enrollmentId as string;
    const { subjectCode, subjectName, originalGrade } = req.body;

    const enrollment = await prisma.enrollment.findUnique({
      where: { id: enrollmentId },
      include: { section: true },
    });
    if (!enrollment) {
      res.status(404).json({ message: "Enrollment not found" });
      return;
    }

    if (enrollment.promotionStatus !== "CONDITIONALLY_PROMOTED") {
      res.status(400).json({ message: "Manual remedial records can only be created for conditionally promoted enrollments" });
      return;
    }

    const existing = await prisma.remedialClass.findUnique({
      where: { enrollmentId_subjectCode: { enrollmentId, subjectCode } },
    });
    if (existing) {
      res.status(409).json({ message: "Remedial record already exists for this subject" });
      return;
    }

    const remedial = await prisma.remedialClass.create({
      data: {
        enrollmentId,
        schoolYear: enrollment.schoolYear,
        gradeLevel: enrollment.section.gradeLevel,
        subjectCode,
        subjectName,
        originalGrade,
        status: "PENDING",
      },
    });

    await createAuditLog(
      AuditAction.CREATE,
      user,
      `Remedial Manual Create: ${subjectName}`,
      "RemedialClass",
      `Manually created remedial record for enrollment ${enrollmentId}: ${subjectName} (grade: ${originalGrade})`,
      req.ip,
      AuditSeverity.WARNING,
      remedial.id
    );

    res.status(201).json({ message: "Remedial record created", remedial });
  } catch (err: any) {
    logger.error("[registrar/remedial/manual-create]", err.message);
    res.status(500).json({ message: "Failed to create remedial record" });
  }
});

// GET /registrar/remedial/:enrollmentId/certificate — certificate data for print
router.get("/remedial/:enrollmentId/certificate", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  const user = req.user;
  if (!user || user.role !== "REGISTRAR") {
    res.status(403).json({ message: "Access denied. Registrar only." });
    return;
  }
  try {
    const enrollmentId = req.params.enrollmentId as string;
    const cert = await buildCertificate(enrollmentId);
    if (!cert) {
      res.status(404).json({ message: "No completed remedial records found" });
      return;
    }
    res.json(cert);
  } catch (err: any) {
    logger.error("[registrar/remedial/certificate]", err.message);
    res.status(500).json({ message: "Failed to build certificate" });
  }
});

}
