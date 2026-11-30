/**
 * scripts/simulate-teacher-handoff.ts
 *
 * Sandbox-only demo: a teacher is replaced mid-year and the ATLAS stale-check
 * reassigns the class to a successor. Prints what each teacher can see.
 *
 * Refuses to run unless DATABASE_URL targets a *_test database.
 *
 * Usage:
 *   $env:DATABASE_URL="postgresql://.../smart_test_db"
 *   pnpm exec ts-node --transpile-only scripts/simulate-teacher-handoff.ts
 */

import path from "path";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import { prisma } from "../src/lib/prisma";

dotenv.config({ path: path.resolve(__dirname, "../.env") });

const YEAR = "2099-2100";
const SECTION = "SIM-ROSE";
const SUBJECT_CODE = "SIM_APPLIED_CHEM9";
const OWNER_USER = "sim.owner";
const SUB_USER = "sim.substitute";
const ADMIN_USER = "sim.admin";
const PASSWORD = "SimPass123!";

function assertTestDb(): void {
  const url = process.env.DATABASE_URL ?? "";
  let name = "";
  try {
    name = new URL(url).pathname.replace(/^\//, "");
  } catch {
    name = "";
  }
  if (!/(^|_)test(_|$)/i.test(name)) {
    console.error(`[sim] Refusing to run: DATABASE_URL must target a *_test database (got "${name || "unparseable"}").`);
    process.exit(1);
  }
  console.log(`[sim] Using ${name}`);
}

async function cleanup(): Promise<void> {
  const sections = await prisma.section.findMany({ where: { schoolYear: YEAR }, select: { id: true } });
  const sectionIds = sections.map((s) => s.id);
  const assignments = await prisma.classAssignment.findMany({
    where: { OR: [{ schoolYear: YEAR }, { sectionId: { in: sectionIds } }] },
    select: { id: true },
  });
  const assignmentIds = assignments.map((a) => a.id);
  if (assignmentIds.length) {
    await prisma.grade.deleteMany({ where: { classAssignmentId: { in: assignmentIds } } });
    await prisma.classAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
  }
  if (sectionIds.length) {
    await prisma.enrollment.deleteMany({ where: { sectionId: { in: sectionIds } } });
    await prisma.section.deleteMany({ where: { id: { in: sectionIds } } });
  }
  const students = await prisma.student.findMany({ where: { lrn: { startsWith: "SIM9" } }, select: { id: true } });
  if (students.length) {
    await prisma.grade.deleteMany({ where: { studentId: { in: students.map((s) => s.id) } } });
    await prisma.enrollment.deleteMany({ where: { studentId: { in: students.map((s) => s.id) } } });
    await prisma.student.deleteMany({ where: { id: { in: students.map((s) => s.id) } } });
  }
  await prisma.subject.deleteMany({ where: { code: SUBJECT_CODE } });
  const users = await prisma.user.findMany({ where: { username: { in: [OWNER_USER, SUB_USER] } }, select: { id: true } });
  if (users.length) {
    const userIds = users.map((u) => u.id);
    await prisma.teacher.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
  await prisma.schoolYear.deleteMany({ where: { label: YEAR } });
}

async function makeTeacher(username: string, employeeId: string, first: string, last: string) {
  const user = await prisma.user.create({
    data: {
      username,
      password: await bcrypt.hash(PASSWORD, 10),
      role: "TEACHER",
      status: "ACTIVE",
      firstName: first,
      lastName: last,
    },
  });
  const teacher = await prisma.teacher.create({ data: { userId: user.id, employeeId } });
  return { user, teacher };
}

async function main() {
  assertTestDb();
  await cleanup();

  const year = await prisma.schoolYear.create({
    data: { label: YEAR, status: "ACTIVE", termLabelT1: "Term 1", termLabelT2: "Term 2", termLabelT3: "Term 3" },
  });
  await prisma.systemSettings.upsert({
    where: { id: "main" },
    create: { id: "main", currentSchoolYear: YEAR, schoolYearId: year.id },
    update: { currentSchoolYear: YEAR, schoolYearId: year.id },
  });

  const owner = await makeTeacher(OWNER_USER, "SIM-OWNER", "Roberto", "Alcantara");
  const sub = await makeTeacher(SUB_USER, "SIM-SUB", "Maria", "Santos");
  await prisma.user.upsert({
    where: { username: ADMIN_USER },
    update: { password: await bcrypt.hash(PASSWORD, 10), role: "ADMIN", status: "ACTIVE", firstName: "Sim", lastName: "Admin" },
    create: {
      username: ADMIN_USER,
      password: await bcrypt.hash(PASSWORD, 10),
      role: "ADMIN",
      status: "ACTIVE",
      firstName: "Sim",
      lastName: "Admin",
    },
  });

  const subject = await prisma.subject.create({
    data: { code: SUBJECT_CODE, name: "Applied Chemistry 9", displayName: "Applied Chemistry", type: "CORE" },
  });

  const section = await prisma.section.create({
    data: { name: SECTION, gradeLevel: "GRADE_9", schoolYear: YEAR, program: "STE", status: "ACTIVE" },
  });

  const students = [];
  for (let i = 1; i <= 10; i++) {
    const student = await prisma.student.create({
      data: { lrn: `SIM90000000${String(i).padStart(2, "0")}`, firstName: `Learner${i}`, lastName: "Simulated" },
    });
    await prisma.enrollment.create({
      data: { studentId: student.id, sectionId: section.id, schoolYear: YEAR, status: "ENROLLED" },
    });
    students.push(student);
  }

  const ownerAssignment = await prisma.classAssignment.create({
    data: { teacherId: owner.teacher.id, subjectId: subject.id, sectionId: section.id, schoolYear: YEAR, isActive: true },
  });

  for (const student of students) {
    for (const term of ["T1", "T2", "T3"] as const) {
      await prisma.grade.create({
        data: {
          studentId: student.id,
          classAssignmentId: ownerAssignment.id,
          term,
          quarterlyGrade: 85,
          status: "FINALIZED",
          finalizedAt: new Date(),
        },
      });
    }
  }

  const before = {
    ownerActiveAssignments: await prisma.classAssignment.count({ where: { teacherId: owner.teacher.id, schoolYear: YEAR, isActive: true } }),
    substituteActiveAssignments: await prisma.classAssignment.count({ where: { teacherId: sub.teacher.id, schoolYear: YEAR, isActive: true } }),
    gradesOnOwnerAssignment: await prisma.grade.count({ where: { classAssignmentId: ownerAssignment.id } }),
  };

  // --- Simulate the ATLAS stale-check reassignment -------------------------
  await prisma.classAssignment.update({
    where: { id: ownerAssignment.id },
    data: {
      isActive: false,
      archivedAt: new Date(),
      archivedReason: "ATLAS_REASSIGNED",
      successorTeacherId: sub.teacher.id,
    },
  });
  const subAssignment = await prisma.classAssignment.create({
    data: { teacherId: sub.teacher.id, subjectId: subject.id, sectionId: section.id, schoolYear: YEAR, isActive: true },
  });

  const after = {
    ownerActiveAssignments: await prisma.classAssignment.count({ where: { teacherId: owner.teacher.id, schoolYear: YEAR, isActive: true } }),
    substituteActiveAssignments: await prisma.classAssignment.count({ where: { teacherId: sub.teacher.id, schoolYear: YEAR, isActive: true } }),
    gradesOnOwnerAssignment: await prisma.grade.count({ where: { classAssignmentId: ownerAssignment.id } }),
    gradesOnSubstituteAssignment: await prisma.grade.count({ where: { classAssignmentId: subAssignment.id } }),
    archivedReason: (await prisma.classAssignment.findUnique({ where: { id: ownerAssignment.id }, select: { archivedReason: true } }))?.archivedReason,
  };

  // --- Cover variant (Phase 1A) -------------------------------------------
  // A temporary cover is NOT a reassignment: ownership stays with the owner,
  // the assignment stays active, and grades never move. The five cover columns
  // are set directly — no ATLAS round-trip is needed to exercise the UI.
  const coverSection = await prisma.section.create({
    data: { name: `${SECTION}-COVER`, gradeLevel: "GRADE_9", schoolYear: YEAR, program: "STE", status: "ACTIVE" },
  });
  const coverStudents = students.slice(0, 5);
  for (const student of coverStudents) {
    await prisma.enrollment.create({
      data: { studentId: student.id, sectionId: coverSection.id, schoolYear: YEAR, status: "ENROLLED" },
    });
  }
  const coverUntil = new Date();
  coverUntil.setDate(coverUntil.getDate() + 14);
  const coverAssignment = await prisma.classAssignment.create({
    data: {
      teacherId: owner.teacher.id,
      subjectId: subject.id,
      sectionId: coverSection.id,
      schoolYear: YEAR,
      isActive: true,
      coverTeacherId: sub.teacher.id,
      coverFrom: new Date(),
      coverUntil,
      coverSource: "MANUAL",
      coverSyncedAt: new Date(),
    },
  });

  const cover = {
    section: `${SECTION}-COVER`,
    classAssignmentId: coverAssignment.id,
    ownerStillOwns: coverAssignment.teacherId === owner.teacher.id,
    isActive: coverAssignment.isActive,
    coverTeacher: `${sub.user.firstName} ${sub.user.lastName}`,
    coverUntil: coverUntil.toISOString(),
  };

  console.log(JSON.stringify({
    year: YEAR,
    section: SECTION,
    learners: students.length,
    credentials: {
      owner: { username: OWNER_USER, password: PASSWORD },
      substitute: { username: SUB_USER, password: PASSWORD },
      admin: { username: ADMIN_USER, password: PASSWORD },
    },
    before,
    after,
    cover,
  }, null, 2));

  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
