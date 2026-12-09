import { Router, Request, Response } from "express";
import { AuditAction, AuditSeverity, Term } from "@prisma/client";
import type { SystemSettings as SystemSettingsModel } from "@prisma/client";
import { authenticateToken, authenticateSseToken, AuthRequest } from "../../middleware/auth";
import path from "path";
import fs from "fs";
import { spawn } from "child_process";
import { prisma } from "../../lib/prisma";
import { createAuditLog } from "../../lib/audit";
import { addSettingsSseClient, removeSettingsSseClient, broadcastSettingsUpdate } from "../../lib/sseManager";
import { syncEnrollProBranding } from "../../lib/enrollproBrandingSync";
import { invalidateEnrollProCredentials } from "../../lib/enrollproClient";
import { getEnrollProPublicUrl } from "../../lib/companionSso";
import { getAtlasSsoConfig } from "../../services/atlasSsoService";
import { getAimsReverseConfig } from "../../services/aimsReverseSsoService";
import { getRecentSyncHistory, runGlobalSyncNow } from "../../lib/syncCoordinator";
import { runPruneFromLiveSources } from "../../lib/prune";
import { getSystemHealthSnapshot } from "../../lib/systemHealth";
import { getActiveTermLabels, invalidateSchoolYearCache, getActiveSchoolYearLabel } from "../../lib/schoolYearResolver";
import { getTermContext } from "../../lib/termContext";
import { syncActiveYearSnapshot } from "../../lib/schoolSettingsSnapshot";
import { setSecurityPolicy } from "../../lib/securityPolicy";
import { isDemoTermMode } from "../../lib/demoTermMode";
import { logger } from "../../lib/logger";
import { validate } from "../../middleware/validate";
import { setYearLock, setTermLock } from "../../lib/gradeLocks";
import { listUnfinalizedSections } from "../../lib/promotion";
import { archiveSchoolYear, handleYearChangeRollover, findSnapshotGapSections } from "../../lib/rollover";
import { getRemedialRolloverBlock } from "../../lib/remedial";
import { SEEDED_PRIOR_RECORD_MARKER } from "../../lib/externalRecordValidation";
import {
  archivedGradeRiskWhere,
  clearGradesWhere,
  summarizeArchivedGradesAtRisk,
} from "../../lib/gradeSafety";
import {
  settingsUpdateSchema,
  colorSettingsSchema,
  gradeLockSchema,
  transitionLockSchema,
  yearLockToggleSchema,
  termLockToggleSchema,
  archiveYearIdSchema,
} from "../../schemas/admin";
import { requireAdmin, upload } from "./helpers";

// Strip EnrollPro secrets before the settings row ever leaves the server
// (JSON responses and SSE broadcasts).
function sanitizeSettings<T>(settings: T): T {
  const safe = { ...(settings as unknown as Record<string, unknown>) };
  delete safe.enrollproPassword;
  delete safe.enrollproIntegrationKey;
  // Computed (not persisted): tells the UI whether the demo term controls exist.
  safe.demoTermMode = isDemoTermMode();
  return safe as unknown as T;
}

function broadcastSanitizedSettings(settings: SystemSettingsModel): void {
  broadcastSettingsUpdate(sanitizeSettings(settings));
}

