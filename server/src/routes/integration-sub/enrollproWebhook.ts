/**
 * enrollproWebhook.ts
 *
 * Generic EnrollPro → SMART invalidation webhook (documented in
 * docs/SMART-API-ENDPOINTS-2026-08-07.md).
 *
 * The payload is a refresh hint, not a data channel: SMART drops its EnrollPro
 * cache and asks the unified sync coordinator to run sooner than the 5-minute
 * scheduler would. Actual data always comes from SMART's normal pull.
 *
 * Auth: ENROLLPRO_API_KEY. Accepts both the current `X-EnrollPro-API-Key`
 * header and the legacy `X-API-Key` header from the original API doc.
 * CSRF is exempt because the path contains "-webhook".
 *
 * Rollover uses the dedicated endpoint instead
 * (integration-sub/rolloverWebhook.ts); EnrollPro suppresses this generic
 * webhook during rollover to avoid a duplicate sync.
 */

import { Router, Request, Response } from "express";
import { serviceAuthWithHeaderAliases } from "../../middleware/serviceAuth";
import { enrollproWebhookSchema } from "../../schemas/enrollproWebhook";
import { invalidatePrefix } from "../../lib/syncCache";
import { triggerImmediateSync } from "../../lib/syncCoordinator";
import { logger } from "../../lib/logger";

export const ENROLLPRO_WEBHOOK_SOURCE = "enrollpro-webhook";

/** Accept `["enrollment","sectioning"]` or `"enrollment, sectioning"`. */
export function normalizeWebhookTopics(topics: string[] | string | undefined): string[] {
  if (!topics) return [];
  if (Array.isArray(topics)) {
    return topics.map((topic) => topic.trim()).filter(Boolean);
  }
  return topics
    .split(/[,\s]+/)
    .map((topic) => topic.trim())
    .filter(Boolean);
}

export function registerEnrollProWebhook(router: Router): void {
  router.post(
    "/enrollpro-webhook",
    serviceAuthWithHeaderAliases("x-enrollpro-api-key", "x-api-key"),
    (req: Request, res: Response): void => {
      const parsed = enrollproWebhookSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          code: "INVALID_PAYLOAD",
          message: "EnrollPro webhook payload is invalid",
          errors: parsed.error.issues.map((issue) => ({
            path: issue.path.join("."),
            message: issue.message,
          })),
        });
        return;
      }

      const topics = normalizeWebhookTopics(parsed.data.topics);

      // The hint says "EnrollPro data changed" — drop cached EnrollPro reads so
      // anything served between now and the sync does not use the old snapshot.
      // EOSY caches are read-only derivatives and are kept (same rule as the
      // unified sync's post-EnrollPro invalidation).
      invalidatePrefix("enrollpro:", ["enrollpro:eosy:"]);

      res.status(202).json({ status: "accepted", topics });

      logger.info(
        `[EnrollProWebhook] Sync requested` +
          (topics.length > 0 ? ` (topics: ${topics.join(", ")})` : " (no topics — full refresh hint)"),
      );
      triggerImmediateSync(ENROLLPRO_WEBHOOK_SOURCE);
    },
  );
}

export default registerEnrollProWebhook;
