/**
 * auditThrottle.ts — In-memory, per-condition audit de-duplication.
 *
 * Sync warnings such as "stale-enrollment drop skipped" fire every cycle and
 * used to write an identical AuditLog row every 5 minutes (428 rows in a few
 * days). Log the first occurrence, then at most once per TTL. A restart resets
 * the map, which is acceptable (one row per restart). The per-cycle
 * `logger.warn` is intentionally NOT throttled, so pm2 still shows every
 * occurrence.
 */
const seen = new Map<string, number>();

export function shouldLogCondition(key: string, ttlMs: number, now = Date.now()): boolean {
  const last = seen.get(key);
  if (last !== undefined && now - last < ttlMs) return false;
  seen.set(key, now);
  return true;
}

export function resetAuditThrottle(key?: string): void {
  if (key) seen.delete(key);
  else seen.clear();
}

/** Visible for tests. */
export function getAuditThrottleKeys(): string[] {
  return [...seen.keys()];
}
