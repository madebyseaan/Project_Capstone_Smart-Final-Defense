/**
 * advisory-workload.test.ts — one ADVISORY_ROLE row per section + school year.
 *
 * Regression gate for the hand-over bug: adding the new adviser must replace
 * the outgoing adviser's row, and clearing the adviser must remove it.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkloadType } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { syncAdvisoryWorkloadEntry } from "../lib/workload";

const YEAR = "2098-2099";
const SUFFIX = Date.now();

let sectionId = "";
let teacherAId = "";
let teacherBId = "";
let userAId = "";
let userBId = "";

async function createTeacher(label: string) {
  const user = await prisma.user.create({
    data: { username: `t-advisory-${label}-${SUFFIX}`, password: "hashed", role: "TEACHER", status: "ACTIVE" },
  });
  const teacher = await prisma.teacher.create({
    data: { userId: user.id, employeeId: `EMP-ADV-${label}-${SUFFIX}` },
  });
  return { userId: user.id, teacherId: teacher.id };
}

async function advisoryRows() {
  return prisma.workloadEntry.findMany({
    where: { sectionId, schoolYear: YEAR, type: WorkloadType.ADVISORY_ROLE },
    select: { teacherId: true, minutes: true },
  });
}

beforeAll(async () => {
  await prisma.schoolYear.upsert({
    where: { label: YEAR },
    update: {},
    create: { label: YEAR, status: "ACTIVE" },
  });

  const section = await prisma.section.create({
    data: { name: `ADV-SEC-${SUFFIX}`, gradeLevel: "GRADE_7", schoolYear: YEAR, status: "ACTIVE" },
  });
  sectionId = section.id;

  const a = await createTeacher("A");
  const b = await createTeacher("B");
  userAId = a.userId;
  userBId = b.userId;
  teacherAId = a.teacherId;
  teacherBId = b.teacherId;
});

afterAll(async () => {
  await prisma.workloadEntry.deleteMany({ where: { sectionId } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  await prisma.schoolYear.deleteMany({ where: { label: YEAR } }).catch(() => {});
  await prisma.teacher.deleteMany({ where: { id: { in: [teacherAId, teacherBId].filter(Boolean) } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId].filter(Boolean) } } }).catch(() => {});
});

describe("advisory workload reconciliation", () => {
  it("creates one row for the first adviser", async () => {
    await syncAdvisoryWorkloadEntry({ teacherId: teacherAId, sectionId, schoolYear: YEAR });
    const rows = await advisoryRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].teacherId).toBe(teacherAId);
  });

  it("replaces the outgoing adviser's row on hand-over", async () => {
    await syncAdvisoryWorkloadEntry({ teacherId: teacherBId, sectionId, schoolYear: YEAR });
    const rows = await advisoryRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].teacherId).toBe(teacherBId);
  });

  it("clears the row when the section has no adviser", async () => {
    await syncAdvisoryWorkloadEntry({ teacherId: null, sectionId, schoolYear: YEAR });
    expect(await advisoryRows()).toHaveLength(0);
  });
});
