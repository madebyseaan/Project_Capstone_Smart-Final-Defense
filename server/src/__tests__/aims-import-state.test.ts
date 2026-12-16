/**
 * aims-import-state.test.ts — FIX-08 regression: the ledger is the source of
 * truth for "already imported", not `AimsScore.importedAt`.
 *
 * Reported bug: import AIMS scores → remove them (column removal / grade row
 * deletion / clear a cell / bulk clear) → re-fetching and importing does not
 * bring them back because the staging stamp survived while the ledger item
 * was gone.
 *
 * Each test re-fetches GET /grades/aims-scores (derived importedAt) and
 * re-imports through importAimsScoresToGrades, then asserts the score returns
 * exactly once and carries `isAims: true` + `assessmentId`.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import { Router } from "express";
import request from "supertest";
import type { Term } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { importAimsScoresToGrades } from "../lib/aimsImport";
import registerAims from "../routes/grades-sub/aims";
import { signAccessToken } from "../lib/tokens";
import { syncCache } from "../lib/syncCache";

const TS = Date.now();
const SY = "2099-2100";
const COURSE_ID = `fix08-course-${TS}`;
const TERM: Term = "T1";

let uid = "";
let tid = "";
let sid = "";
let subId = "";
let caId = "";
let stId = "";
let token = "";
const createdStudentIds: string[] = [];

const app = (() => {
  const instance = express();
  instance.use(express.json());
  const router = Router();
  registerAims(router);
  instance.use("/api/grades", router);
  return instance;
})();

async function getAimsPayload() {
  const res = await request(app)
    .get(`/api/grades/aims-scores/${caId}?term=${TERM}`)
    .set("Authorization", `Bearer ${token}`);
  expect(res.status).toBe(200);
  return res.body;
}

function payloadScore(payload: any, assessmentId: string) {
  for (const row of payload.rows ?? []) {
    const found = (row.scores ?? []).find((s: any) => s.assessmentId === assessmentId);
    if (found) return found;
  }
  return undefined;
}

function importNow() {
  return importAimsScoresToGrades({
    classAssignmentId: caId,
    term: TERM,
    teacherId: tid,
    teacherUserId: uid,
  });
}

async function seedStaging(assessmentId: string, category: "WW" | "PT" = "WW", points = 71) {
  return prisma.aimsScore.create({
    data: {
      classAssignmentId: caId,
      studentId: stId,
      term: TERM,
      assessmentId,
      assessmentTitle: `FIX08 ${assessmentId}`,
      type: "QUIZ",
      category,
      score: points,
      pointsEarned: points,
      maxPoints: 100,
      attemptNumber: 1,
      gradedAt: new Date("2026-09-15"),
    },
  });
}

function getGrade() {
  return prisma.grade.findUnique({
    where: {
      studentId_classAssignmentId_term: { studentId: stId, classAssignmentId: caId, term: TERM },
    },
  });
}

async function cleanupAssignmentState(assessmentId?: string) {
  await prisma.gradeSnapshot.deleteMany({ where: { classAssignmentId: caId } });
  await prisma.grade.deleteMany({ where: { classAssignmentId: caId } });
  await prisma.aimsScore.deleteMany({
    where: assessmentId ? { classAssignmentId: caId, assessmentId } : { classAssignmentId: caId },
  });
}

describe("FIX-08 AIMS score integrity — re-fetch + re-import after removal", () => {
  beforeAll(async () => {
    const u = await prisma.user.create({
      data: {
        username: `fix08-${TS}`,
        password: "x",
        role: "TEACHER",
        firstName: "F",
        lastName: "8",
      },
    });
    uid = u.id;
    token = signAccessToken({ id: u.id, username: u.username, role: "TEACHER" });

    const t = await prisma.teacher.create({ data: { userId: uid, employeeId: `FIX08-${TS}` } });
    tid = t.id;

    const s = await prisma.section.create({
      data: { name: `FIX08-SEC-${TS}`, gradeLevel: "GRADE_7", schoolYear: SY },
    });
    sid = s.id;

    const sub = await prisma.subject.create({
      data: { code: `FIX08-${TS}`, name: "FIX08 Subject" },
    });
    subId = sub.id;

    const ca = await prisma.classAssignment.create({
      data: {
        teacherId: tid,
        subjectId: subId,
        sectionId: sid,
        schoolYear: SY,
        aimsCourseId: COURSE_ID,
        isActive: true,
      },
    });
    caId = ca.id;

    const st = await prisma.student.create({
      data: { lrn: `FIX08-LRN-${TS}`, firstName: "Fix", lastName: "Learner" },
    });
    stId = st.id;
    createdStudentIds.push(stId);

    await prisma.enrollment.create({
      data: { studentId: stId, sectionId: sid, schoolYear: SY, status: "ENROLLED" },
    });

    // Prime the AIMS metadata cache so GET /aims-scores never calls the
    // external AIMS API from a test.
    syncCache.set(
      `aims:course:${COURSE_ID}`,
      {
        id: COURSE_ID,
        name: "FIX08 Course",
        code: `F8-${TS}`,
        subject: "FIX08 Subject",
        gradeLevel: "Grade 7",
        sectionName: `FIX08-SEC-${TS}`,
        schoolYear: SY,
      },
      3600_000,
    );
    syncCache.set(`aims:weights:${COURSE_ID}`, { ww: 30, pt: 70 }, 3600_000);
  });

  afterAll(async () => {
    await prisma.gradeSnapshot.deleteMany({ where: { classAssignmentId: caId } }).catch(() => {});
    await prisma.grade.deleteMany({ where: { classAssignmentId: caId } }).catch(() => {});
    await prisma.aimsScore.deleteMany({ where: { classAssignmentId: caId } }).catch(() => {});
    await prisma.enrollment.deleteMany({ where: { sectionId: sid, schoolYear: SY } }).catch(() => {});
    await prisma.classAssignment.deleteMany({ where: { id: caId } }).catch(() => {});
    await prisma.student.deleteMany({ where: { id: { in: createdStudentIds } } }).catch(() => {});
    await prisma.subject.deleteMany({ where: { id: subId } }).catch(() => {});
    await prisma.section.deleteMany({ where: { id: sid } }).catch(() => {});
    await prisma.teacher.deleteMany({ where: { id: tid } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: uid } }).catch(() => {});
    syncCache.invalidate(`aims:course:${COURSE_ID}`);
    syncCache.invalidate(`aims:weights:${COURSE_ID}`);
  });

  it("path A — removing the last WW column is re-imported once with AIMS provenance", async () => {
    const assessmentId = `FIX08:pathA:${TS}`;
    await cleanupAssignmentState();
    await seedStaging(assessmentId, "WW", 71);

    const first = await importNow();
    expect(first.savedCount).toBe(1);

    let payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeTruthy();

    let grade = await getGrade();
    const ww = (grade!.writtenWorkScores as any[]) ?? [];
    expect(ww.find((i) => i.assessmentId === assessmentId)).toMatchObject({
      isAims: true,
      assessmentId,
      score: 71,
    });

    // Column trash icon: last ledger column deleted; staging stamp survives.
    await prisma.grade.update({
      where: { id: grade!.id },
      data: { writtenWorkScores: ww.slice(0, Math.max(0, ww.length - 1)) },
    });
    expect(
      (await prisma.aimsScore.findFirst({ where: { classAssignmentId: caId, assessmentId } }))!.importedAt,
    ).not.toBeNull();

    payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeNull();
    expect(payload.pendingAssessmentCount).toBe(1);

    const second = await importNow();
    expect(second.savedCount).toBe(1);

    payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeTruthy();
    expect(payload.pendingAssessmentCount).toBe(0);

    grade = await getGrade();
    const restored = ((grade!.writtenWorkScores as any[]) ?? []).filter(
      (i) => i.assessmentId === assessmentId,
    );
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ isAims: true, assessmentId, score: 71 });

    await cleanupAssignmentState(assessmentId);
  });

  it("path B — deleting a learner's grade row is re-imported once with AIMS provenance", async () => {
    const assessmentId = `FIX08:pathB:${TS}`;
    await cleanupAssignmentState();
    await seedStaging(assessmentId, "WW", 64);

    const first = await importNow();
    expect(first.savedCount).toBe(1);

    let payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeTruthy();

    const grade = await getGrade();
    expect(grade).not.toBeNull();
    await prisma.grade.delete({ where: { id: grade!.id } });
    expect(await getGrade()).toBeNull();

    payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeNull();
    expect(payload.pendingAssessmentCount).toBe(1);

    const second = await importNow();
    expect(second.savedCount).toBe(1);

    payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeTruthy();
    expect(payload.pendingAssessmentCount).toBe(0);

    const recreated = await getGrade();
    expect(recreated).not.toBeNull();
    const restored = ((recreated!.writtenWorkScores as any[]) ?? []).filter(
      (i) => i.assessmentId === assessmentId,
    );
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ isAims: true, assessmentId, score: 64 });

    await cleanupAssignmentState(assessmentId);
  });

  it("path C — clearing a single cell to 0 re-imports the AIMS value once, in place", async () => {
    const assessmentId = `FIX08:pathC:${TS}`;
    await cleanupAssignmentState();
    await seedStaging(assessmentId, "WW", 82);

    const first = await importNow();
    expect(first.savedCount).toBe(1);

    const grade = await getGrade();
    const ww = (grade!.writtenWorkScores as any[]) ?? [];
    const widthBefore = ww.length;
    expect(ww.filter((i) => i.assessmentId === assessmentId)).toHaveLength(1);

    // Single-cell clear: score becomes 0 but slot metadata survives (matches
    // applyScoreEditToGrade spreading the existing item).
    await prisma.grade.update({
      where: { id: grade!.id },
      data: {
        writtenWorkScores: ww.map((i) =>
          i.assessmentId === assessmentId ? { ...i, score: 0, status: undefined } : i,
        ),
      },
    });
    expect(
      (await prisma.aimsScore.findFirst({ where: { classAssignmentId: caId, assessmentId } }))!.importedAt,
    ).not.toBeNull();

    let payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeNull();
    expect(payload.pendingAssessmentCount).toBe(1);

    const second = await importNow();
    expect(second.savedCount).toBe(1);

    payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeTruthy();
    expect(payload.pendingAssessmentCount).toBe(0);

    const refreshed = await getGrade();
    const wwAfter = (refreshed!.writtenWorkScores as any[]) ?? [];
    expect(wwAfter).toHaveLength(widthBefore);
    const restored = wwAfter.filter((i) => i.assessmentId === assessmentId);
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ isAims: true, assessmentId, score: 82 });

    await cleanupAssignmentState(assessmentId);
  });

  it("bulk clear scores — stamp + snapshots reset, re-import restores the score once", async () => {
    const assessmentId = `FIX08:bulk:${TS}`;
    await cleanupAssignmentState();
    await seedStaging(assessmentId, "WW", 77);

    const first = await importNow();
    expect(first.savedCount).toBe(1);
    let payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeTruthy();

    // POST /grades/clear-scores effect: delete all grades for the term and
    // reset importedAt + provenance snapshots on the staging rows.
    await prisma.grade.deleteMany({ where: { classAssignmentId: caId, term: TERM } });
    await prisma.aimsScore.updateMany({
      where: { classAssignmentId: caId, term: TERM },
      data: {
        importedAt: null,
        importedPointsEarned: null,
        importedMaxPoints: null,
        importedAttemptNumber: null,
        importedTerm: null,
      },
    });
    expect(
      (await prisma.aimsScore.findFirst({ where: { classAssignmentId: caId, assessmentId } }))!.importedAt,
    ).toBeNull();

    payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeNull();
    expect(payload.pendingAssessmentCount).toBe(1);

    const second = await importNow();
    expect(second.savedCount).toBe(1);

    payload = await getAimsPayload();
    expect(payloadScore(payload, assessmentId)?.importedAt).toBeTruthy();
    expect(payload.pendingAssessmentCount).toBe(0);

    const refreshed = await getGrade();
    expect(refreshed).not.toBeNull();
    const restored = ((refreshed!.writtenWorkScores as any[]) ?? []).filter(
      (i) => i.assessmentId === assessmentId,
    );
    expect(restored).toHaveLength(1);
    expect(restored[0]).toMatchObject({ isAims: true, assessmentId, score: 77 });

    await cleanupAssignmentState(assessmentId);
  });

  it("over capacity — caps WW at 5, reports the 2 that did not fit, never stamps them", async () => {
    await cleanupAssignmentState();
    const ids = Array.from({ length: 7 }, (_, i) => `FIX08:cap${i + 1}:${TS}`);
    for (let i = 0; i < ids.length; i++) {
      await prisma.aimsScore.create({
        data: {
          classAssignmentId: caId,
          studentId: stId,
          term: TERM,
          assessmentId: ids[i],
          assessmentTitle: `Cap WW ${i + 1}`,
          type: "QUIZ",
          category: "WW",
          score: 70 + i,
          pointsEarned: 70 + i,
          maxPoints: 100,
          attemptNumber: 1,
          gradedAt: new Date(Date.UTC(2026, 8, 1 + i)),
        },
      });
    }

    const first = await importNow();
    expect(first.savedCount).toBe(1);
    expect(first.overCapacity.ww).toBe(2);
    expect(first.overCapacity.assessmentIds).toEqual([ids[5], ids[6]]);
    expect(first.importedAssessments).toHaveLength(5);
    expect(first.importedAssessments).not.toContain(ids[5]);
    expect(first.importedAssessments).not.toContain(ids[6]);

    const grade = await getGrade();
    const ww = (grade!.writtenWorkScores as any[]) ?? [];
    expect(ww).toHaveLength(5);
    expect(ww.map((i) => i.assessmentId)).toEqual(ids.slice(0, 5));
    expect(ww.every((i) => i.isAims === true)).toBe(true);

    const staging = await prisma.aimsScore.findMany({
      where: { classAssignmentId: caId, term: TERM },
      orderBy: { assessmentId: "asc" },
    });
    for (const row of staging) {
      const idx = ids.indexOf(row.assessmentId);
      if (idx < 5) expect(row.importedAt).not.toBeNull();
      else expect(row.importedAt).toBeNull();
    }

    const payload = await getAimsPayload();
    expect(payload.overCapacityAssessmentIds).toEqual([ids[5], ids[6]]);
    expect(payload.pendingAssessmentCount).toBe(2);

    // Free the last column: the earliest missing item (cap5) refills the
    // freed slot; the two over-cap items still do not fit and stay unstamped.
    await prisma.grade.update({
      where: { id: grade!.id },
      data: { writtenWorkScores: ww.slice(0, 4) },
    });
    const second = await importNow();
    expect(second.overCapacity.ww).toBe(2);
    expect(second.overCapacity.assessmentIds).toEqual([ids[5], ids[6]]);
    expect(second.importedAssessments).toContain(ids[4]);
    const after = await getGrade();
    const wwAfter = (after!.writtenWorkScores as any[]) ?? [];
    expect(wwAfter).toHaveLength(5);
    expect(wwAfter[4]).toMatchObject({ isAims: true, assessmentId: ids[4] });
    const cap6Row = await prisma.aimsScore.findFirst({
      where: { classAssignmentId: caId, assessmentId: ids[6] },
    });
    expect(cap6Row!.importedAt).toBeNull();

    await cleanupAssignmentState();
  });
});
