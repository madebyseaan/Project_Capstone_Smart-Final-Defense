/**
 * enrollment-exit-reason.test.ts — FIX-05a: registrar-recorded exit.
 *
 * Locks the contract of PUT /registrar/enrollment/:enrollmentId/status:
 *   - DECEASED is a REASON on a DROPPED enrollment, never a status;
 *   - exitReason + exitEffectiveDate travel together and only with DROPPED;
 *   - dropOutDate mirrors the effective date; audit carries both values;
 *   - a recorded exit cannot be reverted to ENROLLED/TRANSFERRED (409);
 *   - a normal status change is unchanged;
 *   - registrar-only.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import registrarRoutes from "../routes/registrar";

const YEAR = "2091-2092";
const LRN_PREFIX = "LRN-EXIT05A-";
const EXIT_DATE = "2026-11-20";

const app = express();
app.use(express.json());
app.use("/api/registrar", registrarRoutes);

let registrarToken = "";
let teacherToken = "";
let adminToken = "";
let sectionId = "";
const createdEnrollmentIds: string[] = [];
const userIds: string[] = [];

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function makeEnrollment(suffix: string, status: "ENROLLED" | "DROPPED" | "TRANSFERRED" = "ENROLLED") {
  const stamp = Date.now();
  const student = await prisma.student.create({
    data: { lrn: `${LRN_PREFIX}${suffix}-${stamp}`, firstName: suffix, lastName: "Learner" },
  });
  const enrollment = await prisma.enrollment.create({
    data: { studentId: student.id, sectionId, schoolYear: YEAR, status },
  });
  createdEnrollmentIds.push(enrollment.id);
  return enrollment.id;
}

beforeAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: LRN_PREFIX } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });

  const stamp = Date.now();
  const registrar = await prisma.user.create({
    data: {
      username: `reg-exit05a-${stamp}`,
      password: "hashed",
      role: "REGISTRAR",
      status: "ACTIVE",
      firstName: "Reg",
      lastName: "Exit",
    },
  });
  const teacher = await prisma.user.create({
    data: {
      username: `teacher-exit05a-${stamp}`,
      password: "hashed",
      role: "TEACHER",
      status: "ACTIVE",
    },
  });
  const admin = await prisma.user.create({
    data: {
      username: `admin-exit05a-${stamp}`,
      password: "hashed",
      role: "ADMIN",
      status: "ACTIVE",
    },
  });
  userIds.push(registrar.id, teacher.id, admin.id);
  registrarToken = signAccessToken({ id: registrar.id, username: registrar.username, role: "REGISTRAR" });
  teacherToken = signAccessToken({ id: teacher.id, username: teacher.username, role: "TEACHER" });
  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });

  const section = await prisma.section.create({
    data: {
      name: `Exit Section ${stamp}`,
      schoolYear: YEAR,
      gradeLevel: "GRADE_7",
      status: "ACTIVE",
    },
  });
  sectionId = section.id;
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { targetId: { in: createdEnrollmentIds } } });
  await prisma.student.deleteMany({ where: { lrn: { startsWith: LRN_PREFIX } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("PUT /registrar/enrollment/:enrollmentId/status — recorded exit", () => {
  it("records a DECEASED exit: DROPPED, dropOutDate, exit fields, audit", async () => {
    const enrollmentId = await makeEnrollment("RECORD");

    const res = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "DROPPED", exitReason: "DECEASED", exitEffectiveDate: EXIT_DATE });

    expect(res.status).toBe(200);
    expect(res.body.enrollment.status).toBe("DROPPED");
    expect(String(res.body.enrollment.dropOutDate)).toContain(EXIT_DATE);
    expect(res.body.enrollment.exitReason).toBe("DECEASED");
    expect(String(res.body.enrollment.exitEffectiveDate)).toContain(EXIT_DATE);

    const stored = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(stored?.status).toBe("DROPPED");
    expect(stored?.exitReason).toBe("DECEASED");
    expect(stored?.exitEffectiveDate?.toISOString().slice(0, 10)).toBe(EXIT_DATE);
    expect(stored?.dropOutDate?.toISOString().slice(0, 10)).toBe(EXIT_DATE);

    const audit = await prisma.auditLog.findFirst({
      where: { targetId: enrollmentId, targetType: "Enrollment" },
      orderBy: { createdAt: "desc" },
    });
    expect(audit).not.toBeNull();
    const metadata = audit?.metadata as Record<string, unknown> | null;
    expect(metadata?.exitReason).toBe("DECEASED");
    expect(metadata?.exitEffectiveDate).toBe(EXIT_DATE);
    expect(metadata?.newStatus).toBe("DROPPED");
    expect(metadata?.schoolYear).toBe(YEAR);
  });

  it("rejects an exit reason without an effective date (400)", async () => {
    const enrollmentId = await makeEnrollment("NO-DATE");

    const res = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "DROPPED", exitReason: "DECEASED" });

    expect(res.status).toBe(400);
    const stored = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(stored?.status).toBe("ENROLLED");
    expect(stored?.exitReason).toBeNull();
  });

  it("rejects an effective date without a reason (400)", async () => {
    const enrollmentId = await makeEnrollment("NO-REASON");

    const res = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "DROPPED", exitEffectiveDate: EXIT_DATE });

    expect(res.status).toBe(400);
    const stored = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(stored?.status).toBe("ENROLLED");
  });

  it("rejects an impossible calendar date (400)", async () => {
    const enrollmentId = await makeEnrollment("BAD-DATE");

    const res = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "DROPPED", exitReason: "DECEASED", exitEffectiveDate: "2026-02-30" });

    expect(res.status).toBe(400);
    const stored = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(stored?.status).toBe("ENROLLED");
    expect(stored?.exitReason).toBeNull();
  });

  it("rejects an exit reason with TRANSFERRED (400)", async () => {
    const enrollmentId = await makeEnrollment("TRANSFER");

    const res = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "TRANSFERRED", exitReason: "DECEASED", exitEffectiveDate: EXIT_DATE });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("EXIT_REASON_REQUIRES_DROPPED");
    const stored = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(stored?.status).toBe("ENROLLED");
    expect(stored?.exitReason).toBeNull();
  });

  it("refuses to reopen an exited enrollment to ENROLLED or TRANSFERRED (409)", async () => {
    const enrollmentId = await makeEnrollment("REOPEN");

    const recorded = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "DROPPED", exitReason: "DECEASED", exitEffectiveDate: EXIT_DATE });
    expect(recorded.status).toBe(200);

    for (const status of ["ENROLLED", "TRANSFERRED"] as const) {
      const res = await request(app)
        .put(`/api/registrar/enrollment/${enrollmentId}/status`)
        .set(auth(registrarToken))
        .send({ status });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe("EXIT_RECORDED");
    }

    const stored = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(stored?.status).toBe("DROPPED");
    expect(stored?.exitReason).toBe("DECEASED");
  });

  it("keeps a normal DROPPED change working with null exit fields", async () => {
    const enrollmentId = await makeEnrollment("NORMAL");

    const res = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "DROPPED" });

    expect(res.status).toBe(200);
    expect(res.body.enrollment.status).toBe("DROPPED");
    expect(res.body.enrollment.exitReason).toBeNull();
    expect(res.body.enrollment.exitEffectiveDate).toBeNull();

    // And a normal TRANSFERRED change on a non-exit row still works.
    const transferRes = await request(app)
      .put(`/api/registrar/enrollment/${enrollmentId}/status`)
      .set(auth(registrarToken))
      .send({ status: "TRANSFERRED" });
    expect(transferRes.status).toBe(200);
    expect(transferRes.body.enrollment.status).toBe("TRANSFERRED");
  });

  it("rejects teachers and admins (403)", async () => {
    const enrollmentId = await makeEnrollment("ROLE");
    const body = { status: "DROPPED", exitReason: "DECEASED", exitEffectiveDate: EXIT_DATE };

    for (const token of [teacherToken, adminToken]) {
      const res = await request(app)
        .put(`/api/registrar/enrollment/${enrollmentId}/status`)
        .set(auth(token))
        .send(body);
      expect(res.status).toBe(403);
    }

    const stored = await prisma.enrollment.findUnique({ where: { id: enrollmentId } });
    expect(stored?.status).toBe("ENROLLED");
  });

  it("returns 404 for an unknown enrollment", async () => {
    const res = await request(app)
      .put(`/api/registrar/enrollment/does-not-exist/status`)
      .set(auth(registrarToken))
      .send({ status: "DROPPED", exitReason: "DECEASED", exitEffectiveDate: EXIT_DATE });

    expect(res.status).toBe(404);
  });
});
