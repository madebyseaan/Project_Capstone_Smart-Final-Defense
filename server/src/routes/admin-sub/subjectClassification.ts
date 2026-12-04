/**
 * admin-sub/subjectClassification.ts — D1 admin review API.
 * Thin routes over lib/subjectClassificationReview.ts. Admin only.
 */

import { Router, Response } from "express";
import { authenticateToken, AuthRequest } from "../../middleware/auth";
import { logger } from "../../lib/logger";
import {
  SubjectClassificationReviewError,
  approveSubjectClassification,
  bulkApproveSubjectClassifications,
  clearSubjectClassificationOverride,
  getSubjectClassification,
  getSubjectClassificationHealth,
  listGradingProfileOptions,
  listKnownPrograms,
  listSubjectClassifications,
  overrideSubjectClassification,
  rejectSubjectClassification,
  type ReviewActor,
} from "../../lib/subjectClassificationReview";
import { requireAdmin } from "./helpers";

function actorFrom(req: AuthRequest): ReviewActor {
  return {
    id: req.user!.id,
    username: req.user!.username,
    firstName: req.user!.firstName,
    lastName: req.user!.lastName,
    role: req.user!.role,
  };
}

function ipFrom(req: AuthRequest): string | undefined {
  return (req.ip as string) || req.socket?.remoteAddress;
}

function sendError(res: Response, error: unknown, context: string): void {
  if (error instanceof SubjectClassificationReviewError) {
    res.status(error.status).json({ code: error.code, message: error.message });
    return;
  }
  logger.error(`Error ${context}:`, error);
  res.status(500).json({ message: `Failed to ${context}` });
}

function parseBoolean(raw: unknown, name: string): boolean | undefined {
  if (raw === undefined || raw === "") return undefined;
  if (raw === "true" || raw === "1") return true;
  if (raw === "false" || raw === "0") return false;
  throw new SubjectClassificationReviewError(
    400,
    "INVALID_FILTER",
    `${name} must be true or false.`,
  );
}

function parsePositiveInt(raw: unknown, fallback: number, name: string): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(value) || value < 1) {
    throw new SubjectClassificationReviewError(
      400,
      "INVALID_FILTER",
      `${name} must be a positive integer.`,
    );
  }
  return value;
}

function stringQuery(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  return value.length > 0 ? value : undefined;
}

export default function (router: Router) {
  router.get(
    "/subject-classification",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const result = await listSubjectClassifications({
          search: stringQuery(req.query.search),
          program: stringQuery(req.query.program),
          profile: stringQuery(req.query.profile),
          needsReview: parseBoolean(req.query.needsReview, "needsReview"),
          reason: stringQuery(req.query.reason),
          retired: parseBoolean(req.query.retired, "retired"),
          page: parsePositiveInt(req.query.page, 1, "page"),
          pageSize: parsePositiveInt(req.query.pageSize, 25, "pageSize"),
        });
        res.json(result);
      } catch (error) {
        sendError(res, error, "fetch subject classifications");
      }
    },
  );

  // Health must be registered before /:id so "health" is not treated as an id.
  router.get(
    "/subject-classification/health",
    authenticateToken,
    requireAdmin,
    async (_req: AuthRequest, res: Response): Promise<void> => {
      try {
        res.json(await getSubjectClassificationHealth());
      } catch (error) {
        sendError(res, error, "fetch subject classification health");
      }
    },
  );

  router.get(
    "/subject-classification/profiles",
    authenticateToken,
    requireAdmin,
    async (_req: AuthRequest, res: Response): Promise<void> => {
      try {
        res.json({ profiles: await listGradingProfileOptions() });
      } catch (error) {
        sendError(res, error, "fetch grading profile options");
      }
    },
  );

  router.get(
    "/subject-classification/programs",
    authenticateToken,
    requireAdmin,
    async (_req: AuthRequest, res: Response): Promise<void> => {
      try {
        res.json({ programs: await listKnownPrograms() });
      } catch (error) {
        sendError(res, error, "fetch program options");
      }
    },
  );

  router.post(
    "/subject-classification/bulk-approve",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const ids = req.body?.ids;
        if (
          !Array.isArray(ids) ||
          ids.length === 0 ||
          ids.some((id) => typeof id !== "string" || id.trim().length === 0)
        ) {
          throw new SubjectClassificationReviewError(
            400,
            "INVALID_IDS",
            "ids must be a non-empty array of subject ids.",
          );
        }
        if (ids.length > 100) {
          throw new SubjectClassificationReviewError(
            400,
            "TOO_MANY_IDS",
            "bulk-approve accepts at most 100 ids.",
          );
        }

        const result = await bulkApproveSubjectClassifications(
          ids.map((id: string) => id.trim()),
          actorFrom(req),
          ipFrom(req),
        );
        res.json(result);
      } catch (error) {
        sendError(res, error, "bulk approve subject classifications");
      }
    },
  );

  router.get(
    "/subject-classification/:id",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const subject = await getSubjectClassification(String(req.params.id));
        if (!subject) {
          res.status(404).json({ code: "NOT_FOUND", message: "Subject not found." });
          return;
        }
        res.json({ subject });
      } catch (error) {
        sendError(res, error, "fetch subject classification");
      }
    },
  );

  router.post(
    "/subject-classification/:id/approve",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const result = await approveSubjectClassification(
          String(req.params.id),
          actorFrom(req),
          ipFrom(req),
        );
        res.json({ message: "Classification approved", ...result });
      } catch (error) {
        sendError(res, error, "approve subject classification");
      }
    },
  );

  router.post(
    "/subject-classification/:id/reject",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const result = await rejectSubjectClassification(
          String(req.params.id),
          actorFrom(req),
          ipFrom(req),
        );
        res.json({ message: "Classification rejected", ...result });
      } catch (error) {
        sendError(res, error, "reject subject classification");
      }
    },
  );

  router.post(
    "/subject-classification/:id/clear-override",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const result = await clearSubjectClassificationOverride(
          String(req.params.id),
          actorFrom(req),
          ipFrom(req),
        );
        res.json({ message: "Admin override released", ...result });
      } catch (error) {
        sendError(res, error, "release subject classification override");
      }
    },
  );

  router.put(
    "/subject-classification/:id/override",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const gradingProfileKey = req.body?.gradingProfileKey;
        if (typeof gradingProfileKey !== "string" || gradingProfileKey.trim().length === 0) {
          throw new SubjectClassificationReviewError(
            400,
            "PROFILE_REQUIRED",
            "gradingProfileKey is required.",
          );
        }
        const result = await overrideSubjectClassification(
          String(req.params.id),
          gradingProfileKey.trim(),
          actorFrom(req),
          ipFrom(req),
        );
        res.json({ message: "Classification overridden", ...result });
      } catch (error) {
        sendError(res, error, "override subject classification");
      }
    },
  );
}
