/**
 * atlas-cover-sync.test.ts — G3: cover application is additive, idempotent,
 * and never archives / never touches grades.
 *
 * Uses the isolated *_test database only.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { prisma } from "../lib/prisma";
import { applyAtlasCovers, resetAtlasCoverLogState } from "../lib/atlasCover";
import { logger } from "../lib/logger";

const YEAR = "2097-2098";
const ATLAS_OWNER = 88001;
const ATLAS_COVER = 88002;
const ATLAS_UNKNOWN = 88999;

let ownerTeacherId = "";
let coverTeacherId = "";
let subjectId = "";
let sectionId = "";
let assignmentId = "";
let studentId = "";
let gradeId = "";
const createdUserIds: string[] = [];

beforeAll(async () => {
  const suffix = Date.now();

  const ownerUser = await prisma.user.create({
    data: { username: `cover-owner-${suffix}`, password: "hashed", role: "TEACHER", status: "ACTIVE", firstName: "Roberto", lastName: "Alcantara" },
  });
  const coverUser = await prisma.user.create({
    data: { username: `cover-sub-${suffix}`, password: "hashed", role: "TEACHER", status: "ACTIVE", firstName: "Maria", lastName: "Santos" },
  });
  createdUserIds.push(ownerUser.id, coverUser.id);

  const owner = await prisma.teacher.create({ data: { userId: ownerUser.id, employeeId: `COVER-OWNER-${suffix}` } });
  const cover = await prisma.teacher.create({ data: { userId: coverUser.id, employeeId: `COVER-SUB-${suffix}` } });
  ownerTeacherId = owner.id;
  coverTeacherId = cover.id;

  await prisma.schoolYear.upsert({
    where: { externalId: 900097 },
    update: { label: YEAR, status: "ACTIVE" },
    create: { label: YEAR, externalId: 900097, status: "ACTIVE" },
  });

  const subject = await prisma.subject.create({
    data: { code: `COVER-${suffix}`, name: "Cover Test Subject" },
  });
  subjectId = subject.id;
  const section = await prisma.section.create({
    data: { name: `COVER-SECTION-${suffix}`, gradeLevel: "GRADE_9", schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionId = section.id;

  const assignment = await prisma.classAssignment.create({
    data: { teacherId: ownerTeacherId, subjectId, sectionId, schoolYear: YEAR, isActive: true },
  });
  assignmentId = assignment.id;

  const student = await prisma.student.create({
    data: { lrn: `COVER-LRN-${suffix}`, firstName: "Cover", lastName: "Learner" },
  });
  studentId = student.id;
  await prisma.enrollment.create({ data: { studentId, sectionId, schoolYear: YEAR, status: "ENROLLED" } });
  const grade = await prisma.grade.create({
    data: { studentId, classAssignmentId: assignmentId, term: "T1", quarterlyGrade: 88 },
  });
  gradeId = grade.id;
});

afterAll(async () => {
  await prisma.grade.deleteMany({ where: { classAssignmentId: assignmentId } });
  await prisma.enrollment.deleteMany({ where: { sectionId } });
  await prisma.classAssignment.deleteMany({ where: { id: assignmentId } });
  await prisma.section.deleteMany({ where: { id: sectionId } });
  await prisma.subject.deleteMany({ where: { id: subjectId } });
  await prisma.student.deleteMany({ where: { id: studentId } });
  await prisma.teacher.deleteMany({ where: { userId: { in: createdUserIds } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await prisma.schoolYear.deleteMany({ where: { label: YEAR } });
});

function entry(coveredBy: unknown) {
  return [{ teacherId: ownerTeacherId, subjectId, sectionId, coveredBy }];
}

const atlasMap = new Map<number, string>([
  [ATLAS_OWNER, ""],
  [ATLAS_COVER, ""],
]);

beforeEach(() => {
  atlasMap.set(ATLAS_OWNER, ownerTeacherId);
  atlasMap.set(ATLAS_COVER, coverTeacherId);
  resetAtlasCoverLogState();
  vi.restoreAllMocks();
});

describe("applyAtlasCovers (G3 sync)", () => {
  it("applies a cover without changing ownership", async () => {
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyId: ATLAS_COVER, facultyName: "Maria Santos", from: "2026-12-01", until: "2026-12-15" }),
      atlasIdToTeacherId: atlasMap,
    });

    expect(result).toEqual({ covers: 1, cleared: 0 });
    const row = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(row.coverTeacherId).toBe(coverTeacherId);
    expect(row.coverSource).toBe("ATLAS");
    expect(row.coverSyncedAt).not.toBeNull();
    expect(row.coverFrom?.toISOString().slice(0, 10)).toBe("2026-12-01");
    expect(row.coverUntil?.toISOString().slice(0, 10)).toBe("2026-12-15");
    // Ownership never moves.
    expect(row.teacherId).toBe(ownerTeacherId);
    expect(row.isActive).toBe(true);
    expect(row.archivedAt).toBeNull();
  });

  it("is idempotent: an identical payload writes nothing", async () => {
    const before = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyId: ATLAS_COVER, facultyName: "Maria Santos", from: "2026-12-01", until: "2026-12-15" }),
      atlasIdToTeacherId: atlasMap,
    });
    const after = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(result).toEqual({ covers: 1, cleared: 0 });
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(after.coverSyncedAt?.getTime()).toBe(before.coverSyncedAt?.getTime());
  });

  it("logs one [AtlasCover] line per sync", async () => {
    const info = vi.spyOn(logger, "info").mockImplementation(() => logger);
    await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyId: ATLAS_COVER, facultyName: "Maria Santos", from: "2026-12-01", until: "2026-12-15" }),
      atlasIdToTeacherId: atlasMap,
    });
    const lines = info.mock.calls.filter((call) => String(call[0]).includes("[AtlasCover] covers="));
    expect(lines).toHaveLength(1);
    expect(String(lines[0][0])).toBe("[AtlasCover] covers=1 cleared=0");
  });

  it("extends/changes the end date", async () => {
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyId: ATLAS_COVER, facultyName: "Maria Santos", from: "2026-12-01", until: "2026-12-22" }),
      atlasIdToTeacherId: atlasMap,
    });
    expect(result).toEqual({ covers: 1, cleared: 0 });
    const row = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(row.coverUntil?.toISOString().slice(0, 10)).toBe("2026-12-22");
  });

  it("keeps the previous cover when the object cannot be resolved", async () => {
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyName: "Maria Santos", somethingNew: true }),
      atlasIdToTeacherId: atlasMap,
    });
    expect(result).toEqual({ covers: 1, cleared: 0 });
    const row = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(row.coverTeacherId).toBe(coverTeacherId);
  });

  it("keeps the previous cover when the facultyId has no SMART teacher", async () => {
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyId: ATLAS_UNKNOWN, facultyName: "Ghost Teacher" }),
      atlasIdToTeacherId: atlasMap,
    });
    expect(result).toEqual({ covers: 1, cleared: 0 });
    const row = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(row.coverTeacherId).toBe(coverTeacherId);
  });

  it("clears all five columns when coveredBy returns null", async () => {
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry(null),
      atlasIdToTeacherId: atlasMap,
    });
    expect(result).toEqual({ covers: 0, cleared: 1 });
    const row = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(row.coverTeacherId).toBeNull();
    expect(row.coverFrom).toBeNull();
    expect(row.coverUntil).toBeNull();
    expect(row.coverSource).toBeNull();
    expect(row.coverSyncedAt).not.toBeNull();
  });

  it("a second null writes nothing (idempotent clear)", async () => {
    const before = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry(null),
      atlasIdToTeacherId: atlasMap,
    });
    const after = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(result).toEqual({ covers: 0, cleared: 0 });
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });

  it("never archives, never deletes grades, never touches locks", async () => {
    const locksBefore = await prisma.termGradeLock.count({ where: { schoolYear: { label: YEAR } } });
    const assignment = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(assignment.isActive).toBe(true);
    expect(assignment.archivedAt).toBeNull();
    expect(await prisma.grade.count({ where: { id: gradeId } })).toBe(1);
    expect(await prisma.termGradeLock.count({ where: { schoolYear: { label: YEAR } } })).toBe(locksBefore);
  });

  it("clears the cover when ATLAS reports state ENDED (early reclaim)", async () => {
    await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyId: ATLAS_COVER, facultyName: "Maria Santos", from: "2026-12-01", until: "2026-12-15", state: "ACTIVE" }),
      atlasIdToTeacherId: atlasMap,
    });
    const result = await applyAtlasCovers(prisma, {
      schoolYear: YEAR,
      entries: entry({ facultyId: ATLAS_COVER, facultyName: "Maria Santos", from: "2026-12-01", until: "2026-12-15", state: "ENDED" }),
      atlasIdToTeacherId: atlasMap,
    });
    expect(result).toEqual({ covers: 0, cleared: 1 });
    const row = await prisma.classAssignment.findUniqueOrThrow({ where: { id: assignmentId } });
    expect(row.coverTeacherId).toBeNull();
    expect(row.coverFrom).toBeNull();
    expect(row.coverUntil).toBeNull();
    expect(row.coverSource).toBeNull();
    expect(row.teacherId).toBe(ownerTeacherId);
    expect(row.isActive).toBe(true);
  });
});
