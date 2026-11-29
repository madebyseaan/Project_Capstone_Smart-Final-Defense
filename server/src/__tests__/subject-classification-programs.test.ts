/**
 * subject-classification-programs.test.ts — H2.
 * Program filter options come from data (subject programCodes + section
 * programs), not a fixed REGULAR/SPA/SPS/STE list.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import adminRoutes from "../routes/admin";

const SUFFIX = Date.now();
const NEW_PROGRAM = `STEM-ACADEMY-${SUFFIX}`;
const SECTION_PROGRAM = `SPA-${SUFFIX}`;
const app = express();
app.use(express.json());
app.use("/api/admin", adminRoutes);

let adminUserId = "";
let adminToken = "";
let subjectId = "";
let sectionId = "";

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: { username: `programs-admin-${SUFFIX}`, password: "hashed", role: "ADMIN", status: "ACTIVE" },
  });
  adminUserId = admin.id;
  adminToken = signAccessToken({ id: admin.id, username: admin.username, role: "ADMIN" });

  const subject = await prisma.subject.create({
    data: {
      code: `PROGRAMS-${SUFFIX}`,
      name: "Programs Endpoint Subject",
      type: "CORE",
      programCodes: ["STE", NEW_PROGRAM],
    },
  });
  subjectId = subject.id;

  const section = await prisma.section.create({
    data: {
      name: `PROGRAMS-${SUFFIX}`,
      gradeLevel: "GRADE_7",
      schoolYear: "2111-2112",
      program: SECTION_PROGRAM,
      status: "ACTIVE",
    },
  });
  sectionId = section.id;
});

afterAll(async () => {
  await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: adminUserId } }).catch(() => {});
});

describe("GET /admin/subject-classification/programs", () => {
  it("returns programs discovered in subjects and sections", async () => {
    const response = await request(app)
      .get("/api/admin/subject-classification/programs")
      .set({ Authorization: `Bearer ${adminToken}` });

    expect(response.status).toBe(200);
    const programs = response.body.programs as string[];
    expect(Array.isArray(programs)).toBe(true);

    // A brand-new program code appears without a code change, from both sources.
    expect(programs).toContain(NEW_PROGRAM);
    expect(programs).toContain(SECTION_PROGRAM);
    expect(programs).toContain("STE");

    // Distinct by construction.
    expect(new Set(programs).size).toBe(programs.length);

    // Not the old fixed four-item list.
    expect(programs).not.toEqual(["REGULAR", "SPA", "SPS", "STE"]);
  });

  it("requires an admin", async () => {
    const response = await request(app).get("/api/admin/subject-classification/programs");
    expect(response.status).toBe(401);
  });
});
