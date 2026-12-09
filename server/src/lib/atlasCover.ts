/**
 * atlasCover.ts — tolerant adapter for the ATLAS `coveredBy` field.
 *
 * ATLAS sends `coveredBy` on every effective teaching-load assignment (currently
 * `null` on all of them). SMART's Zod schema used to strip the field, so a
 * temporary cover was indistinguishable from a permanent reassignment.
 *
 * Contract (§3.2 of docs/PLAN_TEACHER_COVER_AND_SUBSTITUTE_2026-11-30.md):
 *  - `null` / `undefined` → no cover.
 *  - Aliases: facultyId|teacherId|id, facultyName|teacherName|name,
 *    from|startDate|start, until|endDate|end.
 *  - A teacher is NEVER resolved by name alone; a resolvable id is required.
 *  - A non-null object without a resolvable id stores nothing and logs its raw
 *    keys exactly once per process ("[AtlasCover] unrecognised coveredBy keys: …").
 *  - Dates are parsed as ISO; anything unparseable becomes null (the UI then
 *    renders "until further notice").
 *  - `state: "ENDED"` → no cover. ATLAS keeps the historical cover object on the
 *    load row after an early reclaim and flips its state (AT-Q11 in
 *    docs/handoffs/ATLAS_CONFIRMATION.md). Storing it would leave the owner
 *    marked ON LEAVE forever.
 *  - Never throws. Extra keys are ignored, not rejected.
 */

import type { PrismaClient } from "@prisma/client";
import { logger } from "./logger";

export interface CoverInput {
  /** ATLAS faculty id. SMART maps this through the faculty index. */
  teacherAtlasId: number;
  /** Display name from the feed, if any (never used for resolution). */
  teacherName: string | null;
  from: Date | null;
  until: Date | null;
}

export interface CoverReadResult {
  input: CoverInput | null;
  /**
   * True when `coveredBy` was a non-null object we could not resolve to a
   * teacher id. The sync must keep any previous cover in that case.
   */
  unrecognised: boolean;
}

export interface CoverAssignmentTarget {
  id: string;
  teacherId: string;
  subjectId: string;
  sectionId: string;
}

export interface CoverApplyEntry {
  teacherId: string;
  subjectId: string;
  sectionId: string;
  coveredBy: unknown;
}

export interface CoverApplyResult {
  covers: number;
  cleared: number;
}

const loggedCoverKeySets = new Set<string>();
const loggedUnknownFacultyIds = new Set<string>();

/** Test hook — the "log once" contract is per process, tests need isolation. */
export function resetAtlasCoverLogState(): void {
  loggedCoverKeySets.clear();
  loggedUnknownFacultyIds.clear();
}

function logUnrecognisedCover(raw: unknown): void {
  let signature: string;
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const keys = Object.keys(raw as Record<string, unknown>).sort();
    signature = keys.length > 0 ? keys.join(",") : "(empty object)";
  } else {
    signature = `(non-object: ${Array.isArray(raw) ? "array" : typeof raw})`;
  }
  if (loggedCoverKeySets.has(signature)) return;
  loggedCoverKeySets.add(signature);
  logger.warn(`[AtlasCover] unrecognised coveredBy keys: ${signature}`);
}

function logUnknownFacultyId(atlasId: number | string): void {
  const key = String(atlasId);
  if (loggedUnknownFacultyIds.has(key)) return;
  loggedUnknownFacultyIds.add(key);
  logger.warn(`[AtlasCover] coveredBy facultyId=${key} has no SMART teacher — cover not stored`);
}

