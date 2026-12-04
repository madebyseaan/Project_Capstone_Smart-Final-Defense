import { Router, Response } from "express";
import { SubjectType, AuditAction, AuditSeverity, GradeStatus, GradingMode } from "@prisma/client";
import { authenticateToken, AuthRequest } from "../../middleware/auth";
import { prisma } from "../../lib/prisma";
import { createAuditLog } from "../../lib/audit";
import { getTransmutationTable, invalidateTransmutationCache } from "../../lib/transmutationCache";
import { validateTransmutationEntries, validateTransmutationRowChange } from "../../lib/transmutationValidation";
import {
  getActiveTermLabels,
  getActiveSchoolYear,
  getActiveSchoolYearLabel,
  invalidateSchoolYearCache,
} from "../../lib/schoolYearResolver";
import {
  invalidateGradingModeCache,
  recommendedModeForSchoolYear,
} from "../../lib/gradingMode";
import { logger } from "../../lib/logger";
import { validate } from "../../middleware/validate";
import { gradingConfigSchema, gradingModeUpdateSchema } from "../../schemas/admin";
import {
  describeRecomputeScope,
  recomputeStoredGrades,
  type RecomputeScope,
  type RecomputeSummary,
} from "../../lib/gradeRecalc";
import { ensureGradingConfigs } from "../../lib/gradingConfig";
import { requireAdmin } from "./helpers";

interface RealignActor {
  id?: string | null;
  username?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  role: string;
}

interface RealignOptions {
  /** Defaults to the active school year (DEC-0: historical years stay frozen). */
  schoolYear?: string;
  /** Explicit opt-in to recompute every school year. Audited as CRITICAL. */
  allYears?: boolean;
  actor?: RealignActor;
  ipAddress?: string;
}

/**
 * Weights/transmutation changes invalidate every stored quarterlyGrade.
 * Re-derive them from the stored category PS values so teacher and registrar
 * surfaces stay aligned (see lib/gradeRecalc.ts).
 *
 * Scoped to the active school year by default. Recomputing all years — which
 * rewrites historical grades — requires `allYears: true` and leaves a
 * CRITICAL audit entry.
 */
async function realignStoredGrades(
  context: string,
  options: RealignOptions = {},
): Promise<RecomputeSummary | null> {
  try {
    let scope: RecomputeScope;
    if (options.allYears) {
      scope = { allYears: true };
    } else {
      const schoolYear = options.schoolYear ?? (await getActiveSchoolYearLabel());
      scope = { schoolYear };
    }

    const summary = await recomputeStoredGrades(scope);
    logger.info(
      `[GradingConfig] Stored grades realigned after ${context} (${describeRecomputeScope(scope)}): ` +
        `${summary.updated}/${summary.scanned} updated`,
    );

    if (options.allYears) {
      await createAuditLog(
        AuditAction.CONFIG,
        options.actor ?? { id: "system", firstName: "Grade", lastName: "Recalc", role: "SYSTEM" },
        "Grading Weights",
        "Config",
        `Recomputed stored grades for ALL school years after ${context}: ` +
          `${summary.updated}/${summary.scanned} updated. Historical years were included by explicit request.`,
        options.ipAddress,
        AuditSeverity.CRITICAL,
        undefined,
        { scope: "ALL_YEARS", context, scanned: summary.scanned, updated: summary.updated },
      );
    }

    return summary;
  } catch (err: any) {
    logger.error(`[GradingConfig] Stored grade realignment after ${context} failed:`, err.message);
    if (options.allYears) {
      await createAuditLog(
        AuditAction.CONFIG,
        options.actor ?? { id: "system", firstName: "Grade", lastName: "Recalc", role: "SYSTEM" },
        "Grading Weights",
        "Config",
        `All-years grade recompute after ${context} FAILED: ${err.message}`,
        options.ipAddress,
        AuditSeverity.CRITICAL,
        undefined,
        { scope: "ALL_YEARS", context, failed: true },
      );
    }
    return null;
  }
}

/**
 * Additive usage data for the Grading Config page: the active-year subjects
 * that actually use each subject type. Read-only display hints; never affects
 * weight resolution.
 */
async function withUsage<T extends { subjectType: SubjectType }>(
  configs: T[],
): Promise<
  Array<
    T & {
      usageCount: number;
      subjects: Array<{ id: string; code: string; name: string }>;
    }
  >