export default function (router: Router) {
  // ── System Health & Sync Diagnostics ─────────────────────────────────────

  router.get("/system/health", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const health = await getSystemHealthSnapshot();
      res.json(health);
    } catch (error) {
      logger.error("Error fetching system health:", error);
      res.status(500).json({ message: "Failed to fetch system health" });
    }
  });

  router.get("/system/sync-history", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const requestedLimit = Number(req.query.limit ?? 25);
      const limit = Number.isFinite(requestedLimit) ? requestedLimit : 25;
      const history = await getRecentSyncHistory(limit);
      res.json({ history, count: history.length });
    } catch (error) {
      logger.error("Error fetching sync history:", error);
      res.status(500).json({ message: "Failed to fetch sync history" });
    }
  });

  router.post("/system/sync/run", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      // Global sync: waits for an in-flight cycle instead of silently skipping,
      // and forces the hourly steps so one click refreshes the whole system
      // (EnrollPro, ATLAS covers/on-leave, AIMS, branding, student profiles).
      const { result, waitedMs, waitedForRunningCycle } = await runGlobalSyncNow({
        source: 'admin-system-settings',
      });
      const skipped = Boolean(result.skipped || result.error?.startsWith('skipped'));
      res.json({
        message: skipped ? "Sync skipped" : "Global sync complete",
        skipped,
        waitedMs,
        waitedForRunningCycle,
        result,
      });
    } catch (error: any) {
      logger.error("Error running unified sync:", error);
      res.status(500).json({ message: "Failed to run unified sync" });
    }
  });

  router.get("/sync-verification", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { buildSyncVerificationReport } = await import("../../lib/syncVerification");
      const report = await buildSyncVerificationReport();
      res.json(report);
    } catch (error) {
      logger.error("Error building sync verification report:", error);
      res.status(500).json({ message: "Failed to build sync verification report" });
    }
  });

  router.post("/prune", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const dryRun = req.body?.dryRun === true || req.query?.dryRun === 'true';
      const result = await runPruneFromLiveSources({ dryRun });
      res.json({ message: dryRun ? 'Prune dry-run complete' : 'Prune complete', result });
    } catch (error) {
      logger.error("Error running prune:", error);
      res.status(500).json({ message: "Failed to run prune" });
    }
  });

  // ── System Settings ──────────────────────────────────────────────────────

  // Sanitized public subset — consumed by the theme (also on login pages).
  // Never exposes EnrollPro credentials.
  router.get("/settings/public", async (_req: Request, res: Response): Promise<void> => {
    try {
      const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });

      // RL-4a: term labels are calendar metadata required by teacher/registrar
      // pages that must NOT call the admin-only endpoint.
      let termLabels = { T1: "Term 1", T2: "Term 2", T3: "Term 3" };
      try {
        termLabels = await getActiveTermLabels();
      } catch {
        // Non-fatal: active school year may not be linked yet.
      }

      // Only expose the launch URL when the callback and secret are also
      // configured; otherwise the sidebar item stays disabled.
      const atlasSso = getAtlasSsoConfig();
      const atlasSsoStartUrl = atlasSso.configured ? atlasSso.startUrl : null;
      const aimsSsoEnabled = getAimsReverseConfig().configured;

      res.json({
        settings: settings
          ? {
              schoolName: settings.schoolName,
              schoolId: settings.schoolId,
              division: settings.division,
              region: settings.region,
              district: settings.district,
              schoolHeadName: settings.schoolHeadName,
              address: settings.address,
              primaryColor: settings.primaryColor,
              secondaryColor: settings.secondaryColor,
              accentColor: settings.accentColor,
              logoUrl: settings.logoUrl,
              currentSchoolYear: settings.currentSchoolYear,
              currentTerm: settings.currentTerm,
              termDatesDerived: settings.termDatesDerived,
              enrollproPublicUrl: getEnrollProPublicUrl(),
              atlasSsoStartUrl,
              aimsSsoEnabled,
            }
          : { enrollproPublicUrl: getEnrollProPublicUrl(), atlasSsoStartUrl, aimsSsoEnabled },
        termLabels,
      });
    } catch (error) {
      logger.error("Error fetching public settings:", error);
      res.status(500).json({ message: "Failed to fetch settings" });
    }
  });

  router.get("/settings", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      let settings = await prisma.systemSettings.findUnique({
        where: { id: "main" },
      });

      if (!settings) {
        settings = await prisma.systemSettings.create({
          data: { id: "main" },
        });
      }

      let termLabels = { T1: "Term 1", T2: "Term 2", T3: "Term 3" };
      try {
        termLabels = await getActiveTermLabels();
      } catch {
        // Non-fatal: use defaults if school year not linked yet
      }

      // Additive read-only term context (FIX-03a) — never persisted.
      const termContext = await getTermContext();

      res.json({
        settings: {
          ...sanitizeSettings(settings),
          termState: termContext.termState,
          currentDate: termContext.currentDate,
          timeSource: termContext.timeSource,
          upcomingTerm: termContext.upcomingTerm,
        },
        termLabels,
      });
    } catch (error) {
      logger.error("Error fetching settings:", error);
      res.status(500).json({ message: "Failed to fetch settings" });
    }
  });

  router.put("/settings", authenticateToken, requireAdmin, validate(settingsUpdateSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const {
        schoolName,
        schoolId,
        division,
        region,
        schoolHeadName,
        address,
        contactNumber,
        email,
        currentSchoolYear,
        schoolYearId,
        currentTerm,
        primaryColor,
        secondaryColor,
        accentColor,
        sessionTimeout,
        maxLoginAttempts,
        passwordMinLength,
        requireSpecialChar,
        t1StartDate,
        t1EndDate,
        t2StartDate,
        t2EndDate,
        t3StartDate,
        t3EndDate,
        autoAdvanceTerm,
        auditLogRetentionDays,
        syncHistoryRetentionDays,
        gradeSnapshotRetentionDays,
      } = req.body;

      // DEMO-only: term dates are only writable when DEMO_TERM_MODE is on.
      // In normal mode they are stripped from the payload upstream, so this is
      // an empty object and behaviour is unchanged.
      const demoTermDates = isDemoTermMode()
        ? {
            t1StartDate: t1StartDate === undefined ? undefined : (t1StartDate ? new Date(t1StartDate) : null),
            t1EndDate: t1EndDate === undefined ? undefined : (t1EndDate ? new Date(t1EndDate) : null),
            t2StartDate: t2StartDate === undefined ? undefined : (t2StartDate ? new Date(t2StartDate) : null),
            t2EndDate: t2EndDate === undefined ? undefined : (t2EndDate ? new Date(t2EndDate) : null),
            t3StartDate: t3StartDate === undefined ? undefined : (t3StartDate ? new Date(t3StartDate) : null),
            t3EndDate: t3EndDate === undefined ? undefined : (t3EndDate ? new Date(t3EndDate) : null),
            termDatesDerived: false,
          }
        : {};

      // RL-7a: changing the active school year through settings must run the same
      // safe rollover as the sync path. If the outgoing year cannot be closed,
      // abort without touching settings.
      if (schoolYearId) {
        const before = await prisma.systemSettings.findUnique({
          where: { id: "main" },
          select: { schoolYearId: true, currentSchoolYear: true },
        });
        if (before?.schoolYearId && before.schoolYearId !== schoolYearId) {
          const targetYear = await prisma.schoolYear.findUnique({ where: { id: schoolYearId } });
          if (!targetYear) {
            res.status(400).json({ message: "School year not found" });
            return;
          }
          const prevYear = await prisma.schoolYear.findUnique({ where: { id: before.schoolYearId } });
          try {
            const rollover = await handleYearChangeRollover(
              before.schoolYearId,
              prevYear?.label ?? before.currentSchoolYear ?? before.schoolYearId,
              targetYear.id,
              targetYear.label,
            );
            logger.info(
              `[Settings] Year change ${prevYear?.label ?? before.schoolYearId} → ${targetYear.label}: ${rollover.action}`,
            );

            // RL-7a: a MANUAL switch must be strict — if the outgoing year cannot
            // be fully archived (unfinalized sections), refuse and leave the old
            // year usable (unlock; it was locked by the rollover fail-safe).
            if (rollover.action === "locked_not_archived") {
              await setYearLock(before.schoolYearId, false, { id: "system", name: "Settings Year Switch" });
              res.status(400).json({
                message: `Cannot switch the active school year: ${rollover.unfinalizedCount ?? 0} unfinalized section(s) in ${prevYear?.label ?? before.currentSchoolYear}. Finalize EOSY before switching.`,
              });
              return;
            }
          } catch (rolloverErr: any) {
            logger.warn(`[Settings] Year change blocked: ${rolloverErr.message}`);
            res.status(400).json({
              message: `Cannot switch the active school year: ${rolloverErr.message}. Finalize the outgoing year (EOSY) before switching.`,
            });
            return;
          }
        }
      }

      const settings = await prisma.systemSettings.upsert({
        where: { id: "main" },
        update: {
          schoolName,
          schoolId,
          division,
          region,
          schoolHeadName: schoolHeadName === undefined ? undefined : (schoolHeadName || null),
          address: address === undefined ? undefined : (address || null),
          contactNumber: contactNumber === undefined ? undefined : (contactNumber || null),
          email: email === undefined ? undefined : (email || null),
          currentSchoolYear,
          schoolYearId: schoolYearId || null,
          currentTerm: currentTerm as Term,
          primaryColor,
          secondaryColor,
          accentColor,
          sessionTimeout,
          maxLoginAttempts,
          passwordMinLength,
          requireSpecialChar,
          ...demoTermDates,
          autoAdvanceTerm,
          auditLogRetentionDays,
          syncHistoryRetentionDays,
          gradeSnapshotRetentionDays,
        },
        create: {
          id: "main",
          schoolName,
          schoolId,
          division,
          region,
          schoolHeadName: schoolHeadName === undefined ? undefined : (schoolHeadName || null),
          address: address === undefined ? undefined : (address || null),
          contactNumber: contactNumber === undefined ? undefined : (contactNumber || null),
          email: email === undefined ? undefined : (email || null),
          currentSchoolYear,
          schoolYearId: schoolYearId || null,
          currentTerm: currentTerm as Term,
          primaryColor,
          secondaryColor,
          accentColor,
          sessionTimeout,
          maxLoginAttempts,
          passwordMinLength,
          requireSpecialChar,
          ...demoTermDates,
          autoAdvanceTerm,
          auditLogRetentionDays,
          syncHistoryRetentionDays,
          gradeSnapshotRetentionDays,
        },
      });

      // Keep active year's snapshot in step with admin edits (W2)
      await syncActiveYearSnapshot();

      // Refresh the enforced security policy cache
      setSecurityPolicy({
        maxLoginAttempts: settings.maxLoginAttempts,
        passwordMinLength: settings.passwordMinLength,
        requireSpecialChar: settings.requireSpecialChar,
      });

      // Active school year may have changed — drop the 5-min resolver cache
      invalidateSchoolYearCache();

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "System Settings",
        "Config",
        "Updated system settings",
        req.ip,
        AuditSeverity.CRITICAL
      );

      broadcastSanitizedSettings(settings);

      res.json({ message: "Settings updated successfully", settings: sanitizeSettings(settings) });
    } catch (error) {
      logger.error("Error updating settings:", error);
      res.status(500).json({ message: "Failed to update settings" });
    }
  });

  router.post(
    "/settings/logo",
    authenticateToken,
    requireAdmin,
    upload.single("logo"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        if (!req.file) {
          res.status(400).json({ message: "No file uploaded" });
          return;
        }

        const logoUrl = `/uploads/${req.file.filename}`;

        const currentSettings = await prisma.systemSettings.findUnique({
          where: { id: "main" }
        });

        if (currentSettings?.logoUrl) {
          const oldLogoPath = path.join(__dirname, "../../../", currentSettings.logoUrl);
          if (fs.existsSync(oldLogoPath)) {
            try {
              fs.unlinkSync(oldLogoPath);
            } catch (error) {
              logger.warn("Failed to delete old logo file:", error);
            }
          }
        }

        const settings = await prisma.systemSettings.update({
          where: { id: "main" },
          data: { logoUrl },
        });

        await createAuditLog(
          AuditAction.UPDATE,
          req.user!,
          "School Logo",
          "Config",
          "Uploaded new school logo",
          req.ip,
          AuditSeverity.INFO
        );

        broadcastSanitizedSettings(settings);

        res.json({ message: "Logo uploaded successfully", logoUrl });
      } catch (error) {
        logger.error("Error uploading logo:", error);
        res.status(500).json({ message: "Failed to upload logo" });
      }
    }
  );

  router.put("/settings/colors", authenticateToken, requireAdmin, validate(colorSettingsSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { primaryColor, secondaryColor, accentColor } = req.body;

      const settings = await prisma.systemSettings.update({
        where: { id: "main" },
        data: {
          primaryColor,
          secondaryColor,
          accentColor,
        },
      });

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "Color Scheme",
        "Config",
        `Updated color scheme: Primary ${primaryColor}, Secondary ${secondaryColor}, Accent ${accentColor}`,
        req.ip,
        AuditSeverity.INFO
      );

      broadcastSanitizedSettings(settings);

      res.json({
        message: "Color scheme updated successfully",
        colors: {
          primaryColor: settings.primaryColor,
          secondaryColor: settings.secondaryColor,
          accentColor: settings.accentColor,
        },
      });
    } catch (error) {
      logger.error("Error updating color scheme:", error);
      res.status(500).json({ message: "Failed to update color scheme" });
    }
  });

  router.post("/settings/grade-lock", authenticateToken, requireAdmin, validate(gradeLockSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { locked } = req.body;
      const settings = await prisma.systemSettings.update({
        where: { id: "main" },
        data: { gradeLock: Boolean(locked) },
      });
      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "Grade Lock",
        "Config",
        `Grade editing ${locked ? 'LOCKED' : 'UNLOCKED'} by admin`,
        req.ip,
        AuditSeverity.WARNING
      );
      broadcastSanitizedSettings(settings);
      res.json({ message: `Grade editing ${locked ? 'locked' : 'unlocked'}`, gradeLock: settings.gradeLock });
    } catch (error) {
      logger.error("Error toggling grade lock:", error);
      res.status(500).json({ message: "Failed to toggle grade lock" });
    }
  });

  router.post("/settings/transition-lock", authenticateToken, requireAdmin, validate(transitionLockSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { locked, note } = req.body as { locked: boolean; note?: string };
      const settings = await prisma.systemSettings.update({
        where: { id: "main" },
        data: { transitionLock: Boolean(locked), transitionNote: locked ? (note || null) : null },
      });
      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "Transition Lock",
        "Config",
        `Teacher login ${locked ? 'LOCKED' : 'UNLOCKED'} by admin${note ? `: ${note}` : ''}`,
        req.ip as string | undefined,
        AuditSeverity.WARNING
      );
      broadcastSanitizedSettings(settings);
      res.json({ message: `Teacher login ${locked ? 'locked' : 'unlocked'}`, transitionLock: settings.transitionLock });
    } catch (error) {
      logger.error("Error toggling transition lock:", error);
      res.status(500).json({ message: "Failed to toggle transition lock" });
    }
  });

  router.get("/rollover-status", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const settings = await prisma.systemSettings.findUnique({
        where: { id: "main" },
        include: { schoolYear: true },
      });
      const currentSY = settings?.schoolYear;
      const years = await prisma.schoolYear.findMany({ orderBy: { label: "desc" } });
      const previousYear = years.find((y) => y.id !== currentSY?.id && y.status !== "ARCHIVED");
      const pendingYearsCount = years.filter((y) => y.id !== currentSY?.id && y.status !== "ARCHIVED").length;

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
        currentSY: currentSY ? { id: currentSY.id, label: currentSY.label, status: currentSY.status } : null,
        previousYear: previousYear ? { id: previousYear.id, label: previousYear.label, status: previousYear.status } : null,
        unfinalizedCount: unfinalized.length,
        unfinalizedSections: unfinalized.map((s) => ({ sectionId: s.sectionId, sectionName: s.sectionName, gradeLevel: s.gradeLevel, draftBlockerCount: s.draftBlockerCount })),
        snapshotGapCount: snapshotGaps.length,
        snapshotGapSections: snapshotGaps,
        remedialBlockCount: remedialBlock.count,
        remedialBlockStudents: remedialBlock.students,
        canArchive:
          unfinalized.length === 0 &&
          snapshotGaps.length === 0 &&
          remedialBlock.count === 0 &&
          !!previousYear,
        pendingYearsCount: pendingYearsCount > 1 ? pendingYearsCount : undefined,
      });
    } catch (error) {
      logger.error("Error fetching rollover status:", error);
      res.status(500).json({ message: "Failed to fetch rollover status" });
    }
  });

  // Dev-only demo seeding tool. Runs the seed-teacher-scores script for the
  // active school year so admins can test with realistic data. Finalized seeds
  // auto-run the EOSY finalize and complete the seeded remedial rows inside the
  // script, so rollover stays safe.
  router.post("/dev/seed-scores", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { action, finalized, clearFirst, confirmArchivedGrades, profile } = req.body as {
        action?: "seed" | "clear";
        finalized?: boolean;
        clearFirst?: boolean;
        /** Explicit opt-in: also erase grades on archived assignments. */
        confirmArchivedGrades?: boolean;
        /** Seed profile: mixed demo (default), everyone passing, or per-grade EnrollPro cases. */
        profile?: "default" | "all-pass" | "enrollpro-cases";
      };
      const user = req.user!;
      const seedProfile =
        profile === "all-pass" || profile === "enrollpro-cases" ? profile : "default";
      const profileLabel =
        seedProfile === "all-pass"
          ? "all-pass (no failing grades)"
          : seedProfile === "enrollpro-cases"
            ? "EnrollPro cases (per grade G7-G9: 1 STE probation, 1 BEC retained, 1 BEC conditional)"
            : "mixed demo (1 retained, 1 remedial, 1 program failure)";

      const schoolYearLabel = await getActiveSchoolYearLabel();

      // Clear Grades deletes every grade for the year. Archived assignments
      // still hold the grades EnrollPro reads after a teacher handoff, so the
      // default is to PRESERVE them and name them in the response. Passing
      // `confirmArchivedGrades: true` opts into the old full wipe.
      let riskItems: ReturnType<typeof summarizeArchivedGradesAtRisk> = [];
      if (action === "clear" || (action === "seed" && clearFirst)) {
        const riskRows = await prisma.classAssignment.findMany({
          where: archivedGradeRiskWhere(schoolYearLabel),
          select: {
            id: true,
            archivedReason: true,
            section: { select: { id: true, name: true, gradeLevel: true } },
            subject: { select: { code: true, name: true } },
            teacher: { select: { user: { select: { firstName: true, lastName: true } } } },
            _count: { select: { grades: true } },
          },
        });
        riskItems = summarizeArchivedGradesAtRisk(riskRows);
      }

      if (action === "clear" || (action === "seed" && clearFirst)) {
        const eraseArchived = confirmArchivedGrades === true;
        const [delGrades, delSnaps, delRemedial, delPriorRecords] = await Promise.all([
          prisma.grade.deleteMany({ where: clearGradesWhere(schoolYearLabel, eraseArchived) }),
          prisma.gradeSnapshot.deleteMany({ where: { schoolYear: schoolYearLabel } }),
          prisma.remedialClass.deleteMany({ where: { schoolYear: schoolYearLabel } }),
          // Only demo-seeded prior-school records — registrar-entered/scan records
          // have no marker and must survive Clear Demo Data.
          prisma.externalSchoolRecord.deleteMany({
            where: { ocrRawText: SEEDED_PRIOR_RECORD_MARKER },
          }),
        ]);
        const resetPromo = await prisma.enrollment.updateMany({
          where: { schoolYear: schoolYearLabel },
          data: { promotionStatus: null, promotedToGradeLevel: null },
        });
        if (action === "clear") {
          const archivedGradeCount = riskItems.reduce((sum, item) => sum + item.gradeCount, 0);
          const archivedNote =
            riskItems.length === 0
              ? ""
              : confirmArchivedGrades === true
                ? ` — confirmed erase of ${archivedGradeCount} grade(s) on ${riskItems.length} archived class(es)`
                : ` — kept ${archivedGradeCount} grade(s) on ${riskItems.length} archived class(es) (pass confirmArchivedGrades to erase)`;
          await createAuditLog(
            AuditAction.UPDATE,
            user,
            "Dev Seed: Clear Grades",
            "Dev",
            `Cleared grades/snapshots/remedial/prior-school demo records for ${schoolYearLabel}` +
              archivedNote,
            req.ip,
            AuditSeverity.WARNING
          );
          res.json({
            message: `Cleared grades for ${schoolYearLabel}`,
            cleared: {
              grades: delGrades.count,
              snapshots: delSnaps.count,
              remedial: delRemedial.count,
              priorSchoolRecords: delPriorRecords.count,
              promotionStatus: resetPromo.count,
            },
            archivedGradesAtRisk: riskItems,
            archivedGradesKept: confirmArchivedGrades === true ? 0 : archivedGradeCount,
            archivedGradesErased: confirmArchivedGrades === true ? archivedGradeCount : 0,
          });
          return;
        }
      }

      if (action === "seed") {
        // Pre-check: seeding needs enrolled students + assigned teachers
        const [studentCount, caCount] = await Promise.all([
          prisma.enrollment.count({ where: { schoolYear: schoolYearLabel, status: "ENROLLED", isArchived: false } }),
          prisma.classAssignment.count({ where: { schoolYear: schoolYearLabel, isActive: true } }),
        ]);
        if (studentCount === 0 || caCount === 0) {
          res.status(400).json({
            message: `Cannot seed: ${schoolYearLabel} has ${studentCount} enrolled student(s) and ${caCount} active class assignment(s). Run EnrollPro enrollment + ATLAS teaching load and sync first.`,
          });
          return;
        }

        const serverRoot = path.resolve(__dirname, "..", "..", "..");
        const bin = path.join(serverRoot, "node_modules", "ts-node", "dist", "bin.js");
        // Demo profiles:
        // - default: 1 retained (G9), 1 remedial (G8), 1 STE program-failure
        //   learner (G7-G9, exactly 1 in-program subject) who rolls into a
        //   BEC/Regular section next school year.
        // - enrollpro-cases: per grade (G7-G9) 1 STE probation learner, 1
        //   retained learner, 1 conditionally promoted learner. EnrollPro reads
        //   the final grades and checks the DepEd retention/probation rules.
        // The script's own defaults stay 2/2/0 for manual runs; only this dev
        // tool pins the controlled profiles. The all-pass profile pins every
        // special picker to 0 so no learner can end up retained, remedial, or
        // failing a program.
        const profileArgs =
          seedProfile === "all-pass"
            ? ["--retained", "0", "--remedial", "0", "--program-fail", "0"]
            : seedProfile === "enrollpro-cases"
              ? [
                  "--retained", "3", "--remedial", "3",
                  "--retained-per-grade", "--remedial-per-grade",
                  "--program-fail", "3", "--program-fail-program", "STE",
                  "--program-fail-per-grade",
                ]
              : [
                  "--retained", "1", "--remedial", "1",
                  "--retained-grade", "9", "--remedial-grade", "8",
                  "--program-fail", "1", "--program-fail-program", "STE",
                ];
        const scriptArgs = [
          "--transpile-only", "prisma/seed-teacher-scores.ts", "--all", "--complete-transferees",
          "--prior-school-records",
          ...profileArgs,
        ];
        if (finalized) scriptArgs.push("--finalized");
        if (clearFirst) {
          scriptArgs.push("--clear");
          // Forwarded only when the admin explicitly confirmed the archived wipe.
          if (confirmArchivedGrades === true) scriptArgs.push("--force-clear-archived");
        }

        // Hard cap so the admin button can never spin forever even if the child
        // hangs (data already written by the child is kept).
        const SEED_TIMEOUT_MS = 15 * 60 * 1000;
        const output = await new Promise<string>((resolvePromise, rejectPromise) => {
          const child = spawn(process.execPath, [bin, ...scriptArgs], { cwd: serverRoot, env: process.env });
          let out = "";
          let settled = false;
          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            fn();
          };
          const timer = setTimeout(() => {
            try { child.kill(); } catch { /* ignore */ }
            finish(() => rejectPromise(new Error(
              `Seed script exceeded ${SEED_TIMEOUT_MS / 60000} minutes and was stopped. Data written so far is kept — check Rollover Status.`,
            )));
          }, SEED_TIMEOUT_MS);
          child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
          child.stderr.on("data", (d: Buffer) => { out += d.toString(); });
          child.on("error", (err) => { clearTimeout(timer); finish(() => rejectPromise(err)); });
          child.on("close", (code) => {
            clearTimeout(timer);
            finish(() => (code === 0 ? resolvePromise(out) : rejectPromise(new Error(`Seed script exited with code ${code}`))));
          });
        });

        logger.info(
          `[DevSeed] Seed finished for ${schoolYearLabel}: ${output.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" | ")}`,
        );

        await createAuditLog(
          AuditAction.UPDATE,
          user,
          "Dev Seed: Scores",
          "Dev",
          `Seeded simulated scores for ${schoolYearLabel} [${profileLabel}]${finalized ? " (finalized + EOSY)" : " (draft)"}` +
            (clearFirst && riskItems.length > 0
              ? confirmArchivedGrades === true
                ? ` — confirmed erase of ${riskItems.reduce((sum, item) => sum + item.gradeCount, 0)} grade(s) on ${riskItems.length} archived class(es)`
                : ` — kept ${riskItems.reduce((sum, item) => sum + item.gradeCount, 0)} grade(s) on ${riskItems.length} archived class(es)`
              : ""),
          req.ip,
          AuditSeverity.WARNING
        );

        const summaryLine = output.split("\n").filter((l) => l.includes("GRAND SUMMARY") || l.includes("Total grades") || l.includes("EOSY finalize") || l.includes("sections OK") || l.includes("PROGRAM FAIL") || l.includes("RETAINED") || l.includes("REMEDIAL") || l.includes("Prior-school records")).join("\n").trim();
        res.json({
          message: `Seeding complete for ${schoolYearLabel} — ${profileLabel}${finalized ? " — grades finalized and EOSY-ready (rollover safe)" : " — draft grades (finalize via EOSY page)"}`,
          output: output.slice(-4000),
          summary: summaryLine || output.slice(-1200),
        });
        return;
      }

      res.status(400).json({ message: 'Invalid action. Use "seed" or "clear".' });
    } catch (error: any) {
      logger.error("Error running dev seed:", error);
      res.status(500).json({ message: error?.message || "Failed to run seed" });
    }
  });

  router.post("/dev/seed-attendance", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { action, clearFirst } = req.body as {
        action?: "seed" | "clear";
        clearFirst?: boolean;
      };
      const user = req.user!;

      const schoolYearLabel = await getActiveSchoolYearLabel();

      if (action === "clear" || (action === "seed" && clearFirst)) {
        const cleared = await prisma.attendance.deleteMany({
          where: { section: { schoolYear: schoolYearLabel } },
        });
        if (action === "clear") {
          await createAuditLog(
            AuditAction.UPDATE,
            user,
            "Dev Seed: Clear Attendance",
            "Dev",
            `Cleared ${cleared.count} attendance record(s) for ${schoolYearLabel}`,
            req.ip,
            AuditSeverity.WARNING
          );
          res.json({
            message: `Cleared ${cleared.count} attendance record(s) for ${schoolYearLabel}`,
            cleared: { attendance: cleared.count },
          });
          return;
        }
      }

      if (action === "seed") {
        const [sectionCount, studentCount] = await Promise.all([
          prisma.section.count({ where: { schoolYear: schoolYearLabel, archivedAt: null } }),
          prisma.enrollment.count({
            where: { schoolYear: schoolYearLabel, status: "ENROLLED", isArchived: false },
          }),
        ]);
        if (sectionCount === 0 || studentCount === 0) {
          res.status(400).json({
            message: `Cannot seed: ${schoolYearLabel} has ${sectionCount} active section(s) and ${studentCount} enrolled learner(s). Run EnrollPro enrollment sync first.`,
          });
          return;
        }

        const settings = await prisma.systemSettings.findUnique({
          where: { id: "main" },
          select: { t1StartDate: true, t2StartDate: true, t3StartDate: true },
        });
        if (!settings?.t1StartDate && !settings?.t2StartDate && !settings?.t3StartDate) {
          res.status(400).json({
            message: "Cannot seed: no term dates found. Run an EnrollPro sync so the academic calendar is populated.",
          });
          return;
        }

        const serverRoot = path.resolve(__dirname, "..", "..", "..");
        const bin = path.join(serverRoot, "node_modules", "ts-node", "dist", "bin.js");
        const scriptArgs = ["--transpile-only", "prisma/seed-attendance.ts"];

        const SEED_TIMEOUT_MS = 10 * 60 * 1000;
        const output = await new Promise<string>((resolvePromise, rejectPromise) => {
          const child = spawn(process.execPath, [bin, ...scriptArgs], { cwd: serverRoot, env: process.env });
          let out = "";
          let settled = false;
          const finish = (fn: () => void) => {
            if (settled) return;
            settled = true;
            fn();
          };
          const timer = setTimeout(() => {
            try { child.kill(); } catch { /* ignore */ }
            finish(() => rejectPromise(new Error(
              `Seed script exceeded ${SEED_TIMEOUT_MS / 60000} minutes and was stopped. Data written so far is kept.`,
            )));
          }, SEED_TIMEOUT_MS);
          child.stdout.on("data", (d: Buffer) => { out += d.toString(); });
          child.stderr.on("data", (d: Buffer) => { out += d.toString(); });
          child.on("error", (err) => { clearTimeout(timer); finish(() => rejectPromise(err)); });
          child.on("close", (code) => {
            clearTimeout(timer);
            finish(() => (code === 0 ? resolvePromise(out) : rejectPromise(new Error(`Seed script exited with code ${code}`))));
          });
        });

        logger.info(
          `[DevSeed] Attendance seed finished for ${schoolYearLabel}: ${output.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" | ")}`,
        );

        await createAuditLog(
          AuditAction.UPDATE,
          user,
          "Dev Seed: Attendance",
          "Dev",
          `Seeded simulated attendance for ${schoolYearLabel}`,
          req.ip,
          AuditSeverity.WARNING
        );

        const summaryLine = output.split("\n").find((l) => l.startsWith("SEED_ATTENDANCE_SUMMARY "));
        const summary = summaryLine ? summaryLine.slice("SEED_ATTENDANCE_SUMMARY ".length).trim() : "";
        let message = `Attendance seeded for ${schoolYearLabel}`;
        try {
          if (summary) {
            const parsed = JSON.parse(summary) as { records: number; students: number; schoolDays: number; from: string; to: string };
            message = `Seeded ${parsed.records} attendance record(s) for ${schoolYearLabel} (${parsed.students} learners, ${parsed.schoolDays} school days: ${parsed.from} to ${parsed.to}).`;
          }
        } catch {
          /* keep default message */
        }
        res.json({
          message,
          output: output.slice(-4000),
          summary: summary || output.slice(-1200),
        });
        return;
      }

      res.status(400).json({ message: 'Invalid action. Use "seed" or "clear".' });
    } catch (error: any) {
      logger.error("Error running attendance dev seed:", error);
      res.status(500).json({ message: error?.message || "Failed to run attendance seed" });
    }
  });

  router.post("/archive-year", authenticateToken, requireAdmin, validate(archiveYearIdSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { schoolYearId } = req.body as { schoolYearId?: string };
      const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
      const targetId = schoolYearId || settings?.schoolYearId;
      if (!targetId) {
        res.status(400).json({ message: "No school year to archive" });
        return;
      }
      const year = await prisma.schoolYear.findUnique({ where: { id: targetId } });
      if (!year) {
        res.status(404).json({ message: "School year not found" });
        return;
      }
      if (year.status === "ARCHIVED") {
        res.status(400).json({ message: "Year is already archived" });
        return;
      }
      const unfinalized = await listUnfinalizedSections(year.label);
      if (unfinalized.length > 0) {
        res.status(400).json({
          message: `Cannot archive: ${unfinalized.length} section(s) still unfinalized`,
          unfinalizedSections: unfinalized.map((s) => ({ sectionId: s.sectionId, sectionName: s.sectionName, draftBlockerCount: s.draftBlockerCount })),
        });
        return;
      }

      const currentSYId = settings?.schoolYearId;
      if (currentSYId === targetId) {
        res.status(400).json({ message: "Cannot archive the currently active school year" });
        return;
      }

      const result = await archiveSchoolYear({
        schoolYearId: targetId,
        yearLabel: year.label,
        actor: { id: req.user!.id, name:
        [req.user!.firstName, req.user!.lastName].filter(Boolean).join(" ") ||
        req.user!.username },
        reason: `Manual archive by ${req.user!.username}`,
      });

      if (!result.ok) {
        res.status(500).json({ message: result.error || "Failed to archive school year" });
        return;
      }

      res.json({ message: `School year ${year.label} archived successfully`, schoolYearId: targetId });
    } catch (error) {
      logger.error("Error archiving year:", error);
      res.status(500).json({ message: "Failed to archive school year" });
    }
  });

  router.get("/year-locks", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const years = await prisma.schoolYear.findMany({
        orderBy: { label: "desc" },
        include: { yearGradeLock: true, termGradeLocks: true },
      });

      const locks = years.map((year) => ({
        schoolYearId: year.id,
        label: year.label,
        status: year.status,
        yearLock: year.yearGradeLock
          ? {
              isLocked: year.yearGradeLock.isLocked,
              lockedBy: year.yearGradeLock.lockedBy,
              lockedAt: year.yearGradeLock.lockedAt,
              unlockedBy: year.yearGradeLock.unlockedBy,
              unlockedAt: year.yearGradeLock.unlockedAt,
            }
          : { isLocked: false, lockedBy: null, lockedAt: null, unlockedBy: null, unlockedAt: null },
        termLocks: (["T1", "T2", "T3"] as const).map((term) => {
          const row = year.termGradeLocks.find((t) => t.term === term);
          return {
            term,
            isLocked: row?.isLocked ?? false,
            lockedBy: row?.lockedBy ?? null,
            lockedAt: row?.lockedAt ?? null,
            unlockedBy: row?.unlockedBy ?? null,
            unlockedAt: row?.unlockedAt ?? null,
          };
        }),
      }));

      res.json({ locks });
    } catch (error) {
      logger.error("Error fetching year locks:", error);
      res.status(500).json({ message: "Failed to fetch year locks" });
    }
  });

  router.post("/year-locks/:schoolYearId", authenticateToken, requireAdmin, validate(yearLockToggleSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const schoolYearId = req.params.schoolYearId as string;
      const { locked } = req.body;

      const year = await prisma.schoolYear.findUnique({ where: { id: schoolYearId } });
      if (!year) {
        res.status(404).json({ message: "School year not found" });
        return;
      }

      const actor = { id: req.user!.id, name:
        [req.user!.firstName, req.user!.lastName].filter(Boolean).join(" ") ||
        req.user!.username };
      await setYearLock(schoolYearId, locked, actor);

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        `Year Grade Lock: ${year.label}`,
        "Config",
        `Year grade lock for ${year.label} ${locked ? "LOCKED" : "UNLOCKED"} by admin`,
        req.ip as string | undefined,
        AuditSeverity.WARNING
      );

      res.json({ message: `Year grade lock for ${year.label} ${locked ? "locked" : "unlocked"}`, schoolYearId, locked });
    } catch (error) {
      logger.error("Error toggling year lock:", error);
      res.status(500).json({ message: "Failed to toggle year lock" });
    }
  });

  router.post("/term-locks/:schoolYearId/:term", authenticateToken, requireAdmin, validate(termLockToggleSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { schoolYearId: syId, term } = req.params as { schoolYearId: string; term: string };
      const { locked } = req.body;

      const year = await prisma.schoolYear.findUnique({ where: { id: syId } });
      if (!year) {
        res.status(404).json({ message: "School year not found" });
        return;
      }

      const actor = { id: req.user!.id, name:
        [req.user!.firstName, req.user!.lastName].filter(Boolean).join(" ") ||
        req.user!.username };
      await setTermLock(syId, term as Term, locked, actor);

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        `Term Grade Lock: ${year.label} ${term}`,
        "Config",
        `Term grade lock for ${term} of ${year.label} ${locked ? "LOCKED" : "UNLOCKED"} by admin`,
        req.ip as string | undefined,
        AuditSeverity.WARNING
      );

      res.json({ message: `Term grade lock for ${term} of ${year.label} ${locked ? "locked" : "unlocked"}`, schoolYearId: syId, term, locked });
    } catch (error) {
      logger.error("Error toggling term lock:", error);
      res.status(500).json({ message: "Failed to toggle term lock" });
    }
  });

  router.post(
    "/settings/sync-enrollpro",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const settings = await syncEnrollProBranding();

        await createAuditLog(
          AuditAction.CONFIG,
          req.user!,
          "System Settings",
          "Config",
          "Synced branding and school info from EnrollPro",
          req.ip,
          AuditSeverity.INFO
        );

        res.json({ message: "Successfully synced from EnrollPro", settings: sanitizeSettings(settings) });
      } catch (error) {
        logger.error("Error syncing from EnrollPro:", error instanceof Error ? error.message : error);
        res.status(500).json({
          message: "Failed to sync from EnrollPro",
        });
      }
    }
  );

  router.post(
    "/settings/reset-term-dates",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        await prisma.systemSettings.update({
          where: { id: "main" },
          data: {
            t1StartDate: null,
            t1EndDate: null,
            t2StartDate: null,
            t2EndDate: null,
            t3StartDate: null,
            t3EndDate: null,
            termDatesDerived: false,
          },
        });

        await createAuditLog(
          AuditAction.CONFIG,
          req.user!,
          "System Settings",
          "Config",
          "Term dates cleared — will be repopulated from EnrollPro on next sync",
          req.ip,
          AuditSeverity.WARNING
        );

        // Trigger an immediate branding sync to repopulate from EnrollPro
        const settings = await syncEnrollProBranding();

        res.json({ message: "Term dates reset and repopulated from EnrollPro", settings: sanitizeSettings(settings) });
      } catch (error) {
        logger.error("Error resetting term dates:", error);
        res.status(500).json({ message: "Failed to reset term dates" });
      }
    }
  );

  // ── EnrollPro Credentials ────────────────────────────────────────────────

  router.get("/settings/enrollpro-credentials", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const settings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
      res.json({
        enrollproUrl: settings?.enrollproUrl || "",
        enrollproAccountName: settings?.enrollproAccountName || "",
        enrollproPassword: settings?.enrollproPassword ? "••••••••" : "",
        enrollproIntegrationKey: settings?.enrollproIntegrationKey ? "••••••••" : "",
        hasCredentials: !!(settings?.enrollproAccountName && settings?.enrollproPassword),
      });
    } catch (error) {
      logger.error("Error fetching EnrollPro credentials:", error);
      res.status(500).json({ message: "Failed to fetch EnrollPro credentials" });
    }
  });

  router.put("/settings/enrollpro-credentials", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { enrollproUrl, enrollproAccountName, enrollproPassword, enrollproIntegrationKey } = req.body;

      const updateData: Record<string, string | null> = {};
      if (typeof enrollproUrl === "string") updateData.enrollproUrl = enrollproUrl.trim() || null;
      if (typeof enrollproAccountName === "string") updateData.enrollproAccountName = enrollproAccountName.trim() || null;
      if (typeof enrollproPassword === "string" && enrollproPassword !== "••••••••") updateData.enrollproPassword = enrollproPassword.trim() || null;
      if (typeof enrollproIntegrationKey === "string" && enrollproIntegrationKey !== "••••••••") updateData.enrollproIntegrationKey = enrollproIntegrationKey.trim() || null;

      if (Object.keys(updateData).length === 0) {
        res.status(400).json({ message: "No valid fields provided" });
        return;
      }

      const settings = await prisma.systemSettings.upsert({
        where: { id: "main" },
        update: updateData,
        create: { id: "main", ...updateData },
      });

      invalidateEnrollProCredentials();

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "System Settings",
        "Config",
        "Updated EnrollPro credentials",
        req.ip,
        AuditSeverity.WARNING
      );

      res.json({ message: "EnrollPro credentials updated", hasCredentials: !!(settings.enrollproAccountName && settings.enrollproPassword) });
    } catch (error) {
      logger.error("Error updating EnrollPro credentials:", error);
      res.status(500).json({ message: "Failed to update EnrollPro credentials" });
    }
  });

  // ── Term Display Labels ──────────────────────────────────────────────────

  router.get("/term-labels", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const labels = await getActiveTermLabels();
      res.json({ termLabels: labels });
    } catch (error) {
      logger.error("Error fetching term labels:", error);
      res.status(500).json({ message: "Failed to fetch term labels" });
    }
  });

  router.put("/term-labels", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { termLabelT1, termLabelT2, termLabelT3 } = req.body;

      const settings = await prisma.systemSettings.findUnique({
        where: { id: "main" },
        select: { schoolYearId: true },
      });

      if (!settings?.schoolYearId) {
        res.status(400).json({ message: "No active school year linked. Set a school year first." });
        return;
      }

      const updates: Record<string, string> = {};
      if (typeof termLabelT1 === "string" && termLabelT1.trim()) updates.termLabelT1 = termLabelT1.trim();
      if (typeof termLabelT2 === "string" && termLabelT2.trim()) updates.termLabelT2 = termLabelT2.trim();
      if (typeof termLabelT3 === "string" && termLabelT3.trim()) updates.termLabelT3 = termLabelT3.trim();

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ message: "No valid term labels provided" });
        return;
      }

      const updatedYear = await prisma.schoolYear.update({
        where: { id: settings.schoolYearId },
        data: updates,
      });

      invalidateSchoolYearCache();

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "Term Labels",
        "Config",
        `Updated term labels: T1="${updatedYear.termLabelT1}", T2="${updatedYear.termLabelT2}", T3="${updatedYear.termLabelT3}"`,
        req.ip as string | undefined,
        AuditSeverity.CRITICAL
      );

      res.json({
        message: "Term labels updated",
        termLabels: {
          T1: updatedYear.termLabelT1,
          T2: updatedYear.termLabelT2,
          T3: updatedYear.termLabelT3,
        },
      });
    } catch (error) {
      logger.error("Error updating term labels:", error);
      res.status(500).json({ message: "Failed to update term labels" });
    }
  });

  router.get("/settings/stream", authenticateSseToken, (req: AuthRequest, res: Response): void => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const heartbeat = setInterval(() => {
      res.write(": heartbeat\n\n");
    }, 30000);

    addSettingsSseClient(res);

    req.on("close", () => {
      clearInterval(heartbeat);
      removeSettingsSseClient(res);
    });
  });
}
