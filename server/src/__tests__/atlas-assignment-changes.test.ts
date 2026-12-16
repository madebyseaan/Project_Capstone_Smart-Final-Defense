/**
 * atlas-assignment-changes.test.ts — FIX-07b ATLAS load change history.
 *
 * Unit: mapping matrix, discrepancy matrix.
 * DB integration (test DB): two-page since/nextCursor loop, replay dedupe,
 * cursor advancement, gap audit, fetch-error cursor preservation, one audit
 * per discrepancy on first insert only, and zero ClassAssignment writes.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  atlasGet: vi.fn(),
}));

vi.mock("../lib/sync/httpClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/sync/httpClient")>();
  return { ...actual, atlasGet: mocks.atlasGet };
});

import { prisma } from "../lib/prisma";
import {
  syncAtlasAssignmentChanges,
  mapAtlasAssignmentChange,
  classifyAssignmentChangeDiscrepancy,
  buildTeacherLookupMaps,
  gradeDigitFromLevel,
  type AssignmentChangeMappingContext,
  type MappingSection,
} from "../lib/atlasAssignmentChanges";

const SUFFIX = `${Date.now()}`;
const SCHOOL_YEAR_LABEL = `LH-SY-${SUFFIX}`;
const SCHOOL_IDS = [990101, 990102, 990103];

let baseCtx: AssignmentChangeMappingContext;
let teacherId = "";
let teacherUserId = "";
let teacherEmployeeId = "";
let sectionId = "";
let subjectId = "";
let sectionEpId = 0;
let baseCode = "";

function makeLookupsCtx(overrides?: Partial<AssignmentChangeMappingContext>): AssignmentChangeMappingContext {
  return {
    schoolId: 1,
    schoolYearId: 5,
    schoolYearLabel: SCHOOL_YEAR_LABEL,
    sectionsByEnrollproId: new Map<number, MappingSection>([
      [73, { id: "sec-tulip", gradeLevel: "GRADE_9" }],
    ]),
    subjectsByCode: new Map<string, string>([
      ["AP", "subj-base-ap"],
      ["AP9", "subj-ap9"],
      ["FIL", "subj-fil"],
    ]),
    teacherByAtlasId: new Map<number, string>([[39, "teacher-39"]]),
    teacherByExternalId: new Map<number, string>([[555, "teacher-ext-555"]]),
    activeAssignments: new Map<string, string>(),
    ...overrides,
  };
}

function baseRaw(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 1,
    subjectCode: "AP",
    sectionExternalId: 73,
    sectionId: 73,
    facultyId: 39,
    previousFacultyId: null,
    reason: "MANUAL_REASSIGNMENT",
    category: "MANUAL",
    changedAt: "2026-12-11T06:36:00.000Z",
    changedBy: "atlas-user",
    changedByName: "ATLAS Admin",
    batchKey: "batch-1",
    ...overrides,
  };
}

describe("ATLAS load history mapping matrix", () => {
  it("maps base subject code + section grade digit to the grade-suffixed subject", () => {
    expect(gradeDigitFromLevel("GRADE_9")).toBe("9");
    const mapped = mapAtlasAssignmentChange(baseRaw(), makeLookupsCtx());
    expect(mapped.subjectId).toBe("subj-ap9");
    expect(mapped.sectionId).toBe("sec-tulip");
    expect(mapped.facultyId).toBe("teacher-39");
    expect(mapped.facultyAtlasId).toBe(39);
    expect(mapped.resolved).toBe(true);
    expect(mapped.discrepancy).toBe("NO_ACTIVE_CLASS");
  });

  it("uses the exact subject code only when the grade-suffixed one is missing", () => {
    const mapped = mapAtlasAssignmentChange(baseRaw({ subjectCode: "FIL" }), makeLookupsCtx());
    expect(mapped.subjectId).toBe("subj-fil");
    expect(mapped.resolved).toBe(true);
  });

  it("never prefers the base subject when a grade-suffixed subject exists", () => {
    const mapped = mapAtlasAssignmentChange(baseRaw(), makeLookupsCtx());
    expect(mapped.subjectId).not.toBe("subj-base-ap");
  });

  it("falls back to sectionId when sectionExternalId does not resolve", () => {
    const ctx = makeLookupsCtx({
      sectionsByEnrollproId: new Map<number, MappingSection>([
        [88, { id: "sec-from-section-id", gradeLevel: "GRADE_9" }],
      ]),
    });
    const mapped = mapAtlasAssignmentChange(
      baseRaw({ sectionExternalId: 999, sectionId: 88 }),
      ctx,
    );
    expect(mapped.sectionId).toBe("sec-from-section-id");
    expect(mapped.resolved).toBe(true);
  });

  it("stores unresolved section as UNRESOLVED_SECTION instead of dropping", () => {
    const mapped = mapAtlasAssignmentChange(
      baseRaw({ sectionExternalId: 999, sectionId: 999 }),
      makeLookupsCtx(),
    );
    expect(mapped.sectionId).toBeNull();
    expect(mapped.resolved).toBe(false);
    expect(mapped.discrepancy).toBe("UNRESOLVED_SECTION");
  });

  it("stores unresolved subject as UNRESOLVED_SUBJECT", () => {
    const mapped = mapAtlasAssignmentChange(baseRaw({ subjectCode: "MATH" }), makeLookupsCtx());
    expect(mapped.subjectId).toBeNull();
    expect(mapped.resolved).toBe(false);
    expect(mapped.discrepancy).toBe("UNRESOLVED_SUBJECT");
  });

  it("stores unresolved teacher as UNRESOLVED_TEACHER (never matches by name)", () => {
    const mapped = mapAtlasAssignmentChange(baseRaw({ facultyId: 777 }), makeLookupsCtx());
    expect(mapped.facultyId).toBeNull();
    expect(mapped.facultyAtlasId).toBe(777);
    expect(mapped.resolved).toBe(false);
    expect(mapped.discrepancy).toBe("UNRESOLVED_TEACHER");
  });

  it("falls back to facultyExternalId -> byExternalId", () => {
    const mapped = mapAtlasAssignmentChange(
      baseRaw({ facultyId: 777, facultyExternalId: 555 }),
      makeLookupsCtx(),
    );
    expect(mapped.facultyId).toBe("teacher-ext-555");
    expect(mapped.resolved).toBe(true);
  });

  it("treats facultyId:null as a removal (resolved true, teacher null)", () => {
    const mapped = mapAtlasAssignmentChange(baseRaw({ facultyId: null }), makeLookupsCtx());
    expect(mapped.facultyId).toBeNull();
    expect(mapped.facultyAtlasId).toBeNull();
    expect(mapped.resolved).toBe(true);
    expect(mapped.discrepancy).toBeNull();
  });

  it("stores unknown reason/category exactly as sent", () => {
    const mapped = mapAtlasAssignmentChange(
      baseRaw({ reason: "FUTURE_REASON", category: "FUTURE_CATEGORY" }),
      makeLookupsCtx(),
    );
    expect(mapped.reason).toBe("FUTURE_REASON");
    expect(mapped.category).toBe("FUTURE_CATEGORY");
  });

  it("builds teacher lookup maps by employeeId only", () => {
    const maps = buildTeacherLookupMaps(
      [
        { id: 10, externalId: 20, employeeId: "EMP-1", name: "Ignored Name" },
        { id: 11, externalId: 21, employeeId: "EMP-MISSING", name: "Same Name" },
      ],
      [{ id: "t1", employeeId: "EMP-1" }],
    );
    expect(maps.byAtlasId.get(10)).toBe("t1");
    expect(maps.byExternalId.get(20)).toBe("t1");
    expect(maps.byAtlasId.has(11)).toBe(false);
  });
});

describe("ATLAS load history discrepancy matrix", () => {
  it("matches active teacher", () => {
    expect(
      classifyAssignmentChangeDiscrepancy({
        facultyRemoved: false,
        facultyId: "t1",
        activeTeacherId: "t1",
      }),
    ).toBeNull();
  });

  it("detects TEACHER_MISMATCH", () => {
    expect(
      classifyAssignmentChangeDiscrepancy({
        facultyRemoved: false,
        facultyId: "t2",
        activeTeacherId: "t1",
      }),
    ).toBe("TEACHER_MISMATCH");
  });

  it("detects ACTIVE_AFTER_REMOVAL", () => {
    expect(
      classifyAssignmentChangeDiscrepancy({
        facultyRemoved: true,
        facultyId: null,
        activeTeacherId: "t1",
      }),
    ).toBe("ACTIVE_AFTER_REMOVAL");
  });

  it("detects NO_ACTIVE_CLASS", () => {
    expect(
      classifyAssignmentChangeDiscrepancy({
        facultyRemoved: false,
        facultyId: "t1",
        activeTeacherId: null,
      }),
    ).toBe("NO_ACTIVE_CLASS");
  });

  it("removal with no active class is consistent", () => {
    expect(
      classifyAssignmentChangeDiscrepancy({
        facultyRemoved: true,
        facultyId: null,
        activeTeacherId: null,
      }),
    ).toBeNull();
  });

  it("maps unresolved mappings to UNRESOLVED_* with resolved=false", () => {
    const ctx = makeLookupsCtx({
      activeAssignments: new Map([["sec-tulip:subj-ap9", "teacher-39"]]),
    });
    const mismatch = mapAtlasAssignmentChange(
      baseRaw({ facultyId: 999 }),
      ctx,
    );
    expect(mismatch.resolved).toBe(false);
    expect(mismatch.discrepancy).toBe("UNRESOLVED_TEACHER");
  });
});

async function cleanupScope(schoolIds: number[]) {
  await prisma.atlasAssignmentChange.deleteMany({ where: { schoolId: { in: schoolIds } } }).catch(() => {});
  await prisma.atlasAssignmentChangeCursor.deleteMany({ where: { schoolId: { in: schoolIds } } }).catch(() => {});
  for (const schoolId of schoolIds) {
    await prisma.auditLog
      .deleteMany({
        where: { targetType: "ATLAS_LOAD_HISTORY", targetId: { startsWith: `${schoolId}:` } },
      })
      .catch(() => {});
  }
}

function facultyResponse() {
  return {
    faculty: [
      {
        id: 7001,
        externalId: 555,
        employeeId: teacherEmployeeId,
        name: "Test Teacher",
      },
    ],
  };
}

async function setupFixtures() {
  sectionEpId = 880000 + Math.floor(Math.random() * 10000);
  baseCode = `LHT${SUFFIX.slice(-6)}`;

  const user = await prisma.user.create({
    data: {
      username: `lh-teacher-${SUFFIX}`,
      password: "hashed",
      role: "TEACHER",
      status: "ACTIVE",
      firstName: "Load",
      lastName: "History",
    },
  });
  teacherUserId = user.id;
  const teacher = await prisma.teacher.create({
    data: { userId: user.id, employeeId: `LH-EMP-${SUFFIX}` },
  });
  teacherId = teacher.id;
  teacherEmployeeId = teacher.employeeId;

  const section = await prisma.section.create({
    data: {
      name: `LH Section ${SUFFIX}`,
      gradeLevel: "GRADE_8",
      schoolYear: SCHOOL_YEAR_LABEL,
      enrollproSectionId: sectionEpId,
    },
  });
  sectionId = section.id;

  const subject = await prisma.subject.create({
    data: { code: `${baseCode}8`, name: `LH Subject ${SUFFIX}` },
  });
  subjectId = subject.id;

  baseCtx = {
    schoolId: SCHOOL_IDS[0],
    schoolYearId: 501,
    schoolYearLabel: SCHOOL_YEAR_LABEL,
    sectionsByEnrollproId: new Map([[sectionEpId, { id: sectionId, gradeLevel: "GRADE_8" }]]),
    subjectsByCode: new Map([[`${baseCode}8`.toUpperCase(), subjectId]]),
    teacherByAtlasId: new Map([[7001, teacherId]]),
    teacherByExternalId: new Map([[555, teacherId]]),
    activeAssignments: new Map(),
  };
}

function row(id: number, overrides?: Record<string, unknown>) {
  return {
    id,
    subjectCode: baseCode,
    sectionExternalId: sectionEpId,
    sectionId: sectionEpId,
    previousFacultyId: null,
    facultyId: 7001,
    facultyExternalId: 555,
    reason: "MANUAL_REASSIGNMENT",
    category: "MANUAL",
    changedAt: new Date(Date.UTC(2026, 11, 10, 8, id)).toISOString(),
    changedBy: "atlas-user",
    changedByName: "ATLAS Admin",
    batchKey: "batch-a",
    ...overrides,
  };
}

beforeAll(async () => {
  await setupFixtures();
});

afterAll(async () => {
  await cleanupScope(SCHOOL_IDS);
  if (teacherId) await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  if (teacherUserId) await prisma.user.deleteMany({ where: { id: teacherUserId } }).catch(() => {});
  if (sectionId) await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  if (subjectId) await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
});

beforeEach(() => {
  mocks.atlasGet.mockReset();
});

describe("ATLAS load history sync loop (test DB)", () => {
  it("walks pages with since/nextCursor, stores rows, updates cursor, and dedupes replay", async () => {
    const schoolId = SCHOOL_IDS[0];
    const schoolYearId = 501;
    const classAssignmentsBefore = await prisma.classAssignment.count({
      where: { schoolYear: SCHOOL_YEAR_LABEL },
    });

    mocks.atlasGet.mockImplementation(async (path: string) => {
      if (String(path).startsWith("/faculty?")) return facultyResponse();
      const url = new URL(path, "http://atlas.local");
      const since = url.searchParams.get("since");
      if (since === "0") {
        return {
          source: { schoolId, schoolYearId, contractVersion: 3 },
          rows: [
            row(1),
            row(2, { facultyId: null, previousFacultyId: 7001, reason: "DEPARTURE", category: "TEACHER_LEAVING" }),
          ],
          nextCursor: "2",
          paging: { cursorField: "id", dedupeBy: "id", holdBackSeconds: 150 },
        };
      }
      if (since === "2") {
        return {
          source: { schoolId, schoolYearId, contractVersion: 3 },
          rows: [row(3, { facultyId: null, previousFacultyId: null, reason: "CORRECTION", category: "MANUAL" })],
          nextCursor: null,
          paging: { cursorField: "id", dedupeBy: "id", holdBackSeconds: 150 },
        };
      }
      return { source: { schoolId, schoolYearId, contractVersion: 3 }, rows: [], nextCursor: null, paging: {} };
    });

    const first = await syncAtlasAssignmentChanges({
      schoolId,
      schoolYearId,
      schoolYearLabel: SCHOOL_YEAR_LABEL,
    });

    expect(first.fetched).toBe(3);
    expect(first.stored).toBe(3);
    expect(first.duplicates).toBe(0);
    expect(first.discrepancies).toBe(1);
    expect(first.cursor).toBe("3");
    expect(first.pages).toBe(2);
    expect(first.gap).toBe(false);
    expect(first.holdBackSeconds).toBe(150);

    const storedRows = await prisma.atlasAssignmentChange.findMany({
      where: { schoolId, schoolYearId },
      orderBy: { atlasChangeId: "asc" },
    });
    expect(storedRows.map((r) => r.atlasChangeId)).toEqual([1, 2, 3]);
    expect(storedRows[0].discrepancy).toBe("NO_ACTIVE_CLASS");
    expect(storedRows[1].resolved).toBe(true);
    expect(storedRows[1].discrepancy).toBeNull();
    expect(storedRows[2].resolved).toBe(true);

    const cursorRow = await prisma.atlasAssignmentChangeCursor.findUniqueOrThrow({
      where: { schoolId_schoolYearId: { schoolId, schoolYearId } },
    });
    expect(cursorRow.cursor).toBe("3");
    expect(cursorRow.lastPolledAt).not.toBeNull();
    expect(cursorRow.lastChangeAt).not.toBeNull();

    const discrepancyAuditsBeforeReplay = await prisma.auditLog.count({
      where: {
        targetType: "ATLAS_LOAD_HISTORY",
        targetId: `${schoolId}:${schoolYearId}:1`,
      },
    });
    expect(discrepancyAuditsBeforeReplay).toBe(1);

    // Replay the same pages from cursor 0 -> duplicates only, no new rows/audits.
    await prisma.atlasAssignmentChangeCursor.update({
      where: { schoolId_schoolYearId: { schoolId, schoolYearId } },
      data: { cursor: "0" },
    });
    const replay = await syncAtlasAssignmentChanges({
      schoolId,
      schoolYearId,
      schoolYearLabel: SCHOOL_YEAR_LABEL,
    });
    expect(replay.fetched).toBe(3);
    expect(replay.stored).toBe(0);
    expect(replay.duplicates).toBe(3);
    expect(replay.discrepancies).toBe(0);
    expect(replay.cursor).toBe("3");

    expect(
      await prisma.atlasAssignmentChange.count({ where: { schoolId, schoolYearId } }),
    ).toBe(3);
    expect(
      await prisma.auditLog.count({
        where: {
          targetType: "ATLAS_LOAD_HISTORY",
          targetId: `${schoolId}:${schoolYearId}:1`,
        },
      }),
    ).toBe(1);

    const classAssignmentsAfter = await prisma.classAssignment.count({
      where: { schoolYear: SCHOOL_YEAR_LABEL },
    });
    expect(classAssignmentsAfter).toBe(classAssignmentsBefore);
  });

  it("writes a CURSOR_GAP warning when the first row id skips ahead, and still processes", async () => {
    const schoolId = SCHOOL_IDS[1];
    const schoolYearId = 502;
    mocks.atlasGet.mockImplementation(async (path: string) => {
      if (String(path).startsWith("/faculty?")) return facultyResponse();
      return {
        source: { schoolId, schoolYearId, contractVersion: 3 },
        rows: [row(5, { facultyId: null })],
        nextCursor: null,
        paging: { cursorField: "id", dedupeBy: "id", holdBackSeconds: 90 },
      };
    });

    const summary = await syncAtlasAssignmentChanges({
      schoolId,
      schoolYearId,
      schoolYearLabel: SCHOOL_YEAR_LABEL,
    });
    expect(summary.gap).toBe(true);
    expect(summary.stored).toBe(1);
    expect(summary.cursor).toBe("5");
    expect(summary.holdBackSeconds).toBe(90);

    const gapAudit = await prisma.auditLog.findFirst({
      where: {
        targetType: "ATLAS_LOAD_HISTORY",
        targetId: `${schoolId}:${schoolYearId}`,
        details: { contains: "CURSOR_GAP" },
      },
    });
    expect(gapAudit).not.toBeNull();
    expect(gapAudit?.details).toContain("firstRowId=5");
    expect(gapAudit?.details).toContain("expectedNext=1");
  });

  it("leaves the cursor at the last committed page when a fetch fails (no throw)", async () => {
    const schoolId = SCHOOL_IDS[2];
    const schoolYearId = 503;
    let calls = 0;
    mocks.atlasGet.mockImplementation(async (path: string) => {
      if (String(path).startsWith("/faculty?")) return facultyResponse();
      calls += 1;
      if (calls === 1) {
        return {
          source: { schoolId, schoolYearId, contractVersion: 3 },
          rows: [row(1, { facultyId: null })],
          nextCursor: "1",
          paging: { cursorField: "id", dedupeBy: "id", holdBackSeconds: 150 },
        };
      }
      throw new Error("ATLAS unreachable");
    });

    const summary = await syncAtlasAssignmentChanges({
      schoolId,
      schoolYearId,
      schoolYearLabel: SCHOOL_YEAR_LABEL,
    });
    expect(summary.stored).toBe(1);
    expect(summary.cursor).toBe("1");
    expect(summary.pages).toBe(1);

    const cursorRow = await prisma.atlasAssignmentChangeCursor.findUniqueOrThrow({
      where: { schoolId_schoolYearId: { schoolId, schoolYearId } },
    });
    expect(cursorRow.cursor).toBe("1");
    expect(await prisma.atlasAssignmentChange.count({ where: { schoolId, schoolYearId } })).toBe(1);
  });
});
