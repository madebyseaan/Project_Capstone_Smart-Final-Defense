/**
 * Teacher offline grace window.
 *
 * EnrollPro is the password SSOT. When EnrollPro is unreachable, a teacher may
 * use the locally cached hash only if that teacher successfully verified
 * through EnrollPro within this window. This keeps short outages usable without
 * allowing a stale password indefinitely.
 */
const DEFAULT_GRACE_HOURS = 24;
const MAX_GRACE_HOURS = 168; // 7 days

export function getTeacherOfflineGraceHours(): number {
  const raw = (process.env.TEACHER_OFFLINE_GRACE_HOURS ?? "").trim();
  if (!raw) return DEFAULT_GRACE_HOURS;

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_GRACE_HOURS) {
    console.warn(
      `[Auth] Invalid TEACHER_OFFLINE_GRACE_HOURS="${raw}" — using ${DEFAULT_GRACE_HOURS}. ` +
        `Set 0 to disable offline grace.`,
    );
    return DEFAULT_GRACE_HOURS;
  }
  return parsed;
}

export function isWithinTeacherOfflineGrace(
  lastEnrollProAuthAt?: Date | null,
  now: number = Date.now(),
): boolean {
  const hours = getTeacherOfflineGraceHours();
  if (hours <= 0 || !lastEnrollProAuthAt) return false;

  const ageMs = now - lastEnrollProAuthAt.getTime();
  return ageMs >= 0 && ageMs <= hours * 60 * 60 * 1000;
}
