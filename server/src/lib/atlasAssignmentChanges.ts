/**
 * atlasAssignmentChanges.ts — FIX-07b ATLAS teaching-load change history (read-only).
 *
 * Polls ATLAS `GET /faculty-assignments/assignment-changes` into the additive
 * AtlasAssignmentChange / AtlasAssignmentChangeCursor tables. This module is a
 * history + explanation + discrepancy detector: it NEVER creates, updates, or
 * deletes a ClassAssignment, Grade, Enrollment, ScheduleEntry, or Cover.
 *
 * Mapping traps (verified live 2026-12-12):
 *  - `sectionExternalId` is the EnrollPro section id (resolve via
 *    Section.enrollproSectionId + schoolYear label; never AtlasCrosswalk SECTION).
 *  - ATLAS sends BASE subject codes; SMART classes use grade-suffixed codes.
 *    Resolve `${subjectCode}${gradeDigit(section.gradeLevel)}` first, exact code
 *    second; never prefer the base subject when a suffixed one exists.
 *  - Faculty resolves via the `/faculty` directory `id` -> `employeeId` ->
 *    Teacher.employeeId (and externalId fallback), never by name.
 *  - `facultyId: null` is a removal, never a guess.
 */
import { AuditAction, AuditSeverity } from '@prisma/client';
import { prisma } from './prisma';
import { logger } from './logger';
import { createAuditLog } from './audit';
import { resolveEnrollProSchoolYear } from './enrollproClient';
import { getActiveSchoolYearLabel } from './schoolYearResolver';
import {
  atlasGet,
  ATLAS_SCHOOL_ID,
  resolveAtlasSchoolYear,
} from './sync/httpClient';

const PAGE_LIMIT = 200;
const MAX_PAGES = 20;

const LOAD_HISTORY_ACTOR = {
  id: null,
  name: 'Atlas Load History',
  role: 'SYSTEM',
} as const;

export interface SyncAtlasAssignmentChangesOptions {
  schoolId?: number;
  schoolYearId?: number;
  schoolYearLabel?: string;
}

export interface AtlasLoadHistorySummary {
  fetched: number;
  stored: number;
  duplicates: number;
  discrepancies: number;
  cursor: string;
  pages: number;
  gap: boolean;
  holdBackSeconds: number | null;
}

export interface MappingSection {
  id: string;
  gradeLevel: string;
}

export interface AssignmentChangeMappingContext {
  schoolId: number;
  schoolYearId: number;
  schoolYearLabel: string;
  /** EnrollPro section id -> SMART Section. */
  sectionsByEnrollproId: Map<number, MappingSection>;
  /** SMART Subject.code (upper-cased key) -> Subject.id. */
  subjectsByCode: Map<string, string>;
  /** ATLAS faculty surrogate id -> SMART Teacher.id. */
  teacherByAtlasId: Map<number, string>;
  /** ATLAS faculty external id -> SMART Teacher.id. */
  teacherByExternalId: Map<number, string>;
  /** `${sectionId}:${subjectId}` -> active ClassAssignment.teacherId. */
  activeAssignments: Map<string, string>;
}

export interface MappedAssignmentChange {
  schoolId: number;
  schoolYearId: number;
  atlasChangeId: number;
  schoolYearLabel: string;
  subjectCode: string;
  subjectId: string | null;
  sectionExternalId: number | null;
  sectionId: string | null;
  previousFacultyId: string | null;
  facultyId: string | null;
  previousAtlasId: number | null;
  facultyAtlasId: number | null;
  reason: string;
  category: string;
  changedAt: Date;
  changedBy: string | null;
  changedByName: string | null;
  batchKey: string | null;
  resolved: boolean;
  discrepancy: string | null;
}

function toNullableInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) return null;
  return num;
}

function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && value !== '';
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value);
  return text.length > 0 ? text : null;
}

export function gradeDigitFromLevel(gradeLevel: unknown): string | null {
  const raw = String(gradeLevel ?? '').trim().toUpperCase();
  const match = raw.match(/^GRADE[_\s-]?(\d{1,2})$/);
  if (match) return match[1];
  const trailing = raw.match(/(\d{1,2})$/);
  return trailing ? trailing[1] : null;
}

/**
 * Build the ATLAS faculty id / external id -> SMART Teacher.id maps from the
 * `/faculty` directory and SMART teachers. Matches by employeeId only — never
 * by name.
 */
