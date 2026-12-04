/**
 * audit-coverage.test.ts — Proves the high-value mutations now write an audit
 * row. Real routes, real test DB, no live server.
 *
 * Covered: class-assignment create/archive, transmutation row update, subject
 * weight update/clear/bulk, enrollment status, logout-all.
 *
 * Not automated here: transmutation row add/delete (the full-table validation
 * makes add/delete multi-step fixtures) and SF1/SF5 exports (heavy workbook
 * generation). Those are manual gate items; the audit calls are in the routes.
 */
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EnrollmentStatus, GradeLevel } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import { Router } from "express";
import registerRegistrarMainRoutes from "../routes/registrar/main";
import adminRouter from "../routes/admin";
import authRouter from "../routes/auth";

const SUFFIX = `AUDIT-COVER-${Date.now()}`;
const ADMIN_USERNAME = `${SUFFIX}-admin`;
const REGISTRAR_USERNAME = `${SUFFIX}-registrar`;
const TEACHER_USERNAME = `${SUFFIX}-teacher`;

let app: express.Express;
let adminToken = "";
let registrarToken = "";
let adminId = "";
let registrarId = "";
let teacherUserId = "";
let teacherId = "";
let subjectId = "";
let subject2Id = "";
let sectionId = "";
let assignmentId = "";
let studentId = "";
let enrollmentId = "";
let transmutationId = "";
let transmutationOriginal = 0;

