/**
 * atlasScheduleFeedEvents.ts — pure parsing/normalization for the ATLAS
 * signed schedule-event feed. No Prisma or network imports, so the contract
 * shape and the at-least-once dedupe window are unit-testable.
 *
 * Events carry ids and markers only; they are a hint to refetch, never a
 * timetable payload and never a reason to write saved-schedule rows.
 */

export const SCHEDULE_PUBLISHED = "SCHEDULE_PUBLISHED";
export const SCHEDULE_REVISED = "SCHEDULE_REVISED";
export const SCHEDULE_REVERTED = "SCHEDULE_REVERTED";
export const SCHEDULE_DRAFT_CHANGED = "SCHEDULE_DRAFT_CHANGED";

/** Event types that describe the SAVED (published) schedule. */
const PUBLISHED_EVENT_TYPES = new Set<string>([
  SCHEDULE_PUBLISHED,
  SCHEDULE_REVISED,
  SCHEDULE_REVERTED,
]);

export interface AtlasScheduleFeedEvent {
  eventId: string;
  eventType: string;
  occurredAt: string | null;
  schoolId: number | null;
  schoolYearId: number | null;
  termIndex: number | null;
  runId: number | null;
  publishedRevisionId: number | null;
  draftVersion: number | null;
  draftMarker: string | null;
  revisionMarker: string | null;
  affectedFacultyExternalIds: string[];
  schemaVersion: number | null;
}

export interface AtlasScheduleFeedPage {
  events: AtlasScheduleFeedEvent[];
  /** Events missing an eventId/eventType — skipped, counted for diagnostics. */
  invalidEvents: number;
  nextCursor: string | null;
  resyncRequired: boolean;
  retentionFloorCursor: string | null;
  code: string | null;
  schemaVersion: number | null;
  responseAt: string | null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function idText(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return str(value);
}

export function toCursorString(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return null;
}

function normalizeEvent(raw: unknown): AtlasScheduleFeedEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const eventId = str(row.eventId);
  const eventType = str(row.eventType);
  if (!eventId || !eventType) return null;

  const affected = Array.isArray(row.affectedFacultyExternalIds)
    ? row.affectedFacultyExternalIds
        .map((value) => idText(value))
        .filter((value): value is string => value !== null)
    : [];

  return {
    eventId,
    eventType,
    occurredAt: str(row.occurredAt),
    schoolId: num(row.schoolId),
    schoolYearId: num(row.schoolYearId),
    termIndex: num(row.termIndex),
    runId: num(row.runId),
    publishedRevisionId: num(row.publishedRevisionId),
    draftVersion: num(row.draftVersion),
    draftMarker: str(row.draftMarker),
    revisionMarker: str(row.revisionMarker),
    affectedFacultyExternalIds: [...new Set(affected)],
    schemaVersion: num(row.schemaVersion),
  };
}

/**
 * Normalize one feed/resync response. Throws only when the body is not a JSON
 * object at all; malformed individual events are counted and skipped.
 */
export function normalizeScheduleFeedPage(raw: unknown): AtlasScheduleFeedPage {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Schedule feed response is not an object");
  }
  const data = raw as Record<string, unknown>;
  const events: AtlasScheduleFeedEvent[] = [];
  let invalidEvents = 0;
  for (const row of Array.isArray(data.events) ? data.events : []) {
    const event = normalizeEvent(row);
    if (event) events.push(event);
    else invalidEvents += 1;
  }

  const code = str(data.code);
  return {
    events,
    invalidEvents,
    nextCursor: toCursorString(data.nextCursor),
    // Either marker means the cursor is too old; both lead to /resync.
    resyncRequired: data.resyncRequired === true || code === "CURSOR_BEFORE_RETENTION",
    retentionFloorCursor: toCursorString(data.retentionFloorCursor),
    code,
    schemaVersion: num(data.schemaVersion),
    responseAt: str(data.responseAt),
  };
}

export function isPublishedScheduleEvent(event: AtlasScheduleFeedEvent): boolean {
  return PUBLISHED_EVENT_TYPES.has(event.eventType);
}

export function isDraftScheduleEvent(event: AtlasScheduleFeedEvent): boolean {
  return event.eventType === SCHEDULE_DRAFT_CHANGED;
}

/**
 * Monotonic cursor guard: only move forward. Numeric cursors are compared
 * numerically; opaque cursors are accepted when they differ. A missing or
 * backwards cursor leaves the stored cursor unchanged (events are refetched
 * and deduped on the next poll).
 */
export function nextCursorIfForward(
  current: string,
  candidate: string | null | undefined,
): string | null {
  if (!candidate || candidate === current) return null;
  const currentNumber = Number(current);
  const candidateNumber = Number(candidate);
  if (Number.isFinite(currentNumber) && Number.isFinite(candidateNumber)) {
    return candidateNumber > currentNumber ? candidate : null;
  }
  return candidate;
}

/** Parse the persisted dedupe window (Prisma JSON) into a clean string array. */
export function parseSeenEventIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => str(item)).filter((item): item is string => item !== null))];
}

/**
 * Merge new event ids into the bounded dedupe window, keeping the newest ids.
 * The window is an optimization only: handling is idempotent, so losing it on
 * restart cannot corrupt the saved schedule.
 */
export function mergeSeenEventIds(
  existing: string[],
  incoming: string[],
  max = 200,
): string[] {
  const merged = [...new Set([...existing, ...incoming])];
  return merged.slice(Math.max(0, merged.length - max));
}
