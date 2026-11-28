import { z } from "zod";

/**
 * EnrollPro → SMART generic invalidation webhook payload.
 * Contract: docs/SMART-API-ENDPOINTS-2026-08-07.md
 *
 * The webhook is a refresh hint, not a data channel. `topics` is the only
 * meaningful field; unknown keys are ignored. A missing/empty topic list means
 * "something changed — sync everything".
 */
export const enrollproWebhookSchema = z.object({
  topics: z
    .union([
      z.array(z.string().trim().min(1).max(64)).max(50),
      z.string().trim().min(1).max(2000),
    ])
    .optional(),
  /** Optional event name (audit/logging only). */
  event: z.string().trim().min(1).max(64).optional(),
  /** Optional delivery ID, accepted for compatibility (not deduped here). */
  eventId: z.string().trim().min(1).max(128).optional(),
  /** Optional ISO-8601 timestamp (audit/logging only). */
  timestamp: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), "Expected an ISO-8601 timestamp")
    .optional(),
});

export type EnrollProWebhookPayload = z.infer<typeof enrollproWebhookSchema>;