const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` });

async function createUser(username: string, role: "ADMIN" | "REGISTRAR" | "TEACHER", first: string, last: string) {
  const user = await prisma.user.create({
    data: { username, password: "not-used", role, status: "ACTIVE", firstName: first, lastName: last },
    select: { id: true, username: true, role: true },
  });
  return { user, token: signAccessToken({ id: user.id, username: user.username, role: user.role }) };
}

beforeAll(async () => {
  app = express();
  app.use(express.json());
  app.use("/admin", adminRouter);
  const registrarRouter = Router();
  registerRegistrarMainRoutes(registrarRouter);
  app.use("/registrar", registrarRouter);
  app.use("/auth", authRouter);

  const admin = await createUser(ADMIN_USERNAME, "ADMIN", "Coverage", "Admin");
  const registrar = await createUser(REGISTRAR_USERNAME, "REGISTRAR", "Coverage", "Registrar");
  const teacher = await createUser(TEACHER_USERNAME, "TEACHER", "Coverage", "Teacher");
  adminId = admin.user.id;
  adminToken = admin.token;
  registrarId = registrar.user.id;
  registrarToken = registrar.token;
  teacherUserId = teacher.user.id;

  const teacherProfile = await prisma.teacher.create({
    data: { userId: teacherUserId, employeeId: `${SUFFIX}-emp` },
    select: { id: true },
  });
  teacherId = teacherProfile.id;

  const [subject, subject2, section] = await Promise.all([
    prisma.subject.create({
      data: { code: `${SUFFIX}-SUBJ`, name: `${SUFFIX} Subject` },
      select: { id: true },
    }),
    prisma.subject.create({
      data: { code: `${SUFFIX}-SUBJ2`, name: `${SUFFIX} Subject 2` },
      select: { id: true },
    }),
    prisma.section.create({
      data: { name: `${SUFFIX}-SECTION`, gradeLevel: GradeLevel.GRADE_7, schoolYear: "2088-2089" },
      select: { id: true },
    }),
  ]);
  subjectId = subject.id;
  subject2Id = subject2.id;
  sectionId = section.id;

  const student = await prisma.student.create({
    data: { lrn: `${SUFFIX}-LRN`, firstName: "Coverage", lastName: "Learner" },
    select: { id: true },
  });
  studentId = student.id;
  const enrollment = await prisma.enrollment.create({
    data: {
      studentId,
      sectionId,
      schoolYear: "2088-2089",
      status: EnrollmentStatus.ENROLLED,
    },
    select: { id: true },
  });
  enrollmentId = enrollment.id;
});

afterAll(async () => {
  if (transmutationId) {
    await prisma.transmutationEntry.update({
      where: { id: transmutationId },
      data: { transmutedGrade: transmutationOriginal },
    }).catch(() => undefined);
  }
  await prisma.auditLog.deleteMany({
    where: {
      OR: [
        { target: { contains: SUFFIX } },
        { targetId: { in: [assignmentId, subjectId, subject2Id, enrollmentId, transmutationId].filter(Boolean) } },
      ],
    },
  });
  await prisma.enrollment.deleteMany({ where: { id: enrollmentId } });
  await prisma.classAssignment.deleteMany({ where: { id: assignmentId } });
  await prisma.student.deleteMany({ where: { id: studentId } });
  await prisma.teacher.deleteMany({ where: { id: teacherId } });
  await prisma.section.deleteMany({ where: { id: sectionId } });
  await prisma.subject.deleteMany({ where: { id: { in: [subjectId, subject2Id] } } });
  await prisma.user.deleteMany({
    where: { id: { in: [adminId, registrarId, teacherUserId] } },
  });
});

describe("audit coverage — admin mutations", () => {
  it("audits class-assignment create and archive", async () => {
    const create = await request(app)
      .post("/admin/class-assignments")
      .set(authHeader(adminToken))
      .send({ teacherId, subjectId, sectionId, schoolYear: "2088-2089" });
    expect(create.status).toBe(201);
    assignmentId = create.body.id;
    expect(assignmentId).toBeTruthy();

    const createdLog = await prisma.auditLog.findFirst({
      where: { targetId: assignmentId, action: "CREATE", targetType: "ClassAssignment" },
    });
    expect(createdLog).toBeTruthy();
    expect(createdLog?.userName).toBe("Coverage Admin");

    const archive = await request(app)
      .delete(`/admin/class-assignments/${assignmentId}`)
      .set(authHeader(adminToken));
    expect(archive.status).toBe(200);

    const archivedLog = await prisma.auditLog.findFirst({
      where: { targetId: assignmentId, action: "DELETE", targetType: "ClassAssignment" },
    });
    expect(archivedLog).toBeTruthy();
    expect(archivedLog?.details).toContain(`${SUFFIX} Subject`);
  });

  it("audits a transmutation row update with before/after", async () => {
    const row = await prisma.transmutationEntry.findFirst({ orderBy: { minGrade: "asc" } });
    expect(row).toBeTruthy();
    if (!row) return;
    transmutationId = row.id;
    transmutationOriginal = row.transmutedGrade;
    const nextGrade = row.transmutedGrade >= 99 ? 98 : row.transmutedGrade + 1;

    const res = await request(app)
      .put(`/admin/transmutation-table/${row.id}`)
      .set(authHeader(adminToken))
      .send({
        minGrade: row.minGrade,
        maxGrade: row.maxGrade,
        transmutedGrade: nextGrade,
      });
    expect(res.status).toBe(200);

    const log = await prisma.auditLog.findFirst({
      where: { targetId: row.id, action: "UPDATE", targetType: "Config" },
      orderBy: { createdAt: "desc" },
    });
    expect(log).toBeTruthy();
    expect(log?.details).toContain("Updated transmutation row");
    expect(log?.metadata).toBeTruthy();
  });

  it("audits subject weight update, clear and bulk", async () => {
    const update = await request(app)
      .put(`/admin/subject-weights/${subjectId}`)
      .set(authHeader(adminToken))
      .send({ writtenWorkWeight: 20, perfTaskWeight: 50, quarterlyAssessWeight: 30 });
    expect(update.status).toBe(200);
    expect(
      await prisma.auditLog.findFirst({
        where: { targetId: subjectId, targetType: "Config", details: { contains: "Updated subject weights" } },
      }),
    ).toBeTruthy();

    const clear = await request(app)
      .delete(`/admin/subject-weights/${subjectId}`)
      .set(authHeader(adminToken));
    expect(clear.status).toBe(200);
    expect(
      await prisma.auditLog.findFirst({
        where: { targetId: subjectId, targetType: "Config", details: { contains: "Cleared subject weight" } },
      }),
    ).toBeTruthy();

    const bulk = await request(app)
      .post("/admin/subject-weights/bulk")
      .set(authHeader(adminToken))
      .send({
        updates: [
          { subjectId, writtenWorkWeight: 20, perfTaskWeight: 50, quarterlyAssessWeight: 30 },
          { subjectId: subject2Id, writtenWorkWeight: 30, perfTaskWeight: 40, quarterlyAssessWeight: 30 },
        ],
      });
    expect(bulk.status).toBe(200);
    expect(
      await prisma.auditLog.findFirst({
        where: { targetType: "Config", target: { contains: "Subject weights bulk update" } },
      }),
    ).toBeTruthy();
  });
});

describe("audit coverage — registrar/auth mutations", () => {
  it("audits an enrollment status change with the previous status", async () => {
    const res = await request(app)
      .put(`/registrar/enrollment/${enrollmentId}/status`)
      .set(authHeader(registrarToken))
      .send({ status: "DROPPED" });
    expect(res.status).toBe(200);

    const log = await prisma.auditLog.findFirst({
      where: { targetId: enrollmentId, targetType: "Enrollment", action: "UPDATE" },
    });
    expect(log).toBeTruthy();
    expect(log?.details).toContain("from ENROLLED to DROPPED");
  });

  it("audits logout-all", async () => {
    const res = await request(app)
      .post("/auth/logout-all")
      .set(authHeader(registrarToken))
      .send({});
    expect(res.status).toBe(200);

    const log = await prisma.auditLog.findFirst({
      where: { action: "LOGOUT", targetType: "Auth", target: { contains: REGISTRAR_USERNAME } },
    });
    expect(log).toBeTruthy();
    expect(log?.details).toContain("Revoked");
  });
});
