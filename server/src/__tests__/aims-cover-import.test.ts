/**
 * aims-cover-import.test.ts — D6: a temporary cover teacher may import AIMS
 * scores for the class they cover. Linking/unlinking the course stays owner-only.
 *
 * The downstream lock/finalization guards are mocked because this test is only
 * about the ownership predicate; the real guards are covered elsewhere.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

vi.mock("../routes/grades-sub/helpers", () => ({
  resolveCurrentTerm: vi.fn().mockResolvedValue("T1"),
  isHomeroomGuidanceSubjectCode: vi.fn().mockReturnValue(false),
}));

vi.mock("../lib/gradeLocks", () => ({
  checkGradeEditLocks: vi.fn().mockResolvedValue(null),
  hasApprovedEditRequest: vi.fn().mockResolvedValue(true),
}));

vi.mock("../lib/gradeFinalization", () => ({
  getWriteBlock: vi.fn().mockResolvedValue(null),
}));

// FIX-03b: the term write gate reads EnrollPro's context. Keep it hermetic.
vi.mock("../lib/termContext", () => ({
  getTermContext: async () => {
    const { getActiveSchoolYearLabel } = await import("../lib/schoolYearResolver");
    return {
      schoolYearId: 1,
      schoolYearLabel: await getActiveSchoolYearLabel(),
      termFormat: "TRIMESTER",
      termState: "ACTIVE",
      activeTerm: "T1",
      activeTermLabel: "TERM 1",
      currentDate: "2026-06-12",
      currentDateTime: "2026-06-12T02:00:00.000Z",
      timeSource: "SYSTEM",
      upcomingTerm: null,
      previousTerm: null,
      source: "live",
      stale: false,
      verifiedAt: null,
    };
  },
}));

import { prisma } from "../lib/prisma";
import { resolveAimsWriteContext } from "../routes/grades-sub/aims";

const TS = Date.now();
const SY = "2099-2100";

let ownerUserId = "";
let coverUserId = "";
let outsiderUserId = "";
let ownerId = "";
let coverId = "";
let outsiderId = "";
let sectionId = "";
let subjectId = "";
let classAssignmentId = "";

beforeAll(async () => {
  const ownerUser = await prisma.user.create({
    data: { username: `aims-owner-${TS}`, password: "x", role: "TEACHER" },
  });
  const coverUser = await prisma.user.create({
    data: { username: `aims-cover-${TS}`, password: "x", role: "TEACHER" },
  });
  const outsiderUser = await prisma.user.create({
    data: { username: `aims-outsider-${TS}`, password: "x", role: "TEACHER" },
  });
  ownerUserId = ownerUser.id;
  coverUserId = coverUser.id;
  outsiderUserId = outsiderUser.id;

  const owner = await prisma.teacher.create({
    data: { userId: ownerUser.id, employeeId: `AIMS-OWN-${TS}` },
  });
  const cover = await prisma.teacher.create({
    data: { userId: coverUser.id, employeeId: `AIMS-COV-${TS}` },
  });
  await prisma.teacher.create({
    data: { userId: outsiderUser.id, employeeId: `AIMS-OUT-${TS}` },
  }).then((t) => { outsiderId = t.id; });
  ownerId = owner.id;
  coverId = cover.id;

  const section = await prisma.section.create({
    data: { name: `AIMS-COVER-${TS}`, gradeLevel: "GRADE_7", schoolYear: SY, status: "ACTIVE" },
  });
  sectionId = section.id;

  const subject = await prisma.subject.create({
    data: { code: `AIMS-COVER-${TS}`, name: "Science", type: "CORE" },
  });
  subjectId = subject.id;

  const ca = await prisma.classAssignment.create({
    data: {
      teacherId: owner.id,
      subjectId: subject.id,
      sectionId: section.id,
      schoolYear: SY,
      coverTeacherId: cover.id,
    },
  });
  classAssignmentId = ca.id;
});

afterAll(async () => {
  await prisma.classAssignment.deleteMany({ where: { id: classAssignmentId } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: { in: [ownerId, coverId, outsiderId] } } }).catch(() => {});
  await prisma.user.deleteMany({
    where: { id: { in: [ownerUserId, coverUserId, outsiderUserId] } },
  }).catch(() => {});
});

describe("AIMS import authorization (D6)", () => {
  it("resolves the class for the cover teacher", async () => {
    const ctx = await resolveAimsWriteContext(
      { user: { id: coverUserId } } as any,
      classAssignmentId,
      "T1" as any,
    );

    expect("teacher" in ctx).toBe(true);
    if ("teacher" in ctx) {
      expect(ctx.teacher.id).toBe(coverId);
      expect(ctx.classAssignment.id).toBe(classAssignmentId);
    }
  });

  it("still resolves the class for the owner", async () => {
    const ctx = await resolveAimsWriteContext(
      { user: { id: ownerUserId } } as any,
      classAssignmentId,
      "T1" as any,
    );

    expect("teacher" in ctx).toBe(true);
    if ("teacher" in ctx) expect(ctx.teacher.id).toBe(ownerId);
  });

  it("rejects a teacher who is neither owner nor cover", async () => {
    const ctx = await resolveAimsWriteContext(
      { user: { id: outsiderUserId } } as any,
      classAssignmentId,
      "T1" as any,
    );

    expect("error" in ctx).toBe(true);
    if ("error" in ctx) expect(ctx.error.status).toBe(403);
  });
});
