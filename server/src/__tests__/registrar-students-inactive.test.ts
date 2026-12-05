/**
 * registrar-students-inactive.test.ts — the SF9/SF10 picker opt-in.
 *
 * Locks the contract:
 *   - default GET /registrar/students stays ENROLLED-only (Student Records);
 *   - includeInactive=1 adds DROPPED/TRANSFERRED rows + dropout fields;
 *   - stats remain active-only so summaries never inflate;
 *   - non-registrar callers are rejected.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import registrarRoutes from "../routes/registrar";

const YEAR = "2090-2091";
const app = express();
app.use(express.json());
app.use("/api/registrar", registrarRoutes);

let token = "";
let teacherToken = "";
let sectionId = "";
let enrolledStudentId = "";
let droppedStudentId = "";
let registrarUserId = "";
let teacherUserId = "";

const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const suffix = Date.now();

  await prisma.student.deleteMany({ where: { lrn: { startsWith: "LRN-PICKER-" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });

  const registrar = await prisma.user.create({
    data: {
      username: `reg-picker-${suffix}`,
      password: "hashed",
      role: "REGISTRAR",
      status: "ACTIVE",
      firstName: "Reg",
      lastName: "Picker",
    },
  });
  registrarUserId = registrar.id;
  token = signAccessToken({ id: registrar.id, username: registrar.username, role: "REGISTRAR" });

  const teacher = await prisma.user.create({
    data: {
      username: `teacher-picker-${suffix}`,
      password: "hashed",
      role: "TEACHER",
      status: "ACTIVE",
    },
  });
  teacherUserId = teacher.id;
  teacherToken = signAccessToken({ id: teacher.id, username: teacher.username, role: "TEACHER" });

  const section = await prisma.section.create({
    data: { name: `Picker Section ${suffix}`, schoolYear: YEAR, gradeLevel: "GRADE_7", status: "ACTIVE" },
  });
  sectionId = section.id;

  const enrolled = await prisma.student.create({
    data: { lrn: `LRN-PICKER-ENROLLED-${suffix}`, firstName: "Enrolled", lastName: "Learner" },
  });
  enrolledStudentId = enrolled.id;

  const dropped = await prisma.student.create({
    data: { lrn: `LRN-PICKER-DROPPED-${suffix}`, firstName: "Dropped", lastName: "Learner" },
  });
  droppedStudentId = dropped.id;

  await prisma.enrollment.createMany({
    data: [
      { studentId: enrolledStudentId, sectionId, schoolYear: YEAR, status: "ENROLLED" },
      {
        studentId: droppedStudentId,
        sectionId,
        schoolYear: YEAR,
        status: "DROPPED",
        dropOutDate: new Date("2026-01-15T00:00:00.000Z"),
        dropOutReason: "Family relocation",
      },
    ],
  });
});

afterAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: "LRN-PICKER-" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });
  await prisma.user.deleteMany({ where: { id: { in: [registrarUserId, teacherUserId] } } });
});

describe("GET /registrar/students — inactive picker mode", () => {
  it("default response remains ENROLLED-only and stats stay active-only", async () => {
    const res = await request(app)
      .get("/api/registrar/students")
      .query({ schoolYear: YEAR, sectionId })
      .set(auth());

    expect(res.status).toBe(200);
    expect(res.body.students).toHaveLength(1);
    expect(res.body.students[0].id).toBe(enrolledStudentId);
    expect(res.body.students[0].status).toBe("ENROLLED");
    expect(res.body.stats.total).toBe(1);
    expect(res.body.statusCounts).toEqual({ enrolled: 1, dropped: 0, transferred: 0 });
  });

  it("includeInactive=1 adds the dropped learner and exposes dropout fields", async () => {
    const res = await request(app)
      .get("/api/registrar/students")
      .query({ schoolYear: YEAR, sectionId, includeInactive: 1 })
      .set(auth());

    expect(res.status).toBe(200);
    expect(res.body.students).toHaveLength(2);

    const dropped = res.body.students.find((s: any) => s.id === droppedStudentId);
    expect(dropped).toBeTruthy();
    expect(dropped.status).toBe("DROPPED");
    expect(dropped.dropOutReason).toBe("Family relocation");
    expect(dropped.dropOutDate).toBeTruthy();

    // Picker mode must not change the summary totals.
    expect(res.body.stats.total).toBe(1);
    expect(res.body.statusCounts).toEqual({ enrolled: 1, dropped: 1, transferred: 0 });
  });

  it("rejects non-registrar callers", async () => {
    const res = await request(app)
      .get("/api/registrar/students")
      .query({ schoolYear: YEAR, sectionId })
      .set({ Authorization: `Bearer ${teacherToken}` });

    expect(res.status).toBe(403);
  });
});
