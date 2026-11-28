import { z } from "zod";

/**
 * EnrollPro → SMART school-year rollover webhook payload.
 * Contract: docs/ENROLLPRO_ROLLOVER_WEBHOOK_CONTRACT.md
 *
 * Year labels are compared after normalization (case, whitespace and a leading
 * "SY" are ignored), so "2027-2028", "SY 2027-2028" and "2027 - 2028" match.
 */
export const rolloverWebhookSchema = z.object({
  /** Event name. Defaults to "school-year.rollover" when omitted. */
  event: z.string().trim().min(1).max(64).optional(),
  /** Stable delivery ID used for idempotency. Recommended for retries. */
  eventId: z.string().trim().min(1).max(128).optional(),
  /** Outgoing school year label (e.g. "2026-2027"). */
  fromYear: z.string().trim().min(4).max(32).optional(),
  /** Incoming school year label — must match EnrollPro's live active year. */
  toYear: z.string().trim().min(4).max(32),
  /** When the rollover was committed in EnrollPro (ISO-8601). */
  occurredAt: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), "Expected an ISO-8601 timestamp")
    .optional(),
});

export type RolloverWebhookPayload = z.infer<typeof rolloverWebhookSchema>;
