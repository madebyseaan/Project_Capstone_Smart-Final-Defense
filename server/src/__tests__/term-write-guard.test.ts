/**
 * term-write-guard.test.ts — FIX-03b fail-closed term gate.
 *
 * Unit matrix (mocked context + active year) plus route-level proofs:
 *   - grade save returns 423 while EnrollPro reports UPCOMING;
 *   - attendance /bulk returns 423 for a date in the upcoming term;
 *   - term finalize returns 423 for a term that has not started.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import express from "express";
import request from "supertest";
import type { TermContext, TermWindow } from "../lib/termContext";

const hoisted = vi.hoisted(() => ({
  getTermContext: vi.fn(),
  getActiveSchoolYearLabel: vi.fn(),
}));

vi.mock("../lib/termContext", () => ({
  getTermContext: hoisted.getTermContext,
}));

vi.mock("../lib/schoolYearResolver", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/schoolYearResolver")>();
  return { ...actual, getActiveSchoolYearLabel: hoisted.getActiveSchoolYearLabel };
});

import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import gradesRoutes from "../routes/grades";
import attendanceRoutes from "../routes/attendance";
import registrarRoutes from "../routes/registrar";
import {
  assertTermWriteAction,
  assertTermStarted,
  assertAttendanceDateWritable,
} from "../lib/termWriteGuard";

const YEAR = "2026-2027";

const app = express();
app.use(express.json());
app.use("/api/grades", gradesRoutes);
app.use("/api/attendance", attendanceRoutes);
app.use("/api/registrar", registrarRoutes);

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

function termWindow(identity: string, order: number, startDate: string, endDate = "2027-01-31"): TermWindow {
  return {
    identity,
    displayLabel: `TERM ${order}`,
    order,
    startDate,
    endDate,
    daysUntilStart: 19,
    startsWithinDays: true,
  };
}

function makeContext(overrides: Partial<TermContext> = {}): TermContext {
  return {
    schoolYearId: 5,
    schoolYearLabel: YEAR,
    termFormat: "TRIMESTER",
    termState: "ACTIVE",
    activeTerm: "T1",
    activeTermLabel: "TERM 1",
    currentDate: "2026-06-12",
    currentDateTime: "2026-06-12T02:00:00.000Z",
    timeSource: "SYSTEM",
    upcomingTerm: termWindow("T2", 2, "2026-09-16"),
    previousTerm: null,
    source: "live",
    stale: false,
    verifiedAt: "2026-06-12T02:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  hoisted.getActiveSchoolYearLabel.mockReset().mockResolvedValue(YEAR);
  hoisted.getTermContext.mockReset().mockResolvedValue(makeContext());
});

describe("assertTermWriteAction", () => {
  it("allows the active term (ACTIVE T1 + T1)", async () => {
    await expect(assertTermWriteAction("T1")).resolves.toBeNull();
  });

  it("denies a future term (ACTIVE T1 + T2) as FUTURE_TERM", async () => {
    const denial = await assertTermWriteAction("T2");
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
    expect(denial?.reason).toBe("FUTURE_TERM");
    expect(denial?.activeTerm).toBe("T1");
    expect(denial?.message).toContain("T1");
  });

  it("denies a stale context as UNVERIFIED", async () => {
    hoisted.getTermContext.mockResolvedValue(makeContext({ stale: true }));
    const denial = await assertTermWriteAction("T1");
    expect(denial?.reason).toBe("UNVERIFIED");
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
  });

  it("denies UPCOMING and names the upcoming term start date", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({
        termState: "UPCOMING",
        activeTerm: null,
        activeTermLabel: null,
        upcomingTerm: termWindow("T1", 1, "2026-06-03"),
        previousTerm: null,
      }),
    );

    const denial = await assertTermWriteAction("T1");
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
    expect(denial?.reason).toBe("NO_ACTIVE_TERM");
    expect(denial?.message).toContain("2026-06-03");
    expect(denial?.upcomingTerm?.identity).toBe("T1");
  });

  it("denies BETWEEN_TERMS as NO_ACTIVE_TERM", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({
        termState: "BETWEEN_TERMS",
        activeTerm: null,
        activeTermLabel: null,
        previousTerm: termWindow("T1", 1, "2026-01-05", "2026-03-31"),
        upcomingTerm: termWindow("T2", 2, "2026-04-13"),
      }),
    );

    const denial = await assertTermWriteAction("T1");
    expect(denial?.reason).toBe("NO_ACTIVE_TERM");
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
  });

  it("denies ENDED as NO_ACTIVE_TERM", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({
        termState: "ENDED",
        activeTerm: null,
        activeTermLabel: null,
        upcomingTerm: null,
        previousTerm: termWindow("T3", 3, "2026-01-05", "2026-03-31"),
      }),
    );

    const denial = await assertTermWriteAction("T3");
    expect(denial?.reason).toBe("NO_ACTIVE_TERM");
    expect(denial?.message).toContain("school year has ended");
  });

  it("denies UNSCHEDULED as UNVERIFIED", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({ termState: "UNSCHEDULED", activeTerm: null, upcomingTerm: null }),
    );
    const denial = await assertTermWriteAction("T1");
    expect(denial?.reason).toBe("UNVERIFIED");
  });

  it("denies UNKNOWN as UNVERIFIED", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({ termState: "UNKNOWN", activeTerm: null, termFormat: null, upcomingTerm: null }),
    );
    const denial = await assertTermWriteAction("T1");
    expect(denial?.reason).toBe("UNVERIFIED");
  });

  it("denies QUARTERS as UNSUPPORTED_FORMAT", async () => {
    hoisted.getTermContext.mockResolvedValue(makeContext({ termFormat: "QUARTERS" }));
    const denial = await assertTermWriteAction("T1");
    expect(denial?.reason).toBe("UNSUPPORTED_FORMAT");
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
  });

  it("denies a school-year mismatch as YEAR_MISMATCH", async () => {
    hoisted.getActiveSchoolYearLabel.mockResolvedValue("2027-2028");
    const denial = await assertTermWriteAction("T1");
    expect(denial?.reason).toBe("YEAR_MISMATCH");
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
  });
});

describe("assertTermStarted", () => {
  it("allows finalizing a past term (ACTIVE T2 + T1)", async () => {
    hoisted.getTermContext.mockResolvedValue(makeContext({ activeTerm: "T2" }));
    await expect(assertTermStarted("T1")).resolves.toBeNull();
  });

  it("denies finalizing a future term (ACTIVE T2 + T3)", async () => {
    hoisted.getTermContext.mockResolvedValue(makeContext({ activeTerm: "T2" }));
    const denial = await assertTermStarted("T3");
    expect(denial?.code).toBe("TERM_NOT_STARTED");
    expect(denial?.reason).toBe("FUTURE_TERM");
  });

  it("allows every term once ENDED", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({ termState: "ENDED", activeTerm: null, upcomingTerm: null }),
    );
    await expect(assertTermStarted("T3")).resolves.toBeNull();
  });

  it("denies UPCOMING", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({
        termState: "UPCOMING",
        activeTerm: null,
        upcomingTerm: termWindow("T1", 1, "2026-06-03"),
      }),
    );
    const denial = await assertTermStarted("T1");
    expect(denial?.code).toBe("TERM_NOT_STARTED");
    expect(denial?.reason).toBe("NO_ACTIVE_TERM");
  });
});

describe("assertAttendanceDateWritable", () => {
  it("allows a date before the upcoming term start", async () => {
    await expect(assertAttendanceDateWritable(new Date("2026-09-15T00:00:00.000Z"))).resolves.toBeNull();
  });

  it("denies a date on the upcoming term start", async () => {
    const denial = await assertAttendanceDateWritable(new Date("2026-09-16T00:00:00.000Z"));
    expect(denial?.reason).toBe("FUTURE_TERM");
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
  });

  it("allows a past date up to the final term end once ENDED", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({
        termState: "ENDED",
        activeTerm: null,
        upcomingTerm: null,
        previousTerm: termWindow("T3", 3, "2026-01-05", "2026-04-08"),
      }),
    );
    await expect(assertAttendanceDateWritable(new Date("2026-04-08T00:00:00.000Z"))).resolves.toBeNull();
    await expect(assertAttendanceDateWritable(new Date("2026-03-10T00:00:00.000Z"))).resolves.toBeNull();
  });

  it("denies a date after the final term end once ENDED", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({
        termState: "ENDED",
        activeTerm: null,
        upcomingTerm: null,
        previousTerm: termWindow("T3", 3, "2026-01-05", "2026-04-08"),
      }),
    );
    const denial = await assertAttendanceDateWritable(new Date("2026-04-09T00:00:00.000Z"));
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
    expect(denial?.reason).toBe("FUTURE_TERM");
    expect(denial?.message).toContain("2026-04-08");
  });

  it("fails closed as UNVERIFIED when ENDED carries no final term end date", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({ termState: "ENDED", activeTerm: null, upcomingTerm: null, previousTerm: null }),
    );
    const denial = await assertAttendanceDateWritable(new Date("2026-03-10T00:00:00.000Z"));
    expect(denial?.code).toBe("TERM_NOT_ACTIVE");
    expect(denial?.reason).toBe("UNVERIFIED");
  });
});

describe("route-level term gate", () => {
  const suffix = Date.now();
  let teacherToken = "";
  let registrarToken = "";
  let teacherUserId = "";
  let teacherId = "";
  let registrarUserId = "";
  let subjectId = "";
  let sectionId = "";
  let classAssignmentId = "";

  beforeAll(async () => {
    const teacherUser = await prisma.user.create({
      data: {
        username: `twg-teacher-${suffix}`,
        password: "hashed",
        role: "TEACHER",
        status: "ACTIVE",
        firstName: "Term",
        lastName: "Gate",
      },
    });
    teacherUserId = teacherUser.id;
    teacherToken = signAccessToken({ id: teacherUser.id, username: teacherUser.username, role: "TEACHER" });

    const teacher = await prisma.teacher.create({
      data: { userId: teacherUser.id, employeeId: `TWG-${suffix}` },
    });
    teacherId = teacher.id;

    const registrarUser = await prisma.user.create({
      data: {
        username: `twg-registrar-${suffix}`,
        password: "hashed",
        role: "REGISTRAR",
        status: "ACTIVE",
        firstName: "Term",
        lastName: "Registrar",
      },
    });
    registrarUserId = registrarUser.id;
    registrarToken = signAccessToken({ id: registrarUser.id, username: registrarUser.username, role: "REGISTRAR" });

    const subject = await prisma.subject.create({
      data: { code: `TWG-${suffix}`, name: `TWG Subject ${suffix}` },
    });
    subjectId = subject.id;

    const section = await prisma.section.create({
      data: {
        name: `TWG Section ${suffix}`,
        schoolYear: YEAR,
        gradeLevel: "GRADE_7",
        status: "ACTIVE",
      },
    });
    sectionId = section.id;

    const ca = await prisma.classAssignment.create({
      data: { sectionId, schoolYear: YEAR, subjectId, teacherId, isActive: true },
    });
    classAssignmentId = ca.id;
  });

  afterAll(async () => {
    await prisma.classAssignment.deleteMany({ where: { id: classAssignmentId } }).catch(() => {});
    await prisma.section.deleteMany({ where: { id: sectionId } }).catch(() => {});
    await prisma.subject.deleteMany({ where: { id: subjectId } }).catch(() => {});
    await prisma.teacher.deleteMany({ where: { id: teacherId } }).catch(() => {});
    await prisma.user.deleteMany({ where: { id: { in: [teacherUserId, registrarUserId] } } }).catch(() => {});
  });

  it("POST /grades/grade returns 423 while the context is UPCOMING", async () => {
    hoisted.getTermContext.mockResolvedValue(
      makeContext({
        termState: "UPCOMING",
        activeTerm: null,
        activeTermLabel: null,
        upcomingTerm: termWindow("T1", 1, "2026-06-03"),
      }),
    );

    const res = await request(app)
      .post("/api/grades/grade")
      .set(auth(teacherToken))
      .send({
        studentId: "unknown-student",
        classAssignmentId,
        term: "T1",
        writtenWorkScores: [{ name: "WW1", score: 5, maxScore: 10 }],
        perfTaskScores: [{ name: "PT1", score: 5, maxScore: 10 }],
        quarterlyAssessScore: 80,
        quarterlyAssessMax: 100,
      });

    expect(res.status).toBe(423);
    expect(res.body.code).toBe("TERM_NOT_ACTIVE");
    expect(res.body.reason).toBe("NO_ACTIVE_TERM");
  });

  it("POST /attendance/bulk returns 423 for a date in the upcoming term", async () => {
    const res = await request(app)
      .post("/api/attendance/bulk")
      .set(auth(teacherToken))
      .send({
        sectionId,
        date: "2026-09-16",
        attendance: [{ studentId: "unknown-student", status: "PRESENT" }],
      });

    expect(res.status).toBe(423);
    expect(res.body.code).toBe("TERM_NOT_ACTIVE");
    expect(res.body.reason).toBe("FUTURE_TERM");
  });

  it("POST /registrar/term-finalization/finalize returns 423 for a future term", async () => {
    const res = await request(app)
      .post("/api/registrar/term-finalization/finalize")
      .set(auth(registrarToken))
      .send({ sectionId, term: "T3", schoolYear: YEAR });

    expect(res.status).toBe(423);
    expect(res.body.code).toBe("TERM_NOT_STARTED");
    expect(res.body.reason).toBe("FUTURE_TERM");
  });
});
