/**
 * admin-sub/gradingProfiles.ts — D3 grading-profile configuration API.
 * Thin routes over lib/gradingProfilesAdmin.ts. Admin only.
 */

import { Router, Response } from "express";
import { authenticateToken, AuthRequest } from "../../middleware/auth";
import { logger } from "../../lib/logger";
import { validate } from "../../middleware/validate";
import {
  gradingProfileCreateSchema,
  gradingProfileUpdateSchema,
} from "../../schemas/gradingProfiles";
import {
  GradingProfileAdminError,
  createGradingProfile,
  listGradingProfiles,
  resetGradingProfiles,
  updateGradingProfile,
  type GradingProfileActor,
} from "../../lib/gradingProfilesAdmin";
import { requireAdmin } from "./helpers";

function actorFrom(req: AuthRequest): GradingProfileActor {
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
  if (error instanceof GradingProfileAdminError) {
    res.status(error.status).json({ code: error.code, message: error.message });
    return;
  }
  logger.error(`Error ${context}:`, error);
  res.status(500).json({ message: `Failed to ${context}` });
}

export default function (router: Router) {
  router.get(
    "/grading-profiles",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const schoolYear =
          typeof req.query.schoolYear === "string" ? req.query.schoolYear : undefined;
        res.json(await listGradingProfiles(schoolYear));
      } catch (error) {
        sendError(res, error, "fetch grading profiles");
      }
    },
  );

  router.post(
    "/grading-profiles",
    authenticateToken,
    requireAdmin,
    validate(gradingProfileCreateSchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const profile = await createGradingProfile(req.body, actorFrom(req), ipFrom(req));
        res.status(201).json({ profile });
      } catch (error) {
        sendError(res, error, "create grading profile");
      }
    },
  );

  router.post(
    "/grading-profiles/reset",
    authenticateToken,
    requireAdmin,
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const result = await resetGradingProfiles(actorFrom(req), ipFrom(req));
        res.json({ message: "Grading profiles reset to DepEd defaults", ...result });
      } catch (error) {
        sendError(res, error, "reset grading profiles");
      }
    },
  );

  router.put(
    "/grading-profiles/:id",
    authenticateToken,
    requireAdmin,
    validate(gradingProfileUpdateSchema),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const result = await updateGradingProfile(
          String(req.params.id),
          req.body,
          actorFrom(req),
          ipFrom(req),
        );
        res.json({ message: "Grading profile updated", ...result });
      } catch (error) {
        sendError(res, error, "update grading profile");
      }
    },
  );
}
