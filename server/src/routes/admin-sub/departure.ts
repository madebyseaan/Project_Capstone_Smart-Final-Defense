import { Router, Response } from "express";
import { authenticateToken, authorizeRoles, AuthRequest } from "../../middleware/auth";
import {
  previewDeparture,
  recordDeparture,
  cancelDeparture,
} from "../../lib/departure";

// ATLAS domain: RESIGNED or LEFT. OTHER is the honest fallback for an admin note.
// FIX-07a: RETIRED / RETIRED_OR_RESIGNED carry the ATLAS retirement distinction.
const REASONS = new Set([
  "RESIGNED",
  "RETIRED",
  "RETIRED_OR_RESIGNED",
  "LEFT",
  "DECEASED",
  "TRANSFERRED",
  "OTHER",
]);

function parseDate(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export default function registerDeparture(router: Router): void {
  router.get(
    "/teachers/:id/departure/preview",
    authenticateToken,
    authorizeRoles("ADMIN"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      const effectiveDate = parseDate(req.query.effectiveDate);
      if (!effectiveDate) {
        res.status(400).json({ message: "effectiveDate must be YYYY-MM-DD" });
        return;
      }
      try {
        const preview = await previewDeparture(req.params.id as string, effectiveDate);
        res.json(preview);
      } catch (error: any) {
        if (error?.message === "TEACHER_NOT_FOUND") {
          res.status(404).json({ message: "Teacher not found" });
          return;
        }
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );

  router.post(
    "/teachers/:id/departure",
    authenticateToken,
    authorizeRoles("ADMIN"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      const effectiveDate = parseDate(req.body?.effectiveDate);
      const reason = String(req.body?.reason ?? "");
      if (!effectiveDate || !REASONS.has(reason)) {
        res.status(400).json({ message: "effectiveDate (YYYY-MM-DD) and reason are required" });
        return;
      }

      const successors = Array.isArray(req.body?.successors)
        ? req.body.successors
            .filter((row: any) => typeof row?.classAssignmentId === "string")
            .map((row: any) => ({
              classAssignmentId: row.classAssignmentId as string,
              successorTeacherId: typeof row.successorTeacherId === "string" ? row.successorTeacherId : null,
            }))
        : [];

      try {
        const actorName =
          [req.user?.firstName, req.user?.lastName].filter(Boolean).join(" ") ||
          req.user?.username ||
          "Admin";
        const result = await recordDeparture({
          teacherId: req.params.id as string,
          effectiveDate,
          reason: reason as
            | "RESIGNED"
            | "RETIRED"
            | "RETIRED_OR_RESIGNED"
            | "LEFT"
            | "DECEASED"
            | "TRANSFERRED"
            | "OTHER",
          successors,
          actor: { id: req.user?.id as string, name: actorName },
        });
        res.json(result);
      } catch (error: any) {
        const known = ["TEACHER_NOT_FOUND", "DEPARTURE_ALREADY_RECORDED"];
        if (known.includes(error?.message)) {
          res.status(error.message === "TEACHER_NOT_FOUND" ? 404 : 409).json({ message: error.message });
          return;
        }
        res.status(500).json({ message: "Internal server error" });
      }
    },
  );

  router.delete(
    "/teachers/:id/departure",
    authenticateToken,
    authorizeRoles("ADMIN"),
    async (req: AuthRequest, res: Response): Promise<void> => {
      try {
        const actorName =
          [req.user?.firstName, req.user?.lastName].filter(Boolean).join(" ") ||
          req.user?.username ||
          "Admin";
        await cancelDeparture(req.params.id as string, { id: req.user?.id as string, name: actorName });
        res.json({ ok: true });
      } catch (error: any) {
        const status = error?.message === "TEACHER_NOT_FOUND" ? 404 : 409;
        res.status(status).json({ message: error?.message ?? "Cannot cancel" });
      }
    },
  );
}
