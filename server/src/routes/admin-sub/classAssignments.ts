import { Router, Response } from "express";
import { AuditAction, AuditSeverity, WorkloadType } from "@prisma/client";
import { authenticateToken, authorizeRoles, AuthRequest } from "../../middleware/auth";
import path from "path";
import fs from "fs";
import { prisma } from "../../lib/prisma";
import { createAuditLog } from "../../lib/audit";
import { getSyncStatus, runAtlasSync } from "../../lib/atlasSync";
import { checkCriticalDependencies } from "../../lib/syncCoordinator";
import { getEnrollProSyncStatus, runEnrollProSync } from "../../lib/enrollproSync";
import { getActiveSchoolYearLabel, invalidateSchoolYearCache } from "../../lib/schoolYearResolver";
import { readLiveSnapshot } from "../../lib/schoolSettingsSnapshot";
import { Prisma } from "@prisma/client";
import { logger } from "../../lib/logger";
import { toCoverPayload } from "../../lib/atlasCover";
import { archiveSchoolYear } from "../../lib/rollover";
import { validate } from "../../middleware/validate";
import {
  classAssignmentCreateSchema,
} from "../../schemas/admin";
import { requireAdmin, SF_FORM_LABELS, detectSfSheetMappings } from "./helpers";

export default function (router: Router) {
  // ── ATLAS Sync ─────────────────────────────────────────────────────────

  router.get("/atlas-sync/status", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response) => {
    res.json(getSyncStatus());
  });

  router.post("/atlas-sync/run", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response) => {
    // Fail-closed: Atlas ownership resolution depends on EnrollPro sections.
    const deps = await checkCriticalDependencies();
    if (!deps.enrollpro.online) {
      res.status(503).json({
        message: "Atlas sync skipped — EnrollPro offline (fail-closed)",
        result: null,
        dependencies: deps,
      });
      return;
    }
    const result = await runAtlasSync();
    res.json({ message: "Sync complete", result });
  });

  // ── EnrollPro Advisory Sync ────────────────────────────────────────────

  router.get("/enrollpro-sync/status", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response) => {
    res.json(getEnrollProSyncStatus());
  });

  router.post("/enrollpro-sync/run", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response) => {
    // Fail-closed: never reconcile enrollments against an unreachable EnrollPro.
    const deps = await checkCriticalDependencies();
    if (!deps.enrollpro.online) {
      res.status(503).json({
        message: "EnrollPro sync skipped — EnrollPro offline (fail-closed)",
        result: null,
        dependencies: deps,
      });
      return;
    }
    const result = await runEnrollProSync();
    res.json({ message: "EnrollPro sync complete", result });
  });

  // ── Templates ──────────────────────────────────────────────────────────

  router.post("/templates/reindex", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const target = String(req.body?.target || "all").toLowerCase();
      const includeSf = target === "all" || target === "sf";

      const result = {
        target,
        sf: {
          filesScanned: 0,
          formsDetected: 0,
          upserted: 0,
          skippedNoMatch: 0,
        },
      };

      if (includeSf) {
        const sfDir = path.join(__dirname, "../../../uploads/templates");
        if (fs.existsSync(sfDir)) {
          const sfFiles = fs
            .readdirSync(sfDir)
            .filter((f) => /\.(xlsx|xls)$/i.test(f));

          for (const fileName of sfFiles) {
            result.sf.filesScanned++;
            const filePath = path.join(sfDir, fileName);
            const stat = fs.statSync(filePath);
            const mappings = detectSfSheetMappings(filePath);

            if (mappings.length === 0) {
              result.sf.skippedNoMatch++;
              continue;
            }

            result.sf.formsDetected += mappings.length;

            for (const mapping of mappings) {
              await prisma.excelTemplate.upsert({
                where: { formType: mapping.formType as any },
                create: {
                  formType: mapping.formType as any,
                  formName: SF_FORM_LABELS[mapping.formType] || `${mapping.formType} Template`,
                  description: "Re-indexed from uploads/templates",
                  filePath,
                  fileName,
                  fileSize: Number(stat.size),
                  placeholders: [],
                  instructions: "Re-indexed automatically by admin endpoint",
                  isActive: true,
                  uploadedBy: req.user!.id,
                  uploadedByName: "Admin",
                  sheetName: mapping.sheetName,
                } as any,
                update: {
                  formName: SF_FORM_LABELS[mapping.formType] || `${mapping.formType} Template`,
                  description: "Re-indexed from uploads/templates",
                  filePath,
                  fileName,
                  fileSize: Number(stat.size),
                  placeholders: [],
                  instructions: "Re-indexed automatically by admin endpoint",
                  isActive: true,
                  uploadedBy: req.user!.id,
                  uploadedByName: "Admin",
                  sheetName: mapping.sheetName,
                  updatedAt: new Date(),
                } as any,
              });
              result.sf.upserted++;
            }
          }
        }
      }

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "Template Re-index",
        "Template",
        `Re-indexed templates from uploads (target=${target})`,
        req.ip,
        AuditSeverity.INFO,
        undefined,
        result as any
      );

      res.json({ message: "Template re-index completed", result });
    } catch (error: any) {
      logger.error("Error during template re-index:", error);
      res.status(500).json({ message: "Template re-index failed" });
    }
  });

  // ── Class Assignment Management ──────────────────────────────────────────

  router.get("/class-assignments/options", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const schoolYear = (req.query.schoolYear as string) || await getActiveSchoolYearLabel();
      const [teachers, subjects, sections] = await Promise.all([
        prisma.teacher.findMany({
          include: { user: { select: { firstName: true, lastName: true, email: true } } },
          orderBy: { user: { lastName: "asc" } },
        }),
        prisma.subject.findMany({ where: { retiredAt: null }, orderBy: { name: "asc" } }),
        prisma.section.findMany({
          where: { schoolYear, isPlaceholder: false },
          orderBy: [{ gradeLevel: "asc" }, { name: "asc" }],
        }),
      ]);
      res.json({ teachers, subjects, sections });
    } catch (err: any) {
      logger.error("Error fetching class assignment options:", err);
      res.status(500).json({ message: "Failed to fetch class assignment options" });
    }
  });

  router.get("/class-assignments", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const schoolYear = (req.query.schoolYear as string) || await getActiveSchoolYearLabel();
      const assignments = await prisma.classAssignment.findMany({
        where: { schoolYear },
        include: {
          teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
          subject: true,
          section: true,
        },
        orderBy: [{ section: { gradeLevel: "asc" } }, { section: { name: "asc" } }],
      });

      const advisoryEntries = await prisma.workloadEntry.findMany({
        where: {
          schoolYear,
          type: WorkloadType.ADVISORY_ROLE,
        },
        include: {
          teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
          section: { select: { id: true, name: true, gradeLevel: true, program: true } },
        },
      });

      type WorkloadBucket = {
        teacherId: string;
        teacherName: string;
        sectionId: string;
        sectionName: string;
        gradeLevel: string;
        hgMinutes: number;
        advisoryRoleMinutes: number;
        otherSubjectMinutes: number;
        totalMinutes: number;
      };

      const summaryMap = new Map<string, WorkloadBucket>();
      const ensureBucket = (
        teacherId: string,
        teacherName: string,
        sectionId: string,
        sectionName: string,
        gradeLevel: string,
      ) => {
        const key = `${teacherId}|${sectionId}`;
        const existing = summaryMap.get(key);
        if (existing) return existing;
        const bucket: WorkloadBucket = {
          teacherId,
          teacherName,
          sectionId,
          sectionName,
          gradeLevel,
          hgMinutes: 0,
          advisoryRoleMinutes: 0,
          otherSubjectMinutes: 0,
          totalMinutes: 0,
        };
        summaryMap.set(key, bucket);
        return bucket;
      };

      for (const assignment of assignments) {
        if (!assignment.isActive) continue; // workload reflects active load only
        const teacherName = `${assignment.teacher.user.lastName}, ${assignment.teacher.user.firstName}`;
        const bucket = ensureBucket(
          assignment.teacherId,
          teacherName,
          assignment.sectionId,
          assignment.section.name,
          assignment.section.gradeLevel,
        );
        if (assignment.subject.code.startsWith('HG')) {
          bucket.hgMinutes += assignment.teachingMinutes ?? 60;
        } else {
          bucket.otherSubjectMinutes += assignment.teachingMinutes ?? 60;
        }
      }

      for (const entry of advisoryEntries) {
        if (!entry.section) continue;
        const teacherName = `${entry.teacher.user.lastName}, ${entry.teacher.user.firstName}`;
        const bucket = ensureBucket(
          entry.teacherId,
          teacherName,
          entry.section.id,
          entry.section.name,
          entry.section.gradeLevel,
        );
        bucket.advisoryRoleMinutes += entry.minutes;
      }

      const workloadSummary = [...summaryMap.values()]
        .map((item) => ({
          ...item,
          totalMinutes: item.hgMinutes + item.advisoryRoleMinutes + item.otherSubjectMinutes,
        }))
        .sort((a, b) => {
          if (a.gradeLevel !== b.gradeLevel) return a.gradeLevel.localeCompare(b.gradeLevel);
          if (a.sectionName !== b.sectionName) return a.sectionName.localeCompare(b.sectionName);
          return a.teacherName.localeCompare(b.teacherName);
        });

      // Resolve successor teacher names for archived assignments
      const successorIds = [...new Set(assignments.map(a => (a as any).successorTeacherId).filter(Boolean))] as string[];
      let successorNameMap = new Map<string, string>();
      if (successorIds.length > 0) {
        const sTeachers = await prisma.teacher.findMany({
          where: { id: { in: successorIds } },
          include: { user: { select: { firstName: true, lastName: true } } },
        });
        successorNameMap = new Map(sTeachers.map(t => [t.id, `${t.user.firstName} ${t.user.lastName}`]));
      }

      const assignmentsWithSuccessor = assignments.map(a => ({
        ...a,
        successorTeacherName: (a as any).successorTeacherId ? successorNameMap.get((a as any).successorTeacherId) ?? null : null,
      }));

      // Temporary cover (ATLAS `coveredBy`) — additive `cover` object per row.
      const coverIds = [...new Set(
        assignmentsWithSuccessor
          .map(a => (a as any).coverTeacherId)
          .filter((id: unknown): id is string => typeof id === "string" && id.length > 0),
      )];
      const coverNameMap = new Map<string, string>();
      if (coverIds.length > 0) {
        const coverTeachers = await prisma.teacher.findMany({
          where: { id: { in: coverIds } },
          include: { user: { select: { firstName: true, lastName: true } } },
        });
        for (const t of coverTeachers) {
          coverNameMap.set(t.id, `${t.user.firstName} ${t.user.lastName}`);
        }
      }
      const assignmentsWithCover = assignmentsWithSuccessor.map(a => ({
        ...a,
        cover: toCoverPayload(
          (a as any).coverTeacherId ?? null,
          (a as any).coverTeacherId ? coverNameMap.get((a as any).coverTeacherId) ?? null : null,
          (a as any).coverFrom ?? null,
          (a as any).coverUntil ?? null,
        ),
      }));

      res.json({ assignments: assignmentsWithCover, workloadSummary });
    } catch (err: any) {
      logger.error("Error fetching class assignments:", err);
      res.status(500).json({ message: "Failed to fetch class assignments" });
    }
  });

  router.post("/class-assignments", authenticateToken, authorizeRoles("ADMIN"), validate(classAssignmentCreateSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { teacherId, subjectId, sectionId, schoolYear } = req.body;
      if (!teacherId || !subjectId || !sectionId || !schoolYear) {
        res.status(400).json({ message: "teacherId, subjectId, sectionId, and schoolYear are required" });
        return;
      }
      const subject = await prisma.subject.findUnique({
        where: { id: subjectId },
        select: { code: true, name: true, retiredAt: true, gradingProfileKey: true },
      });
      if (!subject) {
        res.status(404).json({ message: "Subject not found" });
        return;
      }
      if (subject.retiredAt != null) {
        res.status(400).json({
          message: "This subject is retired in ATLAS and cannot be assigned to new classes.",
        });
        return;
      }
      if (subject.code.toUpperCase().startsWith('HG')) {
        res.status(400).json({ message: "Homeroom is a location, not a subject. Cannot create HG assignments." });
        return;
      }

      const assignment = await prisma.classAssignment.create({
        data: {
          teacherId,
          subjectId,
          sectionId,
          schoolYear,
          teachingMinutes: null,
          source: 'MANUAL',
          gradingProfileKey: subject.gradingProfileKey,
        },
        include: {
          teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
          subject: true,
          section: true,
        },
      });

      const teacherName =
        [assignment.teacher.user.firstName, assignment.teacher.user.lastName]
          .filter(Boolean)
          .join(" ") || assignment.teacher.employeeId;
      await createAuditLog(
        AuditAction.CREATE,
        req.user!,
        `Class assignment: ${assignment.subject.name} (${assignment.section.name})`,
        "ClassAssignment",
        `Assigned ${teacherName} to ${assignment.subject.name} in ${assignment.section.name} (${assignment.schoolYear})`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.INFO,
        assignment.id,
        { teacherId, subjectId, sectionId, schoolYear },
      );

      res.status(201).json(assignment);
    } catch (err: any) {
      if (err.code === "P2002") {
        res.status(409).json({ message: "This teacher is already assigned to that subject and section for this school year." });
      } else {
        logger.error("Error creating class assignment:", err);
        res.status(500).json({ message: "Failed to create class assignment" });
      }
    }
  });

  router.delete("/class-assignments/:id", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const assignmentId = String(req.params.id ?? '');
      if (!assignmentId) {
        res.status(400).json({ message: "Missing class assignment id" });
        return;
      }

      const archived = await prisma.classAssignment.update({
        where: { id: assignmentId },
        data: {
          isActive: false,
          archivedAt: new Date(),
          archivedReason: 'Manually removed in SMART',
        },
        include: {
          teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
          subject: { select: { name: true } },
          section: { select: { name: true } },
        },
      });

      const teacherName =
        [archived.teacher.user.firstName, archived.teacher.user.lastName]
          .filter(Boolean)
          .join(" ") || archived.teacher.employeeId;
      await createAuditLog(
        AuditAction.DELETE,
        req.user!,
        `Class assignment archived: ${archived.subject.name} (${archived.section.name})`,
        "ClassAssignment",
        `Archived ${teacherName} — ${archived.subject.name} in ${archived.section.name} (${archived.schoolYear})`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        assignmentId,
        { teacherId: archived.teacherId, subjectId: archived.subjectId, sectionId: archived.sectionId },
      );

      res.json({ message: "Archived" });
    } catch (err: any) {
      if (err.code === "P2025") {
        res.status(404).json({ message: "Assignment not found" });
      } else {
        logger.error("Error archiving class assignment:", err);
        res.status(500).json({ message: "Failed to archive class assignment" });
      }
    }
  });

  router.post("/class-assignments/:id/restore", authenticateToken, authorizeRoles("ADMIN"), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const assignmentId = String(req.params.id ?? '');
      if (!assignmentId) {
        res.status(400).json({ message: "Missing class assignment id" });
        return;
      }

      const assignment = await prisma.classAssignment.findUnique({
        where: { id: assignmentId },
        include: {
          teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
          subject: { select: { id: true, name: true, code: true, retiredAt: true } },
          section: { select: { id: true, name: true } },
        },
      });

      if (!assignment) {
        res.status(404).json({ message: "Assignment not found" });
        return;
      }

      if (assignment.subject.retiredAt != null) {
        res.status(400).json({
          message: "This subject is retired in ATLAS and cannot be restored or reassigned.",
        });
        return;
      }

      if (assignment.isActive) {
        res.status(400).json({ message: "Assignment is already active" });
        return;
      }

      // Reassignment guard: check if another active assignment exists for the same subject+section+SY
      const conflicting = await prisma.classAssignment.findFirst({
        where: {
          subjectId: assignment.subjectId,
          sectionId: assignment.sectionId,
          schoolYear: assignment.schoolYear,
          isActive: true,
          id: { not: assignmentId },
        },
        include: { teacher: { include: { user: { select: { firstName: true, lastName: true } } } } },
      });

      if (conflicting) {
        const conflictTeacherName = `${conflicting.teacher.user.firstName} ${conflicting.teacher.user.lastName}`;
        res.status(409).json({
          message: `Cannot restore: this class is currently assigned to ${conflictTeacherName}. Reassignment must be corrected in Atlas first.`,
        });
        return;
      }

      const restored = await prisma.classAssignment.update({
        where: { id: assignmentId },
        data: {
          isActive: true,
          archivedAt: null,
          archivedReason: null,
          successorTeacherId: null,
          source: 'MANUAL',
        },
        include: {
          teacher: { include: { user: { select: { firstName: true, lastName: true } } } },
          subject: true,
          section: true,
        },
      });

      const teacherName = `${assignment.teacher.user.firstName} ${assignment.teacher.user.lastName}`;
      await createAuditLog(
        AuditAction.UPDATE,
        req.user!,
        'Restore Class Assignment',
        'ClassAssignment',
        `Restored ${assignment.subject.name} for ${teacherName} in ${assignment.section.name} (${assignment.schoolYear}) — protected from Atlas sync (MANUAL)`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        assignmentId,
      );

      res.json(restored);
    } catch (err: any) {
      logger.error("Error restoring class assignment:", err);
      res.status(500).json({ message: "Failed to restore class assignment" });
    }
  });

  // ── School Year Management ──────────────────────────────────────────────

  router.get("/school-years", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const years = await prisma.schoolYear.findMany({ orderBy: { label: "desc" } });
      res.json({ schoolYears: years });
    } catch (err: any) {
      logger.error("Error fetching school years:", err);
      res.status(500).json({ message: "Failed to fetch school years" });
    }
  });

  router.post("/school-years", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { label, startDate, endDate } = req.body;
      if (!label) {
        res.status(400).json({ message: "label is required (e.g. '2027-2028')" });
        return;
      }

      const existing = await prisma.schoolYear.findUnique({ where: { label } });
      if (existing) {
        res.status(409).json({ message: `School year ${label} already exists` });
        return;
      }

      const year = await prisma.schoolYear.create({
        data: {
          label,
          status: "DRAFT",
          startDate: startDate ? new Date(startDate) : null,
          endDate: endDate ? new Date(endDate) : null,
          schoolSettingsSnapshot: await readLiveSnapshot() as Prisma.InputJsonValue,
        },
      });
      invalidateSchoolYearCache();

      const user = req.user;
      if (user) {
        await createAuditLog(
          AuditAction.CREATE,
          user,
          `Created School Year ${label}`,
          "School Year",
          `Created new school year: ${label} (status: DRAFT)`,
          (req.ip as string) || req.socket?.remoteAddress,
          AuditSeverity.INFO
        );
      }

      res.status(201).json(year);
    } catch (err: any) {
      logger.error("Error creating school year:", err);
      res.status(500).json({ message: "Failed to create school year" });
    }
  });

  router.patch("/school-years/:id", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = req.params.id as string;
      const { status, startDate, endDate } = req.body;

      const year = await prisma.schoolYear.findUnique({ where: { id } });
      if (!year) {
        res.status(404).json({ message: "School year not found" });
        return;
      }

      const updateData: any = {};

      // RL-7a: "Archive"/"Complete" must perform the REAL archive (snapshot-gap
      // check, year lock, grade/enrollment/section/assignment archiving) — not a
      // bare status flip that leaves the data looking active.
      if (status === "ARCHIVED" || status === "COMPLETED") {
        const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
        if (settings?.schoolYearId === id) {
          res.status(400).json({ message: `Cannot archive the currently active school year (${year.label}).` });
          return;
        }
        const archiveResult = await archiveSchoolYear({
          schoolYearId: id,
          yearLabel: year.label,
          actor: {
            id: req.user!.id,
            name:
              [req.user!.firstName, req.user!.lastName].filter(Boolean).join(" ") ||
              req.user!.username,
          },
          reason: `Manual archive via School Years (${req.user!.username})`,
        });
        if (!archiveResult.ok) {
          res.status(400).json({ message: archiveResult.error || "Failed to archive school year" });
          return;
        }
        invalidateSchoolYearCache();
        const refreshed = await prisma.schoolYear.findUnique({ where: { id } });
        res.json(refreshed);
        return;
      }

      if (status) updateData.status = status;
      if (startDate) updateData.startDate = new Date(startDate);
      if (endDate) updateData.endDate = new Date(endDate);
      if (status === "ARCHIVED" || status === "COMPLETED") updateData.archivedAt = new Date();

      const updated = await prisma.schoolYear.update({ where: { id }, data: updateData });
      invalidateSchoolYearCache();

      const user = req.user;
      if (user) {
        await createAuditLog(
          AuditAction.UPDATE,
          user,
          `Updated School Year ${year.label}`,
          "School Year",
          `Updated school year ${year.label}: status=${updated.status}`,
          (req.ip as string) || req.socket?.remoteAddress,
          AuditSeverity.INFO
        );
      }

      res.json(updated);
    } catch (err: any) {
      logger.error("Error updating school year:", err);
      res.status(500).json({ message: "Failed to update school year" });
    }
  });

  router.delete("/school-years/:id", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = req.params.id as string;

      const year = await prisma.schoolYear.findUnique({ where: { id } });
      if (!year) {
        res.status(404).json({ message: "School year not found" });
        return;
      }

      if (year.status !== "DRAFT") {
        res.status(400).json({ message: `Cannot delete ${year.label} (status: ${year.status}). Only DRAFT years can be deleted.` });
        return;
      }

      await prisma.schoolYear.delete({ where: { id } });
      invalidateSchoolYearCache();

      const user = req.user;
      if (user) {
        await createAuditLog(
          AuditAction.DELETE,
          user,
          `Deleted School Year ${year.label}`,
          "School Year",
          `Deleted draft school year: ${year.label}`,
          (req.ip as string) || req.socket?.remoteAddress,
          AuditSeverity.WARNING
        );
      }

      res.json({ message: `School year ${year.label} deleted` });
    } catch (err: any) {
      logger.error("Error deleting school year:", err);
      res.status(500).json({ message: "Failed to delete school year" });
    }
  });
}