> {
  const activeSchoolYear = await getActiveSchoolYear();
  const subjects = await prisma.subject.findMany({
    where: {
      classAssignments: { some: { schoolYear: activeSchoolYear.label } },
    },
    select: { id: true, code: true, name: true, type: true },
    orderBy: { name: "asc" },
  });

  const byType = new Map<
    SubjectType,
    Array<{ id: string; code: string; name: string }>
  >();
  for (const subject of subjects) {
    const list = byType.get(subject.type) ?? [];
    list.push({ id: subject.id, code: subject.code, name: subject.name });
    byType.set(subject.type, list);
  }

  return configs.map((config) => {
    const list = byType.get(config.subjectType) ?? [];
    return { ...config, usageCount: list.length, subjects: list };
  });
}

export default function (router: Router) {
  // ── Grading Config ─────────────────────────────────────────────────────

  router.get("/grading-config", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      // Self-heals a wiped/missing config table and normalizes drifted DepEd
      // defaults. Admin-customized rows are never overwritten.
      const ensured = await ensureGradingConfigs(prisma);

      if (ensured.created.length > 0 || ensured.normalized.length > 0) {
        await realignStoredGrades("grading-config normalization");
      }

      const configs = await withUsage(
        await prisma.gradingConfig.findMany({
          orderBy: { subjectType: "asc" },
        }),
      );

      let termLabels = { T1: "Term 1", T2: "Term 2", T3: "Term 3" };
      try {
        termLabels = await getActiveTermLabels();
      } catch (e: any) {
        logger.warn("[GradingConfig] Failed to resolve term labels, using defaults.", e.message);
      }

      res.json({ configs, termLabels });
    } catch (error) {
      logger.error("Error fetching grading configs:", error);
      res.status(500).json({ message: "Failed to fetch grading configurations" });
    }
  });

  router.put("/grading-config/:subjectType", authenticateToken, requireAdmin, validate(gradingConfigSchema), async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { subjectType } = req.params;
      const { writtenWorkWeight, performanceTaskWeight, quarterlyAssessWeight } = req.body;

      const total = writtenWorkWeight + performanceTaskWeight + quarterlyAssessWeight;
      if (total !== 100) {
        res.status(400).json({ message: `Weights must sum to 100%. Current sum: ${total}%` });
        return;
      }

      const config = await prisma.gradingConfig.upsert({
        where: { subjectType: subjectType as SubjectType },
        update: {
          writtenWorkWeight,
          performanceTaskWeight,
          quarterlyAssessWeight,
          isDepEdDefault: false,
        },
        create: {
          subjectType: subjectType as SubjectType,
          writtenWorkWeight,
          performanceTaskWeight,
          quarterlyAssessWeight,
          isDepEdDefault: false,
        },
      });

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "Grading Weights",
        "Config",
        `Updated ${subjectType} grading weights: WW ${writtenWorkWeight}%, PT ${performanceTaskWeight}%, QA ${quarterlyAssessWeight}%`,
        req.ip,
        AuditSeverity.CRITICAL
      );

      await realignStoredGrades(`grading weights update (${subjectType})`);

      res.json({ message: "Grading configuration updated successfully", config });
    } catch (error) {
      logger.error("Error updating grading config:", error);
      res.status(500).json({ message: "Failed to update grading configuration" });
    }
  });

  router.post("/grading-config/reset", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const defaults = [
        { subjectType: SubjectType.CORE, ww: 20, pt: 50, qa: 30 },
        { subjectType: 'MATH_SCIENCE' as SubjectType, ww: 20, pt: 50, qa: 30 },
        { subjectType: SubjectType.MAPEH, ww: 20, pt: 60, qa: 20 },
        { subjectType: SubjectType.TLE, ww: 20, pt: 60, qa: 20 },
      ];

      for (const config of defaults) {
        await prisma.gradingConfig.upsert({
          where: { subjectType: config.subjectType },
          update: {
            writtenWorkWeight: config.ww,
            performanceTaskWeight: config.pt,
            quarterlyAssessWeight: config.qa,
            isDepEdDefault: true,
          },
          create: {
            subjectType: config.subjectType,
            writtenWorkWeight: config.ww,
            performanceTaskWeight: config.pt,
            quarterlyAssessWeight: config.qa,
            isDepEdDefault: true,
          },
        });
      }

      await createAuditLog(
        AuditAction.CONFIG,
        req.user!,
        "Grading Weights",
        "Config",
        "Reset all grading weights to DepEd defaults",
        req.ip,
        AuditSeverity.CRITICAL
      );

      await realignStoredGrades("grading weights reset");

      const configs = await withUsage(
        await prisma.gradingConfig.findMany({
          orderBy: { subjectType: "asc" },
        }),
      );

      let termLabels = { T1: "Term 1", T2: "Term 2", T3: "Term 3" };
      try {
        termLabels = await getActiveTermLabels();
      } catch (e: any) {
        logger.warn("[GradingConfig] Failed to resolve term labels, using defaults.", e.message);
      }

      res.json({ message: "Grading configurations reset to defaults", configs, termLabels });
    } catch (error) {
      logger.error("Error resetting grading configs:", error);
      res.status(500).json({ message: "Failed to reset grading configurations" });
    }
  });

  // ── Grading Mode ─────────────────────────────────────────────────────────

  /**
   * Dangerous, explicit repair: recompute every stored grade across every
   * school year. Historical years are frozen by default (DEC-0), so this
   * endpoint requires a typed confirmation and writes a CRITICAL audit entry.
   */
  router.post("/grading-config/recompute-all-years", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const confirm = req.body?.confirm;
      if (confirm !== "RECOMPUTE_ALL_YEARS") {
        res.status(400).json({
          code: "CONFIRMATION_REQUIRED",
          message:
            'All-years recompute rewrites historical grades. Send { "confirm": "RECOMPUTE_ALL_YEARS" } to proceed.',
        });
        return;
      }

      const summary = await realignStoredGrades("manual all-years recompute", {
        allYears: true,
        actor: req.user
          ? {
              id: req.user.id,
              username: req.user.username,
              firstName: req.user.firstName,
              lastName: req.user.lastName,
              role: req.user.role,
            }
          : undefined,
        ipAddress: req.ip,
      });

      if (!summary) {
        res.status(500).json({ message: "All-years grade recompute failed. Check server logs." });
        return;
      }

      res.json({ scope: "ALL_YEARS", recompute: summary });
    } catch (err: any) {
      logger.error("Error running all-years grade recompute:", err);
      res.status(500).json({ message: "Failed to recompute grades for all school years" });
    }
  });

  type GradingModeGuard = {
    canChange: boolean;
    blockedReason: string | null;
    gradeCount: number;
  };

  function blockedModeMessage(reason: string): string {
    switch (reason) {
      case "ARCHIVED_SCHOOL_YEAR":
        return "The active school year is archived. Grading mode cannot be changed.";
      case "FINALIZED_GRADES":
        return "This school year has finalized grades. Unfinalize the term grades before changing the grading mode.";
      case "EOSY_FINALIZED":
        return "This school year is EOSY-finalized. Unfinalize EOSY before changing the grading mode.";
      default:
        return "The grading mode cannot be changed right now.";
    }
  }

  async function getGradingModeGuard(year: {
    label: string;
    status: string;
    archivedAt: Date | null;
  }): Promise<GradingModeGuard> {
    if (year.status === "ARCHIVED" || year.archivedAt) {
      return { canChange: false, blockedReason: "ARCHIVED_SCHOOL_YEAR", gradeCount: 0 };
    }

    const [finalizedCount, eosyCount, gradeCount] = await Promise.all([
      prisma.grade.count({
        where: {
          classAssignment: { is: { schoolYear: year.label } },
          status: { in: [GradeStatus.FINALIZED, GradeStatus.LOCKED] },
        },
      }),
      prisma.gradeSnapshot.count({
        where: {
          schoolYear: year.label,
          snapshot: { path: ["source"], equals: "EOSY_FINALIZE" },
        },
      }),
      prisma.grade.count({
        where: { classAssignment: { is: { schoolYear: year.label } } },
      }),
    ]);

    if (eosyCount > 0) {
      return { canChange: false, blockedReason: "EOSY_FINALIZED", gradeCount };
    }
    if (finalizedCount > 0) {
      return { canChange: false, blockedReason: "FINALIZED_GRADES", gradeCount };
    }
    return { canChange: true, blockedReason: null, gradeCount };
  }

  function emptyRecomputeSummary() {
    return {
      scanned: 0,
      updated: 0,
      unrecomputable: 0,
      durationMs: 0,
      byMode: {
        [GradingMode.TRANSMUTED]: 0,
        [GradingMode.ZERO_BASED]: 0,
      },
    };
  }

  router.get("/grading-mode", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const year = await getActiveSchoolYear();
      const guard = await getGradingModeGuard(year);

      res.json({
        mode: year.gradingMode,
        recommendedMode: recommendedModeForSchoolYear(year.label),
        schoolYear: { id: year.id, label: year.label, status: year.status },
        canChange: guard.canChange,
        blockedReason: guard.blockedReason,
        gradeCount: guard.gradeCount,
      });
    } catch (err: any) {
      logger.error("Error fetching grading mode:", err);
      res.status(409).json({
        code: "NO_ACTIVE_SCHOOL_YEAR",
        message: "No active school year found.",
      });
    }
  });

  router.put(
    "/grading-mode",
    authenticateToken,
    requireAdmin,
    validate(gradingModeUpdateSchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const mode = req.body.mode as GradingMode;
        const year = await getActiveSchoolYear();
        const guard = await getGradingModeGuard(year);

        if (!guard.canChange) {
          res.status(409).json({
            code: guard.blockedReason,
            message: blockedModeMessage(guard.blockedReason ?? "BLOCKED"),
          });
          return;
        }

        if (year.gradingMode === mode) {
          res.json({
            mode,
            schoolYear: { id: year.id, label: year.label },
            recompute: emptyRecomputeSummary(),
          });
          return;
        }

        if (mode === GradingMode.TRANSMUTED) {
          const table = await getTransmutationTable();
          const validationError = validateTransmutationEntries(table);
          if (validationError) {
            res.status(409).json({
              code: "INVALID_TRANSMUTATION_TABLE",
              message: validationError,
            });
            return;
          }
        }

        await prisma.schoolYear.update({
          where: { id: year.id },
          data: { gradingMode: mode },
        });

        invalidateSchoolYearCache();
        invalidateGradingModeCache();
        invalidateTransmutationCache();

        let recompute;
        try {
          recompute = await recomputeStoredGrades({
            schoolYear: year.label,
            modeOverride: mode,
          });
        } catch (recomputeError: any) {
          logger.error("Error recomputing grades after grading mode change:", recomputeError);
          await createAuditLog(
            AuditAction.UPDATE,
            {
              id: req.user?.id,
              firstName: req.user?.firstName,
              lastName: req.user?.lastName,
              role: req.user?.role ?? "ADMIN",
            },
            "GradingMode",
            "CONFIG",
            `Changed grading mode to ${mode} for SY ${year.label}, but grade recompute failed: ${recomputeError?.message ?? recomputeError}`,
            (req.ip as string) || req.socket?.remoteAddress,
            AuditSeverity.WARNING,
            year.id,
          );
          res.status(500).json({
            code: "RECOMPUTE_FAILED",
            message: "Grading mode was changed, but stored grades could not be realigned. Retry the recompute.",
            mode,
            schoolYear: { id: year.id, label: year.label },
          });
          return;
        }

        await createAuditLog(
          AuditAction.UPDATE,
          {
            id: req.user?.id,
            firstName: req.user?.firstName,
            lastName: req.user?.lastName,
            role: req.user?.role ?? "ADMIN",
          },
          "GradingMode",
          "CONFIG",
          `Changed grading mode to ${mode} for SY ${year.label} (${recompute.updated}/${recompute.scanned} grades recomputed)`,
          (req.ip as string) || req.socket?.remoteAddress,
          AuditSeverity.INFO,
          year.id,
        );

        res.json({
          mode,
          schoolYear: { id: year.id, label: year.label },
          recompute,
        });
      } catch (err: any) {
        logger.error("Error updating grading mode:", err);
        res.status(500).json({ message: "Failed to update grading mode" });
      }
    },
  );

  router.post("/grading-mode/recompute", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const year = await getActiveSchoolYear();
      const recompute = await recomputeStoredGrades({ schoolYear: year.label });
      res.json({
        schoolYear: { id: year.id, label: year.label },
        recompute,
      });
    } catch (err: any) {
      logger.error("Error recomputing grading mode grades:", err);
      res.status(500).json({ message: "Failed to recompute grades for the active school year" });
    }
  });

  // ── Transmutation Table CRUD ─────────────────────────────────────────────

  router.get("/transmutation-table", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      const table = await getTransmutationTable();
      res.json(table);
    } catch (err: any) {
      logger.error("Error fetching transmutation table:", err);
      res.status(500).json({ message: "Failed to fetch transmutation table" });
    }
  });

  router.put("/transmutation-table", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { entries } = req.body;
      if (!Array.isArray(entries) || entries.length === 0) {
        res.status(400).json({ message: "entries array is required and must not be empty" });
        return;
      }

      const validationError = validateTransmutationEntries(entries);
      if (validationError) {
        res.status(400).json({ message: validationError });
        return;
      }

      await prisma.$transaction(async (tx) => {
        await tx.transmutationEntry.deleteMany({});
        await tx.transmutationEntry.createMany({
          data: entries.map((e: { minGrade: number; maxGrade: number; transmutedGrade: number }) => ({
            minGrade: e.minGrade,
            maxGrade: e.maxGrade,
            transmutedGrade: e.transmutedGrade,
            isDefault: true,
          })),
        });
      });

      invalidateTransmutationCache();

      await createAuditLog(
        AuditAction.UPDATE,
        { id: req.user?.id, firstName: req.user?.firstName, lastName: req.user?.lastName, role: req.user?.role ?? "ADMIN" },
        "TransmutationTable",
        "CONFIG",
        `Replaced transmutation table with ${entries.length} entries`,
      );

      await realignStoredGrades("transmutation table replace");

      const table = await getTransmutationTable();
      res.json(table);
    } catch (err: any) {
      logger.error("Error updating transmutation table:", err);
      res.status(500).json({ message: "Failed to update transmutation table" });
    }
  });

  router.post("/transmutation-table/rows", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { minGrade, maxGrade, transmutedGrade } = req.body;
      if (minGrade == null || maxGrade == null || transmutedGrade == null) {
        res.status(400).json({ message: "minGrade, maxGrade, and transmutedGrade are required" });
        return;
      }

      const existing = await prisma.transmutationEntry.findMany();
      const validationError = validateTransmutationRowChange(existing, { minGrade, maxGrade, transmutedGrade });
      if (validationError) {
        res.status(400).json({ message: validationError });
        return;
      }

      const row = await prisma.transmutationEntry.create({
        data: { minGrade, maxGrade, transmutedGrade, isDefault: false },
      });

      invalidateTransmutationCache();
      const recompute = await realignStoredGrades("transmutation row add");
      await createAuditLog(
        AuditAction.CREATE,
        req.user!,
        `Transmutation row: ${row.minGrade}–${row.maxGrade} → ${row.transmutedGrade}`,
        "Config",
        `Added transmutation row ${row.minGrade}–${row.maxGrade} → ${row.transmutedGrade}; ` +
          `${recompute?.updated ?? 0}/${recompute?.scanned ?? 0} stored grades realigned`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        row.id,
        {
          minGrade: row.minGrade,
          maxGrade: row.maxGrade,
          transmutedGrade: row.transmutedGrade,
          recompute,
        },
      );
      res.status(201).json(row);
    } catch (err: any) {
      logger.error("Error adding transmutation row:", err);
      res.status(500).json({ message: "Failed to add transmutation row" });
    }
  });

  router.put("/transmutation-table/:id", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = req.params.id as string;
      const { minGrade, maxGrade, transmutedGrade } = req.body;

      if (minGrade == null || maxGrade == null || transmutedGrade == null) {
        res.status(400).json({ message: "minGrade, maxGrade, and transmutedGrade are required" });
        return;
      }

      const existing = await prisma.transmutationEntry.findMany();
      const validationError = validateTransmutationRowChange(
        existing,
        { minGrade, maxGrade, transmutedGrade },
        id
      );
      if (validationError) {
        res.status(400).json({ message: validationError });
        return;
      }

      const previous = existing.find((entry) => entry.id === id);
      const row = await prisma.transmutationEntry.update({
        where: { id },
        data: { minGrade, maxGrade, transmutedGrade },
      });

      invalidateTransmutationCache();
      const recompute = await realignStoredGrades("transmutation row update");
      await createAuditLog(
        AuditAction.UPDATE,
        req.user!,
        `Transmutation row: ${row.minGrade}–${row.maxGrade} → ${row.transmutedGrade}`,
        "Config",
        previous
          ? `Updated transmutation row ${previous.minGrade}–${previous.maxGrade} → ${previous.transmutedGrade} ` +
            `to ${row.minGrade}–${row.maxGrade} → ${row.transmutedGrade}; ` +
            `${recompute?.updated ?? 0}/${recompute?.scanned ?? 0} stored grades realigned`
          : `Updated transmutation row ${row.id}; ${recompute?.updated ?? 0}/${recompute?.scanned ?? 0} stored grades realigned`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        id,
        { before: previous ?? null, after: row, recompute },
      );
      res.json(row);
    } catch (err: any) {
      if (err.code === "P2025") {
        res.status(404).json({ message: "Entry not found" });
      } else {
        logger.error("Error updating transmutation row:", err);
        res.status(500).json({ message: "Failed to update transmutation row" });
      }
    }
  });

  router.delete("/transmutation-table/:id", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const id = req.params.id as string;

      const existing = await prisma.transmutationEntry.findMany();
      const validationError = validateTransmutationRowChange(existing, null, id);
      if (validationError) {
        res.status(400).json({ message: validationError });
        return;
      }

      const previous = existing.find((entry) => entry.id === id);
      await prisma.transmutationEntry.delete({ where: { id } });
      invalidateTransmutationCache();
      const recompute = await realignStoredGrades("transmutation row delete");
      await createAuditLog(
        AuditAction.DELETE,
        req.user!,
        previous
          ? `Transmutation row: ${previous.minGrade}–${previous.maxGrade} → ${previous.transmutedGrade}`
          : `Transmutation row: ${id}`,
        "Config",
        `${previous ? `Deleted transmutation row ${previous.minGrade}–${previous.maxGrade} → ${previous.transmutedGrade}` : `Deleted transmutation row ${id}`}; ` +
          `${recompute?.updated ?? 0}/${recompute?.scanned ?? 0} stored grades realigned`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        id,
        { before: previous ?? null, recompute },
      );
      res.json({ message: "Deleted" });
    } catch (err: any) {
      if (err.code === "P2025") {
        res.status(404).json({ message: "Entry not found" });
      } else {
        logger.error("Error deleting transmutation row:", err);
        res.status(500).json({ message: "Failed to delete transmutation row" });
      }
    }
  });

  router.post("/transmutation-table/reset", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      // Adjusted Transmutation Table (DepEd Order No. 015, s. 2026) — SY 2026-2027.
      const defaultEntries = [
        { minGrade: 0.00, maxGrade: 4.67, transmutedGrade: 60 },
        { minGrade: 4.68, maxGrade: 9.34, transmutedGrade: 61 },
        { minGrade: 9.35, maxGrade: 14.00, transmutedGrade: 62 },
        { minGrade: 14.01, maxGrade: 18.67, transmutedGrade: 63 },
        { minGrade: 18.68, maxGrade: 23.34, transmutedGrade: 64 },
        { minGrade: 23.35, maxGrade: 28.00, transmutedGrade: 65 },
        { minGrade: 28.01, maxGrade: 32.67, transmutedGrade: 66 },
        { minGrade: 32.68, maxGrade: 37.33, transmutedGrade: 67 },
        { minGrade: 37.34, maxGrade: 42.00, transmutedGrade: 68 },
        { minGrade: 42.01, maxGrade: 46.66, transmutedGrade: 69 },
        { minGrade: 46.67, maxGrade: 51.33, transmutedGrade: 70 },
        { minGrade: 51.34, maxGrade: 56.00, transmutedGrade: 71 },
        { minGrade: 56.01, maxGrade: 60.66, transmutedGrade: 72 },
        { minGrade: 60.67, maxGrade: 65.33, transmutedGrade: 73 },
        { minGrade: 65.34, maxGrade: 69.99, transmutedGrade: 74 },
        { minGrade: 70.00, maxGrade: 71.17, transmutedGrade: 75 },
        { minGrade: 71.18, maxGrade: 72.35, transmutedGrade: 76 },
        { minGrade: 72.36, maxGrade: 73.53, transmutedGrade: 77 },
        { minGrade: 73.54, maxGrade: 74.71, transmutedGrade: 78 },
        { minGrade: 74.72, maxGrade: 75.89, transmutedGrade: 79 },
        { minGrade: 75.90, maxGrade: 77.07, transmutedGrade: 80 },
        { minGrade: 77.08, maxGrade: 78.25, transmutedGrade: 81 },
        { minGrade: 78.26, maxGrade: 79.43, transmutedGrade: 82 },
        { minGrade: 79.44, maxGrade: 80.61, transmutedGrade: 83 },
        { minGrade: 80.62, maxGrade: 81.79, transmutedGrade: 84 },
        { minGrade: 81.80, maxGrade: 82.97, transmutedGrade: 85 },
        { minGrade: 82.98, maxGrade: 84.15, transmutedGrade: 86 },
        { minGrade: 84.16, maxGrade: 85.33, transmutedGrade: 87 },
        { minGrade: 85.34, maxGrade: 86.51, transmutedGrade: 88 },
        { minGrade: 86.52, maxGrade: 87.69, transmutedGrade: 89 },
        { minGrade: 87.70, maxGrade: 88.87, transmutedGrade: 90 },
        { minGrade: 88.88, maxGrade: 90.05, transmutedGrade: 91 },
        { minGrade: 90.06, maxGrade: 91.23, transmutedGrade: 92 },
        { minGrade: 91.24, maxGrade: 92.41, transmutedGrade: 93 },
        { minGrade: 92.42, maxGrade: 93.59, transmutedGrade: 94 },
        { minGrade: 93.60, maxGrade: 94.77, transmutedGrade: 95 },
        { minGrade: 94.78, maxGrade: 95.95, transmutedGrade: 96 },
        { minGrade: 95.96, maxGrade: 97.13, transmutedGrade: 97 },
        { minGrade: 97.14, maxGrade: 98.31, transmutedGrade: 98 },
        { minGrade: 98.32, maxGrade: 99.49, transmutedGrade: 99 },
        { minGrade: 99.50, maxGrade: 100.00, transmutedGrade: 100 },
      ];

      await prisma.$transaction(async (tx) => {
        await tx.transmutationEntry.deleteMany({});
        await tx.transmutationEntry.createMany({
          data: defaultEntries.map((e) => ({ ...e, isDefault: true })),
        });
      });

      invalidateTransmutationCache();

      await createAuditLog(
        AuditAction.UPDATE,
        { id: req.user?.id, firstName: req.user?.firstName, lastName: req.user?.lastName, role: req.user?.role ?? "ADMIN" },
        "TransmutationTable",
        "CONFIG",
        "Reset transmutation table to DepEd defaults (41 entries)",
      );

      await realignStoredGrades("transmutation table reset");

      const table = await getTransmutationTable();
      res.json(table);
    } catch (err: any) {
      logger.error("Error resetting transmutation table:", err);
      res.status(500).json({ message: "Failed to reset transmutation table" });
    }
  });

  // ── Per-Subject Weight Overrides ─────────────────────────────────────────

  router.get("/subject-weights", authenticateToken, requireAdmin, async (_req: AuthRequest, res: Response): Promise<void> => {
    try {
      // Operational view: only subjects actually taught in the active school year.
      // The Subject table accumulates every code ever seen by Atlas sync and has no
      // isActive flag, so unfiltered reads resurface archived/stale subjects.
      const activeSchoolYear = await getActiveSchoolYear();
      const subjects = await prisma.subject.findMany({
        where: {
          classAssignments: {
            some: { schoolYear: activeSchoolYear.label, isActive: true },
          },
        },
        select: {
          id: true,
          code: true,
          name: true,
          type: true,
          writtenWorkWeight: true,
          perfTaskWeight: true,
          quarterlyAssessWeight: true,
          classAssignments: {
            where: { schoolYear: activeSchoolYear.label, isActive: true },
            select: { section: { select: { gradeLevel: true } } },
          },
        },
      });

      const gradeOrder: Record<string, number> = {
        GRADE_7: 7,
        GRADE_8: 8,
        GRADE_9: 9,
        GRADE_10: 10,
      };

      const result = subjects
        .map(({ classAssignments, ...s }) => {
          const gradeLevels = Array.from(
            new Set(classAssignments.map((a) => a.section.gradeLevel)),
          ).sort((a, b) => (gradeOrder[a] ?? 99) - (gradeOrder[b] ?? 99));
          return {
            ...s,
            gradeLevels,
            hasOverride: s.writtenWorkWeight !== null && s.perfTaskWeight !== null && s.quarterlyAssessWeight !== null,
          };
        })
        .sort((a, b) => {
          const gradeDiff = (gradeOrder[a.gradeLevels[0]] ?? 99) - (gradeOrder[b.gradeLevels[0]] ?? 99);
          return gradeDiff !== 0 ? gradeDiff : a.name.localeCompare(b.name) || a.code.localeCompare(b.code);
        });

      res.json(result);
    } catch (err: any) {
      logger.error("Error fetching subject weights:", err);
      res.status(500).json({ message: "Failed to fetch subject weights" });
    }
  });

  router.put("/subject-weights/:subjectId", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const subjectId = req.params.subjectId as string;
      const { writtenWorkWeight, perfTaskWeight, quarterlyAssessWeight } = req.body;

      if (writtenWorkWeight == null || perfTaskWeight == null || quarterlyAssessWeight == null) {
        res.status(400).json({ message: "writtenWorkWeight, perfTaskWeight, and quarterlyAssessWeight are required" });
        return;
      }

      const before = await prisma.subject.findUnique({
        where: { id: subjectId },
        select: {
          code: true,
          writtenWorkWeight: true,
          perfTaskWeight: true,
          quarterlyAssessWeight: true,
        },
      });

      const subject = await prisma.subject.update({
        where: { id: subjectId },
        data: {
          writtenWorkWeight: Number(writtenWorkWeight),
          perfTaskWeight: Number(perfTaskWeight),
          quarterlyAssessWeight: Number(quarterlyAssessWeight),
        },
      });

      const recompute = await realignStoredGrades(`subject weight override (${subject.code})`);

      await createAuditLog(
        AuditAction.UPDATE,
        req.user!,
        `Subject weights: ${subject.code}`,
        "Config",
        `Updated subject weights for ${subject.code}: WW ${before?.writtenWorkWeight ?? "—"} → ${subject.writtenWorkWeight}, ` +
          `PT ${before?.perfTaskWeight ?? "—"} → ${subject.perfTaskWeight}, ` +
          `TA ${before?.quarterlyAssessWeight ?? "—"} → ${subject.quarterlyAssessWeight}; ` +
          `${recompute?.updated ?? 0}/${recompute?.scanned ?? 0} stored grades realigned`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        subjectId,
        {
          before,
          after: {
            writtenWorkWeight: subject.writtenWorkWeight,
            perfTaskWeight: subject.perfTaskWeight,
            quarterlyAssessWeight: subject.quarterlyAssessWeight,
          },
          recompute,
        },
      );

      res.json(subject);
    } catch (err: any) {
      if (err.code === "P2025") {
        res.status(404).json({ message: "Subject not found" });
      } else {
        logger.error("Error updating subject weight:", err);
        res.status(500).json({ message: "Failed to update subject weight" });
      }
    }
  });

  router.delete("/subject-weights/:subjectId", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const subjectId = req.params.subjectId as string;

      const before = await prisma.subject.findUnique({
        where: { id: subjectId },
        select: {
          code: true,
          writtenWorkWeight: true,
          perfTaskWeight: true,
          quarterlyAssessWeight: true,
        },
      });

      const subject = await prisma.subject.update({
        where: { id: subjectId },
        data: {
          writtenWorkWeight: null,
          perfTaskWeight: null,
          quarterlyAssessWeight: null,
        },
      });

      const recompute = await realignStoredGrades(`subject weight override cleared (${subject.code})`);

      await createAuditLog(
        AuditAction.UPDATE,
        req.user!,
        `Subject weights cleared: ${subject.code}`,
        "Config",
        `Cleared subject weight override for ${subject.code}` +
          (before
            ? ` (was WW ${before.writtenWorkWeight}, PT ${before.perfTaskWeight}, TA ${before.quarterlyAssessWeight})`
            : "") +
          `; ${recompute?.updated ?? 0}/${recompute?.scanned ?? 0} stored grades realigned`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        subjectId,
        { before, recompute },
      );

      res.json(subject);
    } catch (err: any) {
      if (err.code === "P2025") {
        res.status(404).json({ message: "Subject not found" });
      } else {
        logger.error("Error clearing subject weight:", err);
        res.status(500).json({ message: "Failed to clear subject weight" });
      }
    }
  });

  router.post("/subject-weights/bulk", authenticateToken, requireAdmin, async (req: AuthRequest, res: Response): Promise<void> => {
    try {
      const { updates } = req.body;
      if (!Array.isArray(updates) || updates.length === 0) {
        res.status(400).json({ message: "updates array is required" });
        return;
      }

      await prisma.$transaction(async (tx) => {
        for (const u of updates) {
          await tx.subject.update({
            where: { id: u.subjectId },
            data: {
              writtenWorkWeight: u.writtenWorkWeight ?? null,
              perfTaskWeight: u.perfTaskWeight ?? null,
              quarterlyAssessWeight: u.quarterlyAssessWeight ?? null,
            },
          });
        }
      });

      const recompute = await realignStoredGrades(`subject weight bulk update (${updates.length} subjects)`);

      await createAuditLog(
        AuditAction.UPDATE,
        req.user!,
        `Subject weights bulk update: ${updates.length} subject(s)`,
        "Config",
        `Updated grading weights for ${updates.length} subject(s); ` +
          `${recompute?.updated ?? 0}/${recompute?.scanned ?? 0} stored grades realigned`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.CRITICAL,
        undefined,
        { subjectIds: updates.map((u: { subjectId: string }) => u.subjectId), recompute },
      );

      res.json({ message: `Updated ${updates.length} subjects` });
    } catch (err: any) {
      if (err.code === "P2025") {
        res.status(404).json({ message: "One or more subjects not found" });
      } else {
        logger.error("Error bulk updating subject weights:", err);
        res.status(500).json({ message: "Failed to bulk update subject weights" });
      }
    }
  });
}