export function buildTeacherLookupMaps(
  atlasFaculty: Array<Record<string, unknown>>,
  smartTeachers: Array<{ id: string; employeeId: string }>,
): { byAtlasId: Map<number, string>; byExternalId: Map<number, string> } {
  const byEmployeeId = new Map<string, string>();
  for (const teacher of smartTeachers) {
    const employeeId = String(teacher.employeeId ?? '').trim();
    if (employeeId) byEmployeeId.set(employeeId, teacher.id);
  }

  const byAtlasId = new Map<number, string>();
  const byExternalId = new Map<number, string>();
  for (const faculty of atlasFaculty) {
    const atlasId = toNullableInt(faculty.id ?? faculty.atlasId);
    const employeeId = faculty.employeeId != null ? String(faculty.employeeId).trim() : '';
    const smartTeacherId = employeeId ? byEmployeeId.get(employeeId) : undefined;
    if (!smartTeacherId) continue;
    if (atlasId != null) byAtlasId.set(atlasId, smartTeacherId);
    const externalId = toNullableInt(faculty.externalId);
    if (externalId != null) byExternalId.set(externalId, smartTeacherId);
  }
  return { byAtlasId, byExternalId };
}

export function classifyAssignmentChangeDiscrepancy(params: {
  facultyRemoved: boolean;
  facultyId: string | null;
  activeTeacherId: string | null;
}): string | null {
  if (params.facultyRemoved) {
    return params.activeTeacherId ? 'ACTIVE_AFTER_REMOVAL' : null;
  }
  if (!params.activeTeacherId) return 'NO_ACTIVE_CLASS';
  return params.facultyId === params.activeTeacherId ? null : 'TEACHER_MISMATCH';
}

/**
 * Pure mapping of one ATLAS change row. Unresolved mappings are stored with
 * `resolved=false` and an `UNRESOLVED_*` discrepancy, never dropped or guessed.
 */
export function mapAtlasAssignmentChange(
  raw: Record<string, unknown>,
  ctx: AssignmentChangeMappingContext,
): MappedAssignmentChange {
  const atlasChangeId = Number(raw.id ?? raw.atlasChangeId);
  const sectionExternalId = toNullableInt(raw.sectionExternalId);
  const rowSectionId = toNullableInt(raw.sectionId);

  let section: MappingSection | undefined;
  if (sectionExternalId != null) {
    section = ctx.sectionsByEnrollproId.get(sectionExternalId);
  }
  if (!section && rowSectionId != null) {
    section = ctx.sectionsByEnrollproId.get(rowSectionId);
  }
  const sectionId = section?.id ?? null;

  const rawSubjectCode = raw.subjectCode === null || raw.subjectCode === undefined
    ? ''
    : String(raw.subjectCode);
  const trimmedSubjectCode = rawSubjectCode.trim().toUpperCase();
  let subjectId: string | null = null;
  if (section) {
    const gradeDigit = gradeDigitFromLevel(section.gradeLevel);
    if (gradeDigit && trimmedSubjectCode) {
      subjectId = ctx.subjectsByCode.get(`${trimmedSubjectCode}${gradeDigit}`.toUpperCase()) ?? null;
    }
    // Exact fallback is only used when the grade-suffixed subject is missing.
    if (!subjectId && trimmedSubjectCode) {
      subjectId = ctx.subjectsByCode.get(trimmedSubjectCode) ?? null;
    }
  }

  const facultyRemoved = !hasValue(raw.facultyId);
  const facultyAtlasId = facultyRemoved ? null : toNullableInt(raw.facultyId);
  const facultyExternalId = toNullableInt(raw.facultyExternalId);
  let facultyId: string | null = null;
  let teacherResolved = facultyRemoved;
  if (!facultyRemoved) {
    facultyId =
      (facultyAtlasId != null ? ctx.teacherByAtlasId.get(facultyAtlasId) : undefined) ??
      (facultyExternalId != null ? ctx.teacherByExternalId.get(facultyExternalId) : undefined) ??
      null;
    teacherResolved = facultyId !== null;
  }

  const previousAtlasId = toNullableInt(raw.previousFacultyId);
  const previousFacultyExternalId = toNullableInt(raw.previousFacultyExternalId);
  let previousFacultyId: string | null = null;
  if (previousAtlasId != null) {
    previousFacultyId =
      ctx.teacherByAtlasId.get(previousAtlasId) ??
      (previousFacultyExternalId != null
        ? ctx.teacherByExternalId.get(previousFacultyExternalId)
        : undefined) ??
      null;
  } else if (previousFacultyExternalId != null) {
    previousFacultyId = ctx.teacherByExternalId.get(previousFacultyExternalId) ?? null;
  }

  let resolved = false;
  let discrepancy: string | null = null;
  if (sectionId === null) {
    discrepancy = 'UNRESOLVED_SECTION';
  } else if (subjectId === null) {
    discrepancy = 'UNRESOLVED_SUBJECT';
  } else if (!teacherResolved) {
    discrepancy = 'UNRESOLVED_TEACHER';
  } else {
    resolved = true;
    const activeTeacherId = ctx.activeAssignments.get(`${sectionId}:${subjectId}`) ?? null;
    discrepancy = classifyAssignmentChangeDiscrepancy({
      facultyRemoved,
      facultyId,
      activeTeacherId,
    });
  }

  const parsedChangedAt = new Date(String(raw.changedAt ?? ''));
  const changedAt = Number.isNaN(parsedChangedAt.getTime())
    ? new Date(0)
    : parsedChangedAt;

  return {
    schoolId: ctx.schoolId,
    schoolYearId: ctx.schoolYearId,
    atlasChangeId,
    schoolYearLabel: ctx.schoolYearLabel,
    subjectCode: rawSubjectCode,
    subjectId,
    sectionExternalId,
    sectionId,
    previousFacultyId,
    facultyId,
    previousAtlasId,
    facultyAtlasId,
    reason: raw.reason === null || raw.reason === undefined ? '' : String(raw.reason),
    category: raw.category === null || raw.category === undefined ? '' : String(raw.category),
    changedAt,
    changedBy: toNullableString(raw.changedBy),
    changedByName: toNullableString(raw.changedByName),
    batchKey: toNullableString(raw.batchKey),
    resolved,
    discrepancy,
  };
}

