/**
 * atlas-c3-filters.test.ts — C3 retired-subject filters and snapshots.
 *
 * Schedule sync, ATLAS class assignment snapshots, and admin manual assignment
 * guards. Runs only on the *_test DB.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { AtlasPublishedScheduleEntry } from "../schemas/atlasSchedule";
import { prisma } from "../lib/prisma";
import { logger } from "../lib/logger";
import { signAccessToken } from "../lib/tokens";
import { persistScheduleEntries } from "../lib/atlasScheduleSync";
import { ensureAtlasClassAssignment } from "../lib/atlasClassAssignmentSync";
import adminRoutes from "../routes/admin";

const YEAR = `C3-${Date.now()}`;
const SUFFIX = Date.now();
const app = express();
app.use(express.json());
app.use("/api/admin", adminRoutes);

const subjectIds: string[] = [];
const sectionIds: string[] = [];
const assignmentIds: string[] = [];
let adminUserId = "";
let teacherUserId = "";
let teacherId = "";
let teacherEmployeeId = "";
let adminToken = "";
let activeSubjectId = "";
let retiredSubjectId = "";

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: { username: `c3-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = admin.id;
  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });

  const teacherUser = await prisma.user.create({
    data: { username: `c3-teacher-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  teacherUserId = teacherUser.id;
  const teacher = await prisma.teacher.create({
    data: { userId: teacherUser.id, employeeId: `EMP-C3-${SUFFIX}` },
  });
  teacherId = teacher.id;
  teacherEmployeeId = teacher.employeeId;

  const active = await prisma.subject.create({
    data: {
      code: `C3-ACTIVE-${SUFFIX}`,
      name: "C3 Active Subject",
      type: "CORE",
      gradingProfileKey: "CORE_2026",
    },
  });
  activeSubjectId = active.id;
  subjectIds.push(active.id);

  const retired = await prisma.subject.create({
    data: {
      code: `C3-RETIRED-${SUFFIX}`,
      name: "C3 Retired Subject",
      type: "CORE",
      retiredAt: new Date(),
      retiredReason: "ATLAS_GRADE_REMOVED",
    },
  });
  retiredSubjectId = retired.id;
  subjectIds.push(retired.id);

  // persistScheduleEntries only writes for teachers with a current load.
  // This fixture is the teacher's schedulable ownership row; the tests below
  // exercise schedule filters, not the schedulability guard.
  const schedulableSection = await prisma.section.create({
    data: {
      name: `C3-SCHEDULABLE-${SUFFIX}`,
      gradeLevel: "GRADE_7",
      schoolYear: YEAR,
      status: "ACTIVE",
    },
  });
  sectionIds.push(schedulableSection.id);
  const schedulableAssignment = await prisma.classAssignment.create({
    data: {
      teacherId,
      subjectId: active.id,
      sectionId: schedulableSection.id,
      schoolYear: YEAR,
      isActive: true,
    },
  });
  assignmentIds.push(schedulableAssignment.id);
});

afterAll(async () => {
  await prisma.scheduleEntry.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } }).catch(() => {});
  await prisma.classAssignment.deleteMany({ where: { schoolYear: YEAR } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: { in: sectionIds } } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: { in: subjectIds } } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [adminUserId, teacherUserId] } } }).catch(() => {});
});

async function makeSection(name: string, gradeLevel: "GRADE_7" | "GRADE_8" = "GRADE_7") {
  const section = await prisma.section.create({
    data: { name: `C3-${name}-${SUFFIX}`, gradeLevel, schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionIds.push(section.id);
  return section;
}

function scheduleEntry(
  code: string,
  section: { id: string; name: string },
  epSectionId: number,
  gradeLevel: "GRADE_7" | "GRADE_8" = "GRADE_7",
): AtlasPublishedScheduleEntry {
  return {
    isPlaceholder: false,
    termIndex: 1,
    day: "MON",
    startTime: "08:00",
    endTime: "09:00",
    faculty: { employeeId: teacherEmployeeId, atlasId: 901, externalId: null, name: "C3 Teacher" },
    subject: { code, atlasId: 902, name: `ATLAS ${code}` },
    section: {
      externalId: epSectionId,
      atlasId: 903,
      name: section.name,
      gradeLevelName: gradeLevel === "GRADE_7" ? "Grade 7" : "Grade 8",
    },
    room: { atlasId: null, name: null, buildingName: null },
  } as unknown as AtlasPublishedScheduleEntry;
}

describe("C3 schedule filters and auto-created subjects", () => {
  it("skips retired subjects and logs the skipped schedule row", async () => {
    const section = await makeSection("SCHED-RETIRED");
    const epSectionId = 991001;
    const warnSpy = vi.spyOn(logger, "info").mockImplementation(() => {});

    const retiredCode = `C3SCHEDRETIRED${SUFFIX}`;
    const subjectByCode = new Map<string, { id: string; retiredAt: Date | null }>([
      [`${retiredCode}7`, { id: retiredSubjectId, retiredAt: new Date() }],
    ]);

    await persistScheduleEntries({
      schoolYearLabel: YEAR,
      terms: [{ termIndex: 1, entries: [scheduleEntry(retiredCode, section, epSectionId)] }],
      epSectionById: new Map([[epSectionId, { id: epSectionId, name: section.name, gradeLevel: { name: "Grade 7" } }]]),
      sectionByKey: new Map([[`${section.name.trim()}:GRADE_7`, { id: section.id }]]),
      subjectByCode,
      facultyIndex: {
        byAtlasId: new Map([[901, teacherId]]),
        byExternalId: new Map(),
        byEmployeeId: new Map([[teacherEmployeeId, teacherId]]),
      },
    });

    const schedules = await prisma.scheduleEntry.count({
      where: { schoolYear: YEAR, subjectId: retiredSubjectId },
    });
    expect(schedules).toBe(0);
    expect(
      warnSpy.mock.calls.some((call: unknown[]) => String(call[0]).includes("retired")),
    ).toBe(true);
    warnSpy.mockRestore();
  });

  it("auto-creates a schedule-only subject as INFERRED with review, not a profile", async () => {
    const section = await makeSection("SCHED-AUTO");
    const epSectionId = 991002;
    const autoCode = `C3AUTO${SUFFIX}`;
    const subjectByCode = new Map<string, { id: string; retiredAt: Date | null }>();

    await persistScheduleEntries({
      schoolYearLabel: YEAR,
      terms: [{ termIndex: 1, entries: [scheduleEntry(autoCode, section, epSectionId)] }],
      epSectionById: new Map([[epSectionId, { id: epSectionId, name: section.name, gradeLevel: { name: "Grade 7" } }]]),
      sectionByKey: new Map([[`${section.name.trim()}:GRADE_7`, { id: section.id }]]),
      subjectByCode,
      facultyIndex: {
        byAtlasId: new Map([[901, teacherId]]),
        byExternalId: new Map(),
        byEmployeeId: new Map([[teacherEmployeeId, teacherId]]),
      },
    });

    const created = await prisma.subject.findUnique({
      where: { code: `${autoCode}7` },
    });
    expect(created).toBeTruthy();
    subjectIds.push(created!.id);
    expect(created).toMatchObject({
      classificationSource: "INFERRED",
      needsReview: true,
      needsReviewReason: "MISSING_CLASSIFICATION",
      gradingProfileKey: null,
    });

    const schedule = await prisma.scheduleEntry.findFirst({
      where: { schoolYear: YEAR, subjectId: created!.id },
    });
    expect(schedule).toBeTruthy();
  });
});

describe("C3 class assignment snapshots", () => {
  it("snapshots new assignments and never overwrites an existing snapshot", async () => {
    const section = await makeSection("SNAPSHOT");

    const first = await ensureAtlasClassAssignment(prisma, {
      teacherId,
      subjectId: activeSubjectId,
      sectionId: section.id,
      schoolYear: YEAR,
      subjectRetiredAt: null,
      gradingProfileKey: "CORE_2026",
    });
    expect(first).toBe("upserted");

    let assignment = await prisma.classAssignment.findUnique({
      where: {
        teacherId_subjectId_sectionId_schoolYear: {
          teacherId,
          subjectId: activeSubjectId,
          sectionId: section.id,
          schoolYear: YEAR,
        },
      },
    });
    expect(assignment?.gradingProfileKey).toBe("CORE_2026");
    assignmentIds.push(assignment!.id);

    await ensureAtlasClassAssignment(prisma, {
      teacherId,
      subjectId: activeSubjectId,
      sectionId: section.id,
      schoolYear: YEAR,
      subjectRetiredAt: null,
      gradingProfileKey: "MAPEH_2026",
    });

    assignment = await prisma.classAssignment.findUnique({
      where: { id: assignment!.id },
    });
    expect(assignment?.gradingProfileKey).toBe("CORE_2026");
  });

  it("never creates an assignment for a retired subject", async () => {
    const section = await makeSection("RETIRED-ASSIGN");

    const result = await ensureAtlasClassAssignment(prisma, {
      teacherId,
      subjectId: retiredSubjectId,
      sectionId: section.id,
      schoolYear: YEAR,
      subjectRetiredAt: new Date(),
      gradingProfileKey: null,
    });
    expect(result).toBe("skipped-retired");

    const count = await prisma.classAssignment.count({
      where: { subjectId: retiredSubjectId, schoolYear: YEAR },
    });
    expect(count).toBe(0);
  });
});

describe("C3 admin class assignment guards", () => {
  it("excludes retired subjects from options and rejects them on create", async () => {
    const section = await makeSection("ADMIN");

    const options = await request(app)
      .get(`/api/admin/class-assignments/options?schoolYear=${YEAR}`)
      .set({ Authorization: `Bearer ${adminToken}` });

    expect(options.status).toBe(200);
    const optionIds = (options.body.subjects as Array<{ id: string }>).map((subject) => subject.id);
    expect(optionIds).not.toContain(retiredSubjectId);
    expect(optionIds).toContain(activeSubjectId);

    const rejected = await request(app)
      .post("/api/admin/class-assignments")
      .set({ Authorization: `Bearer ${adminToken}` })
      .send({
        teacherId,
        subjectId: retiredSubjectId,
        sectionId: section.id,
        schoolYear: YEAR,
      });

    expect(rejected.status).toBe(400);
    expect(String(rejected.body.message)).toMatch(/retired/i);
  });

  it("snapshots the subject profile on a manual assignment", async () => {
    const section = await makeSection("ADMIN-OK");

    const created = await request(app)
      .post("/api/admin/class-assignments")
      .set({ Authorization: `Bearer ${adminToken}` })
      .send({
        teacherId,
        subjectId: activeSubjectId,
        sectionId: section.id,
        schoolYear: YEAR,
      });

    expect(created.status).toBe(201);
    expect(created.body.gradingProfileKey).toBe("CORE_2026");
    assignmentIds.push(created.body.id);
  });
});
