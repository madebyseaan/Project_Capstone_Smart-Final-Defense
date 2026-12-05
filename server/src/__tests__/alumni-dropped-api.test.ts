/**
 * alumni-dropped-api.test.ts — Dropped learners in the Former Students feed.
 *
 * Locks:
 *   - status=DROPPED returns only dropped rows;
 *   - dropout date/reason are exposed for the records vault;
 *   - the tested isStudentAlumni() predicate still excludes current learners
 *     and retained learners awaiting re-enrollment.
 *
 * EnrollPro + school-year resolver are mocked so the test is offline.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("../lib/schoolYearResolver", () => ({
  getActiveSchoolYearLabel: vi.fn(async () => "2092-2093"),
  getActiveSchoolYear: vi.fn(async () => null),
}));

vi.mock("../lib/enrollproClient", () => ({
  getAllIntegrationV1Sections: vi.fn(async () => []),
  getIntegrationV1LearnersPage: vi.fn(async () => ({
    data: [],
    meta: { total: 0, page: 1, limit: 200, totalPages: 0 },
  })),
  resolveEnrollProSchoolYear: vi.fn(async () => null),
  getEnrollProEosySF5: vi.fn(async () => null),
  getEnrollProEosySF6: vi.fn(async () => null),
  getAllIntegrationV1Learners: vi.fn(async () => []),
  getSmartStudentsFeed: vi.fn(async () => []),
}));

import express from "express";
import request from "supertest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import registrarRoutes from "../routes/registrar";

const YEAR = "2092-2093";
const app = express();
app.use(express.json());
app.use("/api/registrar", registrarRoutes);

let token = "";
let userId = "";
let sectionId = "";
let droppedLrn = "";
let transferredLrn = "";
let enrolledLrn = "";
let retainedLrn = "";

const auth = () => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  const suffix = Date.now();

  await prisma.student.deleteMany({ where: { lrn: { startsWith: "LRN-ALUMDROP-" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });

  const user = await prisma.user.create({
    data: {
      username: `reg-alumdrop-${suffix}`,
      password: "hashed",
      role: "REGISTRAR",
      status: "ACTIVE",
      firstName: "Reg",
      lastName: "Alumni",
    },
  });
  userId = user.id;
  token = signAccessToken({ id: user.id, username: user.username, role: "REGISTRAR" });

  const section = await prisma.section.create({
    data: { name: `Alumni Dropped ${suffix}`, schoolYear: YEAR, gradeLevel: "GRADE_8", status: "ACTIVE" },
  });
  sectionId = section.id;

  droppedLrn = `LRN-ALUMDROP-DROP-${suffix}`;
  transferredLrn = `LRN-ALUMDROP-TRANS-${suffix}`;
  enrolledLrn = `LRN-ALUMDROP-ENROLLED-${suffix}`;
  retainedLrn = `LRN-ALUMDROP-RETAINED-${suffix}`;

  const [dropped, transferred, enrolled, retained] = await Promise.all([
    prisma.student.create({ data: { lrn: droppedLrn, firstName: "Dropped", lastName: "Former" } }),
    prisma.student.create({ data: { lrn: transferredLrn, firstName: "Transferred", lastName: "Former" } }),
    prisma.student.create({ data: { lrn: enrolledLrn, firstName: "Current", lastName: "Learner" } }),
    prisma.student.create({ data: { lrn: retainedLrn, firstName: "Retained", lastName: "Learner" } }),
  ]);

  await prisma.enrollment.createMany({
    data: [
      {
        studentId: dropped.id,
        sectionId,
        schoolYear: YEAR,
        status: "DROPPED",
        dropOutDate: new Date("2026-02-01T00:00:00.000Z"),
        dropOutReason: "Health reasons",
      },
      { studentId: transferred.id, sectionId, schoolYear: YEAR, status: "TRANSFERRED" },
      { studentId: enrolled.id, sectionId, schoolYear: YEAR, status: "ENROLLED" },
      {
        studentId: retained.id,
        sectionId,
        schoolYear: "2088-2089",
        status: "ENROLLED",
        promotionStatus: "RETAINED",
      },
    ],
  });
});

afterAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: "LRN-ALUMDROP-" } } });
  await prisma.section.deleteMany({ where: { schoolYear: YEAR } });
  await prisma.user.deleteMany({ where: { id: userId } });
});

describe("GET /registrar/alumni — dropped learners", () => {
  it("returns dropped learners with dropout details", async () => {
    const res = await request(app)
      .get("/api/registrar/alumni")
      .query({ status: "DROPPED", limit: 50 })
      .set(auth());

    expect(res.status).toBe(200);
    const dropped = res.body.students.find((s: any) => s.lrn === droppedLrn);
    expect(dropped).toBeTruthy();
    expect(dropped.enrollmentStatus).toBe("DROPPED");
    expect(dropped.dropOutReason).toBe("Health reasons");
    expect(dropped.dropOutDate).toBeTruthy();
  });

  it("keeps current and retained-awaiting-reenrollment learners out of alumni", async () => {
    const res = await request(app)
      .get("/api/registrar/alumni")
      .query({ limit: 200 })
      .set(auth());

    expect(res.status).toBe(200);
    const lrns = res.body.students.map((s: any) => s.lrn);
    expect(lrns).toContain(droppedLrn);
    expect(lrns).toContain(transferredLrn);
    expect(lrns).not.toContain(enrolledLrn);
    expect(lrns).not.toContain(retainedLrn);
  });

  it("normalizes lowercase dropped filter", async () => {
    const res = await request(app)
      .get("/api/registrar/alumni")
      .query({ status: "dropped", limit: 50 })
      .set(auth());

    expect(res.status).toBe(200);
    expect(res.body.students.every((s: any) => s.enrollmentStatus === "DROPPED")).toBe(true);
  });
});
