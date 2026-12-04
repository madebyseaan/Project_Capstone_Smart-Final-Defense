/**
 * atlasScheduleFeedSignature.ts — HMAC primitives for the ATLAS signed
 * schedule-event feed (pull only, contract 2026-12-03).
 *
 * Request signature:
 *   hex(HMAC_SHA256(secret, timestamp + "." + METHOD + "." + PATH + "." + RAWQUERY))
 * where RAWQUERY is the query string exactly as sent, without the leading "?".
 *
 * Response signature:
 *   hex(HMAC_SHA256(secret, responseTimestamp + "." + exactResponseBody))
 *
 * These helpers are pure (no Prisma, no network) so they can be unit-tested
 * without a database. The feed client verifies the response signature BEFORE
 * parsing or acting on any event.
 */
import crypto from "crypto";

const DEFAULT_TIMESTAMP_WINDOW_SECONDS = 300;

/**
 * Build a query string in the exact order the caller lists the pairs.
 * The signature covers the raw bytes sent, so callers must not reorder the
 * pairs after signing (URLSearchParams is deliberately not used).
 */
export function buildFeedQuery(
  parts: Array<[string, string | number | null | undefined]>,
): string {
  const out: string[] = [];
  for (const [key, value] of parts) {
    if (value === null || value === undefined) continue;
    const text = String(value);
    if (text === "") continue;
    out.push(`${encodeURIComponent(key)}=${encodeURIComponent(text)}`);
  }
  return out.join("&");
}

function hmacHex(secret: string, canonical: string): string {
  return crypto.createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

/**
 * Canonical request signature. `path` is the FULL path as called, including the
 * API base (e.g. `/api/v1/integration/smart/schedule-events`).
 */
export function buildScheduleFeedRequestSignature(params: {
  secret: string;
  timestamp: string | number;
  method: string;
  path: string;
  rawQuery: string;
}): string {
  const canonical = `${params.timestamp}.${params.method.toUpperCase()}.${params.path}.${params.rawQuery}`;
  return hmacHex(params.secret, canonical);
}

/** Constant-time comparison for hex signatures (case-insensitive). */
export function scheduleFeedSignaturesMatch(expectedHex: string, providedHex: string): boolean {
  const expected = Buffer.from(expectedHex.trim().toLowerCase(), "utf8");
  const provided = Buffer.from(providedHex.trim().toLowerCase(), "utf8");
  if (expected.length === 0 || expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(expected, provided);
}

export function isScheduleFeedTimestampFresh(
  timestamp: string | number | null | undefined,
  nowMs: number = Date.now(),
  windowSeconds: number = DEFAULT_TIMESTAMP_WINDOW_SECONDS,
): boolean {
  if (timestamp === null || timestamp === undefined) return false;
  const text = String(timestamp).trim();
  if (!/^\d+$/.test(text)) return false;
  const seconds = Number(text);
  if (!Number.isFinite(seconds)) return false;
  return Math.abs(Math.floor(nowMs / 1000) - seconds) <= windowSeconds;
}

export type ScheduleFeedSignatureFailure = "MISSING" | "STALE" | "INVALID";

/**
 * Verify an ATLAS response signature. `body` MUST be the exact response text
 * (never a re-serialized object) and the timestamp must be inside the window.
 * A `sha256=` prefix is tolerated; bare hex is the documented form.
 */
export function verifyScheduleFeedResponse(params: {
  secret: string;
  timestamp: string | number | null | undefined;
  body: string;
  signature: string | null | undefined;
  nowMs?: number;
  windowSeconds?: number;
}):
  | { ok: true; timestamp: number }
  | { ok: false; reason: ScheduleFeedSignatureFailure } {
  const { secret, timestamp, body, signature } = params;
  if (!timestamp || !signature) return { ok: false, reason: "MISSING" };
  if (!isScheduleFeedTimestampFresh(timestamp, params.nowMs, params.windowSeconds)) {
    return { ok: false, reason: "STALE" };
  }

  const provided = signature.trim().replace(/^sha256=/i, "");
  const expected = hmacHex(secret, `${timestamp}.${body}`);
  if (!scheduleFeedSignaturesMatch(expected, provided)) {
    return { ok: false, reason: "INVALID" };
  }
  return { ok: true, timestamp: Number(timestamp) };
}
