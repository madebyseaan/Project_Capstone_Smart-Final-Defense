/**
 * adviser-inheritance-sf9.test.ts — an inherited advisory must not leak the
 * predecessor's name into the official school form.
 *
 * SF9 reads Section.adviser (the current adviser), never the hand-over
 * provenance fields. This gate locks that contract.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../lib/prisma";
import { composeSf9Section } from "../lib/sf9Composer";

const YEAR = "2097-2098";
const SUFFIX = Date.now();

let sectionId = "";
let currentUserId = "";
let currentTeacherId = "";
let previousUserId = "";
let previousTeacherId = "";
let studentId = "";
let enrollmentId = "";

async function createTeacher(label: string, firstName: string, lastName: string) {
  const user = await prisma.user.create({
    data: {
      username: `t-sf9-inherit-${label}-${SUFFIX}`,
      password: "hashed",
      role: "TEACHER",
      status: "ACTIVE",
      firstName,
      lastName,
    },
  });
  const teacher = await prisma.teacher.create({
    data: { userId: user.id, employeeId: `EMP-SF9-${label}-${SUFFIX}` },
  });
  return { userId: user.id, teacherId: teacher.id };
}

beforeAll(async () => {
  await prisma.schoolYear.upsert({
    where: { label: YEAR },
    update: {},
    create: { label: YEAR, status: "ACTIVE" },
  });

  const current = await createTeacher("CURRENT", "CLARISSE JOY", "BAUTISTA");
  const previous = await createTeacher("PREVIOUS", "NATHANIEL JOSE", "DE LEON");
  currentUserId = current.userId;
  currentTeacherId = current.teacherId;
  previousUserId = previous.userId;
  previousTeacherId = previous.teacherId;

  const section = await prisma.section.create({
    data: {
      name: `SF9-INHERIT-${SUFFIX}`,
      gradeLevel: "GRADE_8",
      schoolYear: YEAR,
      status: "ACTIVE",
      adviserId: currentTeacherId,
      adviserInheritedFromName: "NATHANIEL JOSE DE LEON",
      adviserInheritedFromEmployeeId: `EMP-SF9-PREVIOUS-${SUFFIX}`,
      adviserInheritedAt: new Date(),
    },
  });
  sectionId = section.id;

  const student = await prisma.student.create({
    data: { lrn: `LRN-SF9-${SUFFIX}`, firstName: "Test", lastName: "Learner" },
  });
  studentId = student.id;

  const enrollment = await prisma.enrollment.create({
    data: { studentId, sectionId, schoolYear: YEAR, status: "ENROLLED" },
  });
  enrollmentId = enrollment.id;

  // The predecessor entered the observed values. The rows are keyed by
  // student + school year + term + behavior, never by teacher.
  await prisma.studentObservedValue.createMany({
    data: [
      { studentId, schoolYear: YEAR, term: "T1", behaviorCode: "MAKA_DIYOS_1", rating: "AO", updatedById: previousUserId },
      { studentId, schoolYear: YEAR, term: "T2", behaviorCode: "MAKA_DIYOS_1", rating: "SO", updatedById: previousUserId },
      { studentId, schoolYear: YEAR, term: "T3", behaviorCode: "MAKA_DIYOS_1", rating: "RO", updatedById: previousUserId },
    ],
  });
});

afterAll(async () => {
  await prisma.enrollment.deleteMany({ where: { id: enrollmentId } }).catch(() => {});
  await prisma.student.deleteMany({ where: { id: studentId } }).catch(() => {});
  await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
  await prisma.schoolYear.deleteMany({ where: { label: YEAR } }).catch(() => {});
  await prisma.teacher
    .deleteMany({ where: { id: { in: [currentTeacherId, previousTeacherId].filter(Boolean) } } })
    .catch(() => {});
  await prisma.user
    .deleteMany({ where: { id: { in: [currentUserId, previousUserId].filter(Boolean) } } })
    .catch(() => {});
});

describe("SF9 after an advisory hand-over", () => {
  it("prints the current adviser, not the predecessor named by the inheritance fields", async () => {
    const result = await composeSf9Section({ sectionId, schoolYear: YEAR });
    expect(result).not.toBeNull();
    expect(result!.section.adviser).toBe("CLARISSE JOY BAUTISTA");
    expect(result!.section.adviser).not.toContain("DE LEON");
  });

  it("carries observed values entered by the predecessor into SF9", async () => {
    const result = await composeSf9Section({ sectionId, schoolYear: YEAR });
    const learner = result!.students.find((row) => row.student.id === studentId);
    expect(learner).toBeDefined();
    if (!learner || !("values" in learner)) throw new Error("expected a full SF9 payload");

    const row = learner.values.find((value) => value.code === "MAKA_DIYOS_1");
    expect(row).toMatchObject({ T1: "AO", T2: "SO", T3: "RO" });
  });
});
