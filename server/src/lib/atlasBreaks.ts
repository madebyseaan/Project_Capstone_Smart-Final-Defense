/**
 * atlasBreaks.ts — school-year special-event (break) identity and de-duplication.
 *
 * BREAKS-2 contract (2026-11-16): every `specialEvents[]` row carries
 * `eventType`, `eventId` (`se_` + 16 hex, derived from school + type + scope +
 * start time + weekday) and `scope`. Breaks are scoped to the school year, so
 * every per-term read repeats the same ids. SMART stores and serves one row
 * per id:
 *  - scoped rows of the *same* type on one window (e.g. SPA/SPS/STE lunches)
 *    are one break for the viewer;
 *  - a window whose rows disagree on `eventType` stays split (Flag + Lunch).
 *
 * `termIndex` is deliberately cleared on the persisted school-year set. The
 * schedule route filters rows by `termIndex`, and keeping the term that
 * happened to be fetched first would hide the break from every other term.
 * ATLAS-facing per-term reads are unchanged — only the stored union collapses.
 */

export interface SpecialEventLike {
  eventName: string;
  startTime: string;
  endTime: string;
  dayOfWeek?: string | null;
  eventType?: string | null;
  eventId?: string | null;
}

/**
 * Identity is `eventId` when present; otherwise the pre-BREAKS-2 composite
 * key. `eventName` is included in the fallback because legacy rows carry no
 * `eventType` and two different names on one window are different facts.
 */
export function specialEventIdentity(event: SpecialEventLike): string {
  if (event.eventId) return event.eventId;
  return [
    event.eventType ?? 'OTHER',
    event.startTime,
    event.endTime,
    event.dayOfWeek ?? 'ALL',
    event.eventName,
  ].join('|');
}

/** Keep the first row per identity (same window/type/scope on every term). */
export function dedupeSpecialEvents<T extends SpecialEventLike>(events: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const event of events) {
    const key = specialEventIdentity(event);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(event);
  }
  return out;
}

/**
 * Collapse the per-term union into the school-year set and clear the term
 * stamp so the route's term filter serves the same breaks for every term.
 * Used by the sync persistence step only.
 */
export function collapseSchoolYearSpecialEvents<T extends SpecialEventLike & { termIndex: number | null }>(
  events: T[],
): T[] {
  return dedupeSpecialEvents(events).map((event) => ({ ...event, termIndex: null }));
}