/**
 * Current active ClassAssignment teacher map for `(sectionId, subjectId)` in a
 * school year. If several active rows exist for the pair, the first wins (the
 * existing query rule used by the poller).
 */
async function loadActiveAssignmentMap(schoolYearLabel: string): Promise<Map<string, string>> {
  const activeAssignments = await prisma.classAssignment.findMany({
    where: { schoolYear: schoolYearLabel, isActive: true },
    select: { sectionId: true, subjectId: true, teacherId: true },
  });
  const activeAssignmentMap = new Map<string, string>();
  for (const assignment of activeAssignments) {
    const key = `${assignment.sectionId}:${assignment.subjectId}`;
    if (!activeAssignmentMap.has(key)) activeAssignmentMap.set(key, assignment.teacherId);
  }
  return activeAssignmentMap;
}

/**
 * Only the latest resolved change row per class (highest atlasChangeId,
 * tie-break changedAt then id) can be a discrepancy. Superseded rows are
 * cleared to null. Rows without a resolved section/subject/teacher keep their
 * UNRESOLVED_* value untouched.
 */
export async function recomputeClassDiscrepancies(
  schoolYearLabel: string,
): Promise<{ updated: number }> {
  const [rows, activeAssignmentMap] = await Promise.all([
    prisma.atlasAssignmentChange.findMany({
      where: { schoolYearLabel },
      orderBy: [
        { sectionId: "asc" },
        { subjectId: "asc" },
        { atlasChangeId: "asc" },
      ],
      select: {
        id: true,
        sectionId: true,
        subjectId: true,
        atlasChangeId: true,
        changedAt: true,
        facultyId: true,
        resolved: true,
        discrepancy: true,
      },
    }),
    loadActiveAssignmentMap(schoolYearLabel),
  ]);

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!row.resolved || !row.sectionId || !row.subjectId) continue;
    const key = `${row.sectionId}|${row.subjectId}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  let updated = 0;
  for (const group of groups.values()) {
    group.sort((a, b) => {
      if (a.atlasChangeId !== b.atlasChangeId) return a.atlasChangeId - b.atlasChangeId;
      const changedAtDiff = a.changedAt.getTime() - b.changedAt.getTime();
      if (changedAtDiff !== 0) return changedAtDiff;
      return a.id.localeCompare(b.id);
    });

    const latest = group[group.length - 1];
    const activeTeacherId = activeAssignmentMap.get(`${latest.sectionId}:${latest.subjectId}`) ?? null;
    const latestDiscrepancy = classifyAssignmentChangeDiscrepancy({
      facultyRemoved: latest.facultyId === null,
      facultyId: latest.facultyId,
      activeTeacherId,
    });
    if (latest.discrepancy !== latestDiscrepancy) {
      await prisma.atlasAssignmentChange.update({
        where: { id: latest.id },
        data: { discrepancy: latestDiscrepancy },
      });
      updated += 1;
    }

    const supersededIds: string[] = [];
    for (let i = 0; i < group.length - 1; i += 1) {
      if (group[i].discrepancy !== null) supersededIds.push(group[i].id);
    }
    if (supersededIds.length > 0) {
      const result = await prisma.atlasAssignmentChange.updateMany({
        where: { id: { in: supersededIds } },
        data: { discrepancy: null },
      });
      updated += result.count;
    }
  }

  return { updated };
}

/**
 * Resolve the active school year the same way atlasSync does: EnrollPro year
 * id + label, then the ATLAS year id (seeded by the last applied scope).
 */
async function resolveActiveScope(opts?: SyncAtlasAssignmentChangesOptions): Promise<{
  schoolId: number;
  schoolYearId: number;
  schoolYearLabel: string;
}> {
  const schoolId = opts?.schoolId ?? ATLAS_SCHOOL_ID;
  let schoolYearId = opts?.schoolYearId ?? null;
  let schoolYearLabel = opts?.schoolYearLabel ?? null;
  if (schoolYearId != null && schoolYearLabel) {
    return { schoolId, schoolYearId, schoolYearLabel };
  }

  const settings = await prisma.systemSettings.findUnique({
    where: { id: 'main' },
    select: { currentSchoolYear: true, atlasAppliedScope: true },
  });
  const preferredLabel = settings?.currentSchoolYear ?? (await getActiveSchoolYearLabel());
  const resolvedSY = await resolveEnrollProSchoolYear(preferredLabel);
  if (!schoolYearLabel) schoolYearLabel = resolvedSY.yearLabel;

  if (schoolYearId == null) {
    const appliedScopeYearId = Number((settings?.atlasAppliedScope ?? '').split(':')[1]);
    const atlasSeedYearId = Number.isFinite(appliedScopeYearId) && appliedScopeYearId > 0
      ? appliedScopeYearId
      : null;
    const resolvedAtlasSY = await resolveAtlasSchoolYear(atlasSeedYearId);
    schoolYearId = resolvedAtlasSY.id;
  }

  return { schoolId, schoolYearId: schoolYearId as number, schoolYearLabel: schoolYearLabel as string };
}

export async function syncAtlasAssignmentChanges(
  opts?: SyncAtlasAssignmentChangesOptions,
): Promise<AtlasLoadHistorySummary> {
  const { schoolId, schoolYearId, schoolYearLabel } = await resolveActiveScope(opts);

  const cursorRow = await prisma.atlasAssignmentChangeCursor.upsert({
    where: { schoolId_schoolYearId: { schoolId, schoolYearId } },
    create: { schoolId, schoolYearId },
    update: {},
  });

  let cursor = cursorRow.cursor || '0';
  let lastChangeAt = cursorRow.lastChangeAt;
  let fetched = 0;
  let stored = 0;
  let duplicates = 0;
  let discrepancies = 0;
  let pages = 0;
  let gap = false;
  let holdBackSeconds: number | null = null;

  const summary = (): AtlasLoadHistorySummary => ({
    fetched,
    stored,
    duplicates,
    discrepancies,
    cursor,
    pages,
    gap,
    holdBackSeconds,
  });

  // Faculty directory is required to map ATLAS faculty ids. A failed fetch
  // must not store every row as UNRESOLVED_TEACHER — skip this poll instead.
  let atlasFaculty: Array<Record<string, unknown>> = [];
  try {
    const facultyData = await atlasGet(`/faculty?schoolId=${schoolId}&includeStale=true`);
    atlasFaculty = Array.isArray(facultyData?.faculty)
      ? (facultyData.faculty as Array<Record<string, unknown>>)
      : [];
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(
      `[AtlasLoadHistory] Faculty fetch failed for schoolId=${schoolId} schoolYearId=${schoolYearId} — skipping poll: ${message}`,
    );
    return summary();
  }

  const [smartTeachers, sections, subjects, activeAssignmentMap] = await Promise.all([
    prisma.teacher.findMany({ select: { id: true, employeeId: true } }),
    prisma.section.findMany({
      where: { schoolYear: schoolYearLabel },
      select: { id: true, enrollproSectionId: true, gradeLevel: true },
    }),
    prisma.subject.findMany({ select: { id: true, code: true } }),
    loadActiveAssignmentMap(schoolYearLabel),
  ]);

  const { byAtlasId, byExternalId } = buildTeacherLookupMaps(atlasFaculty, smartTeachers);

  const sectionsByEnrollproId = new Map<number, MappingSection>();
  for (const section of sections) {
    if (section.enrollproSectionId == null) continue;
    if (!sectionsByEnrollproId.has(section.enrollproSectionId)) {
      sectionsByEnrollproId.set(section.enrollproSectionId, {
        id: section.id,
        gradeLevel: section.gradeLevel,
      });
    }
  }

  const subjectsByCode = new Map<string, string>();
  for (const subject of subjects) {
    const code = String(subject.code ?? '').trim().toUpperCase();
    if (code) subjectsByCode.set(code, subject.id);
  }

  const ctx: AssignmentChangeMappingContext = {
    schoolId,
    schoolYearId,
    schoolYearLabel,
    sectionsByEnrollproId,
    subjectsByCode,
    teacherByAtlasId: byAtlasId,
    teacherByExternalId: byExternalId,
    activeAssignments: activeAssignmentMap,
  };

  for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex += 1) {
    const query =
      `/faculty-assignments/assignment-changes?schoolId=${schoolId}` +
      `&schoolYearId=${schoolYearId}&limit=${PAGE_LIMIT}&order=asc&since=${encodeURIComponent(cursor)}`;

    let response: any;
    try {
      response = await atlasGet(query);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(
        `[AtlasLoadHistory] Fetch failed at cursor=${cursor} for schoolId=${schoolId} schoolYearId=${schoolYearId} — keeping last committed cursor: ${message}`,
      );
      break;
    }

    const paging = response?.paging;
    if (paging && Number.isFinite(Number(paging.holdBackSeconds))) {
      holdBackSeconds = Number(paging.holdBackSeconds);
    }

    const rawRows: Array<Record<string, unknown>> = Array.isArray(response?.rows)
      ? response.rows
      : [];
    const mapped = rawRows
      .map((raw) => mapAtlasAssignmentChange(raw, ctx))
      .filter((row) => Number.isFinite(row.atlasChangeId));

    const firstRowId = mapped[0]?.atlasChangeId ?? null;
    if (firstRowId != null && firstRowId > Number(cursor) + 1) {
      gap = true;
      await createAuditLog(
        AuditAction.UPDATE,
        { ...LOAD_HISTORY_ACTOR },
        'Atlas load history cursor gap',
        'ATLAS_LOAD_HISTORY',
        `CURSOR_GAP schoolId=${schoolId} schoolYearId=${schoolYearId} cursor=${cursor} expectedNext=${Number(cursor) + 1} firstRowId=${firstRowId}`,
        undefined,
        AuditSeverity.WARNING,
        `${schoolId}:${schoolYearId}`,
        {
          kind: 'CURSOR_GAP',
          schoolId,
          schoolYearId,
          schoolYearLabel,
          cursor,
          expectedNext: Number(cursor) + 1,
          firstRowId,
        },
      );
    }

    const existing = mapped.length > 0
      ? await prisma.atlasAssignmentChange.findMany({
          where: {
            schoolId,
            schoolYearId,
            atlasChangeId: { in: mapped.map((row) => row.atlasChangeId) },
          },
          select: { atlasChangeId: true },
        })
      : [];
    const existingIds = new Set(existing.map((row) => row.atlasChangeId));
    const seenInPage = new Set<number>();
    const newRows: MappedAssignmentChange[] = [];
    for (const row of mapped) {
      if (existingIds.has(row.atlasChangeId) || seenInPage.has(row.atlasChangeId)) continue;
      seenInPage.add(row.atlasChangeId);
      newRows.push(row);
    }

    fetched += rawRows.length;
    duplicates += Math.max(0, mapped.length - newRows.length);

    let insertedCount = 0;
    if (newRows.length > 0) {
      const result = await prisma.atlasAssignmentChange.createMany({
        data: newRows,
        skipDuplicates: true,
      });
      insertedCount = result.count;
    }
    stored += insertedCount;

    let pageDiscrepancies = 0;
    for (const row of newRows) {
      if (!row.discrepancy) continue;
      pageDiscrepancies += 1;
      await createAuditLog(
        AuditAction.UPDATE,
        { ...LOAD_HISTORY_ACTOR },
        'Atlas load history discrepancy',
        'ATLAS_LOAD_HISTORY',
        `DISCREPANCY ${row.discrepancy} atlasChangeId=${row.atlasChangeId} section=${row.sectionId ?? row.sectionExternalId ?? 'unresolved'} subject=${row.subjectId ?? (row.subjectCode || 'unresolved')} teacher=${row.facultyId ?? row.facultyAtlasId ?? 'none'} schoolYear=${schoolYearLabel}`,
        undefined,
        AuditSeverity.WARNING,
        `${schoolId}:${schoolYearId}:${row.atlasChangeId}`,
        {
          kind: 'DISCREPANCY',
          schoolId,
          schoolYearId,
          schoolYearLabel,
          atlasChangeId: row.atlasChangeId,
          discrepancy: row.discrepancy,
        },
      );
    }
    discrepancies += pageDiscrepancies;

    const lastRowId = mapped[mapped.length - 1]?.atlasChangeId ?? null;
    const nextCursorRaw = response?.nextCursor;
    const nextCursor =
      nextCursorRaw !== null && nextCursorRaw !== undefined && String(nextCursorRaw).length > 0
        ? String(nextCursorRaw)
        : lastRowId !== null
          ? String(lastRowId)
          : cursor;

    const pageMaxChangedAt = mapped.reduce<Date | null>((max, row) => {
      if (!max || row.changedAt > max) return row.changedAt;
      return max;
    }, lastChangeAt);

    await prisma.atlasAssignmentChangeCursor.update({
      where: { id: cursorRow.id },
      data: {
        cursor: nextCursor,
        lastPolledAt: new Date(),
        ...(pageMaxChangedAt ? { lastChangeAt: pageMaxChangedAt } : {}),
      },
    });
    cursor = nextCursor;
    lastChangeAt = pageMaxChangedAt;
    pages += 1;

    if (nextCursorRaw === null || nextCursorRaw === undefined || String(nextCursorRaw).length === 0) {
      break;
    }
    if (rawRows.length === 0) break;
  }

  // The recompute is the authority after the committed pages: only the latest
  // resolved row per class may carry a discrepancy.
  await recomputeClassDiscrepancies(schoolYearLabel);

  if (fetched > 0) {
    await createAuditLog(
      AuditAction.UPDATE,
      { ...LOAD_HISTORY_ACTOR },
      'Atlas load history poll',
      'ATLAS_LOAD_HISTORY',
      `[AtlasLoadHistory] poll schoolId=${schoolId} schoolYearId=${schoolYearId} schoolYear=${schoolYearLabel} pages=${pages} fetched=${fetched} stored=${stored} duplicates=${duplicates} discrepancies=${discrepancies} cursor=${cursor} gap=${gap} holdBackSeconds=${holdBackSeconds ?? 'unknown'}`,
      undefined,
      AuditSeverity.WARNING,
      `${schoolId}:${schoolYearId}`,
      {
        kind: 'POLL_SUMMARY',
        schoolId,
        schoolYearId,
        schoolYearLabel,
        pages,
        fetched,
        stored,
        duplicates,
        discrepancies,
        cursor,
        gap,
        holdBackSeconds,
      },
    );
  }

  logger.info(
    `[AtlasLoadHistory] schoolId=${schoolId} schoolYearId=${schoolYearId} schoolYear=${schoolYearLabel} ` +
      `pages=${pages} fetched=${fetched} stored=${stored} duplicates=${duplicates} discrepancies=${discrepancies} ` +
      `cursor=${cursor} gap=${gap} holdBackSeconds=${holdBackSeconds ?? 'unknown'}`,
  );

  return summary();
}