function pick(source: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function parseTeacherId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function parseDate(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = new Date(value.trim());
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

/**
 * Full read: tells the sync whether "null" means *no cover* (clear) or
 * *unrecognised* (keep the previous cover). Never throws.
 */
export function readCoveredBy(raw: unknown): CoverReadResult {
  try {
    if (raw === null || raw === undefined) {
      return { input: null, unrecognised: false };
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
      logUnrecognisedCover(raw);
      return { input: null, unrecognised: true };
    }

    const record = raw as Record<string, unknown>;
    const teacherIdRaw = pick(record, ["facultyId", "teacherId", "id"]);
    const teacherAtlasId = parseTeacherId(teacherIdRaw);
    const teacherNameRaw = pick(record, ["facultyName", "teacherName", "name"]);

    // ATLAS marks a reclaimed cover `ENDED` but keeps the object on the load row.
    // That is history, not an active cover (AT-Q11). Unknown/missing state keeps
    // the cover so an older payload shape cannot silently hide a live substitute.
    const stateRaw = record.state;
    const state = typeof stateRaw === "string" ? stateRaw.trim().toUpperCase() : null;
    if (state === "ENDED") {
      return { input: null, unrecognised: false };
    }

    if (teacherAtlasId === null) {
      logUnrecognisedCover(record);
      return { input: null, unrecognised: true };
    }

    return {
      input: {
        teacherAtlasId,
        teacherName: typeof teacherNameRaw === "string" && teacherNameRaw.trim() !== ""
          ? teacherNameRaw.trim()
          : null,
        from: parseDate(pick(record, ["from", "startDate", "start"])),
        until: parseDate(pick(record, ["until", "endDate", "end"])),
      },
      unrecognised: false,
    };
  } catch (err) {
    // Belt and braces: the adapter must be total.
    logger.warn(`[AtlasCover] coveredBy parse failed (${(err as Error)?.message ?? "unknown"}); treated as unrecognised`);
    return { input: null, unrecognised: true };
  }
}

/**
 * Public adapter per §3.2. Returns the cover or null. Never throws.
 * Use `readCoveredBy` in the sync so an unresolvable object does not clear a
 * previously stored cover.
 */
export function parseCoveredBy(raw: unknown): CoverInput | null {
  return readCoveredBy(raw).input;
}

function sameInstant(a: Date | null, b: Date | null): boolean {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.getTime() === b.getTime();
}

interface ExistingCoverRow {
  id: string;
  teacherId: string;
  subjectId: string;
  sectionId: string;
  coverTeacherId: string | null;
  coverFrom: Date | null;
  coverUntil: Date | null;
  coverSource: string | null;
}

type CoverPrismaLike = Pick<PrismaClient, "classAssignment">;

/**
 * Apply `coveredBy` to ClassAssignment rows, compare-before-write.
 *
 * - Identical payload → no write, so `updatedAt` never churns.
 * - `null` → clear all five cover columns.
 * - Unresolvable object → keep the previous cover, store nothing.
 * - Never archives, never touches Grade, never touches locks.
 */
export async function applyAtlasCovers(
  db: CoverPrismaLike,
  options: {
    schoolYear: string;
    entries: CoverApplyEntry[];
    atlasIdToTeacherId: Map<number, string>;
  },
): Promise<CoverApplyResult> {
  const { entries, atlasIdToTeacherId, schoolYear } = options;
  if (entries.length === 0) return { covers: 0, cleared: 0 };

  const teacherIds = [...new Set(entries.map((entry) => entry.teacherId))];
  const rows = await db.classAssignment.findMany({
    where: { schoolYear, teacherId: { in: teacherIds } },
    select: {
      id: true,
      teacherId: true,
      subjectId: true,
      sectionId: true,
      coverTeacherId: true,
      coverFrom: true,
      coverUntil: true,
      coverSource: true,
    },
  });

  const rowByKey = new Map<string, ExistingCoverRow>();
  for (const row of rows) {
    rowByKey.set(`${row.teacherId}:${row.subjectId}:${row.sectionId}`, row);
  }

  let covers = 0;
  let cleared = 0;

  for (const entry of entries) {
    const row = rowByKey.get(`${entry.teacherId}:${entry.subjectId}:${entry.sectionId}`);
    if (!row) continue;

    const read = readCoveredBy(entry.coveredBy);

    if (read.unrecognised) {
      // Keep whatever was stored; count an existing cover so the log is honest.
      if (row.coverTeacherId) covers++;
      continue;
    }

    if (read.input === null) {
      if (row.coverTeacherId || row.coverFrom || row.coverUntil || row.coverSource) {
        await db.classAssignment.update({
          where: { id: row.id },
          data: {
            coverTeacherId: null,
            coverFrom: null,
            coverUntil: null,
            coverSource: null,
            coverSyncedAt: new Date(),
          },
        });
        cleared++;
      }
      continue;
    }

    const smartTeacherId = atlasIdToTeacherId.get(read.input.teacherAtlasId) ?? null;
    if (!smartTeacherId) {
      logUnknownFacultyId(read.input.teacherAtlasId);
      if (row.coverTeacherId) covers++;
      continue;
    }

    const unchanged =
      row.coverTeacherId === smartTeacherId &&
      sameInstant(row.coverFrom, read.input.from) &&
      sameInstant(row.coverUntil, read.input.until) &&
      (row.coverSource ?? "ATLAS") === "ATLAS";

    if (!unchanged) {
      await db.classAssignment.update({
        where: { id: row.id },
        data: {
          coverTeacherId: smartTeacherId,
          coverFrom: read.input.from,
          coverUntil: read.input.until,
          coverSource: "ATLAS",
          coverSyncedAt: new Date(),
        },
      });
    }
    covers++;
  }

  logger.info(`[AtlasCover] covers=${covers} cleared=${cleared}`);
  return { covers, cleared };
}

/**
 * Record cover history. Runs after `applyAtlasCovers` with the same entries:
 * opens a period when a cover starts, closes it when the cover clears or changes.
 * Kept separate from the pure apply path so the adapter tests stay database-free.
 */
export async function syncCoverPeriods(
  db: PrismaClient,
  options: {
    schoolYear: string;
    entries: CoverApplyEntry[];
    atlasIdToTeacherId: Map<number, string>;
  },
): Promise<{ opened: number; closed: number }> {
  const { schoolYear, entries, atlasIdToTeacherId } = options;
  if (entries.length === 0) return { opened: 0, closed: 0 };

  const assignments = await db.classAssignment.findMany({
    where: { schoolYear, isActive: true },
    select: { id: true, teacherId: true, subjectId: true, sectionId: true },
  });
  const byKey = new Map(
    assignments.map((row) => [`${row.teacherId}:${row.subjectId}:${row.sectionId}`, row]),
  );

  let opened = 0;
  let closed = 0;

  for (const entry of entries) {
    const row = byKey.get(`${entry.teacherId}:${entry.subjectId}:${entry.sectionId}`);
    if (!row) continue;

    const read = readCoveredBy(entry.coveredBy);
    if (read.unrecognised) continue;

    if (!read.input) {
      const result = await db.classCoverPeriod.updateMany({
        where: { classAssignmentId: row.id, closedAt: null },
        data: { closedAt: new Date() },
      });
      closed += result.count;
      continue;
    }

    const smartTeacherId = atlasIdToTeacherId.get(read.input.teacherAtlasId) ?? null;
    if (!smartTeacherId) continue;

    const open = await db.classCoverPeriod.findFirst({
      where: { classAssignmentId: row.id, closedAt: null },
    });
    if (
      open &&
      open.teacherId === smartTeacherId &&
      sameInstant(open.from, read.input.from) &&
      sameInstant(open.until, read.input.until)
    ) {
      continue;
    }
    if (open) {
      await db.classCoverPeriod.update({ where: { id: open.id }, data: { closedAt: new Date() } });
      closed++;
    }
    await db.classCoverPeriod.create({
      data: {
        classAssignmentId: row.id,
        teacherId: smartTeacherId,
        from: read.input.from,
        until: read.input.until,
        source: "ATLAS",
      },
    });
    opened++;
  }

  return { opened, closed };
}

/** UI/API helper: cover object shape shared by class list and class record. */
export interface CoverPayload {
  teacherName: string;
  from: string | null;
  until: string | null;
}

export function toCoverPayload(
  coverTeacherId: string | null,
  coverTeacherName: string | null,
  coverFrom: Date | null,
  coverUntil: Date | null,
): CoverPayload | null {
  if (!coverTeacherId) return null;
  return {
    teacherName: coverTeacherName ?? "Another teacher",
    from: coverFrom ? coverFrom.toISOString() : null,
    until: coverUntil ? coverUntil.toISOString() : null,
  };
}
