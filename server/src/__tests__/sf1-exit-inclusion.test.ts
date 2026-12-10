/**
 * sf1-exit-inclusion.test.ts — FIX-05b: the deceased learner stays on SF1.
 *
 * Locks the contract of GET /registrar/forms/sf1/:sectionId:
 *   - ENROLLED learners are unchanged;
 *   - a DROPPED learner with exitReason (DECEASED) is included, with DRP;
 *   - a plain DROPPED learner (no exit reason) stays excluded;
 *   - TRANSFERRED stays excluded.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import registrarRoutes from "../routes/registrar";

const YEAR = "2092-2093";
const LRN_PREFIX = "LRN-SF1EXIT-";
const EXIT_DATE = "2026-11-20";

const app = express();
app.use(express.json());
app.use("/api/registrar", registrarRoutes);

let registrarToken = "";
let sectionId = "";
const userIds: string[] = [];

beforeAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: LRN_PREFIX } } });
  await prisma.section.deleteMany({ where: { name: { startsWith: "SF1 Exit Section " } } });

  const suffix = Date.now();
  const registrar = await prisma.user.create({
    data: {
      username: `reg-sf1exit-${suffix}`,
      password: "hashed",
      role: "REGISTRAR",
      status: "ACTIVE",
      firstName: "Reg",
      lastName: "Register",
    },
  });
  userIds.push(registrar.id);
  registrarToken = signAccessToken({ id: registrar.id, username: registrar.username, role: "REGISTRAR" });

  const section = await prisma.section.create({
    data: {
      name: `SF1 Exit Section ${suffix}`,
      schoolYear: YEAR,
      gradeLevel: "GRADE_7",
      status: "ACTIVE",
    },
  });
  sectionId = section.id;

  const makeStudent = (label: string, gender: "MALE" | "FEMALE") =>
    prisma.student.create({
      data: {
        lrn: `${LRN_PREFIX}${label}-${suffix}`,
        firstName: label,
        lastName: "Register",
        gender,
      },
    });

  const enrolled = await makeStudent("ENROLLED", "MALE");
  const deceased = await makeStudent("DECEASED", "FEMALE");
  const ordinary = await makeStudent("ORDINARY", "MALE");
  const transferred = await makeStudent("TRANSFERRED", "FEMALE");

  await prisma.enrollment.createMany({
    data: [
      { studentId: enrolled.id, sectionId, schoolYear: YEAR, status: "ENROLLED" },
      {
        studentId: deceased.id,
        sectionId,
        schoolYear: YEAR,
        status: "DROPPED",
        dropOutDate: new Date(`${EXIT_DATE}T00:00:00.000Z`),
        exitReason: "DECEASED",
        exitEffectiveDate: new Date(`${EXIT_DATE}T00:00:00.000Z`),
      },
      {
        studentId: ordinary.id,
        sectionId,
        schoolYear: YEAR,
        status: "DROPPED",
        dropOutDate: new Date("2026-10-01T00:00:00.000Z"),
        dropOutReason: "Family relocation",
      },
      {
        studentId: transferred.id,
        sectionId,
        schoolYear: YEAR,
        status: "TRANSFERRED",
        transferOutDate: new Date("2026-10-05T00:00:00.000Z"),
      },
    ],
  });
});

afterAll(async () => {
  await prisma.student.deleteMany({ where: { lrn: { startsWith: LRN_PREFIX } } });
  await prisma.section.deleteMany({ where: { id: sectionId } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe("GET /registrar/forms/sf1 — recorded exit inclusion", () => {
  it("keeps the deceased learner on the register with DRP and excludes plain dropouts", async () => {
    const res = await request(app)
      .get(`/api/registrar/forms/sf1/${sectionId}`)
      .query({ schoolYear: YEAR })
      .set({ Authorization: `Bearer ${registrarToken}` });

    expect(res.status).toBe(200);

    const students = res.body.students as Array<Record<string, unknown>>;
    const names = students.map((row) => row.firstName);

    expect(names).toContain("ENROLLED");
    expect(names).toContain("DECEASED");
    expect(names).not.toContain("ORDINARY");
    expect(names).not.toContain("TRANSFERRED");
    expect(students).toHaveLength(2);
    expect(res.body.summary.totalCount).toBe(2);

    const deceased = students.find((row) => row.firstName === "DECEASED");
    expect(deceased).toBeTruthy();
    expect(deceased?.enrollmentStatus).toBe("DROPPED");
    expect(deceased?.remarks).toContain("DRP");
    expect(deceased?.exitReason).toBe("DECEASED");
    expect(String(deceased?.exitEffectiveDate)).toContain(EXIT_DATE);

    const enrolled = students.find((row) => row.firstName === "ENROLLED");
    expect(enrolled).toBeTruthy();
    expect(enrolled?.enrollmentStatus).toBe("ENROLLED");
    expect(enrolled?.remarks).not.toContain("DRP");
    expect(enrolled?.exitReason).toBeNull();
    expect(enrolled?.exitEffectiveDate).toBeNull();
  });
});
