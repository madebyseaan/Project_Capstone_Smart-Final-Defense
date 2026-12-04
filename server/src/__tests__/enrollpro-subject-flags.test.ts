/**
 * enrollpro-subject-flags.test.ts — locks the EnrollPro `sync-grades`
 * classification contract (2026-11-28 SCP core-subjects handoff).
 *
 * Every subjectGrades[] row must carry `isCore` and `isProgramCore`, including
 * GRADED / PARTIAL / NG rows. ATLAS `isCoreCurriculum` is authoritative when
 * present; legacy null rows fall back to the documented DepEd core list.
 */

import { describe, it, expect } from "vitest";
import {
  isCoreSubject,
  isProgramCoreSubject,
  resolveCoreLearningArea,
  type SubjectFlagInput,
} from "../lib/subjectClassificationRules";
import {
  buildStudentSubjectRows,
  type PublishAssignment,
} from "../lib/enrollproPublish";
import { finalizeSubjectRows } from "../lib/promotion";

function subject(overrides: Partial<SubjectFlagInput> = {}): SubjectFlagInput {
  return {
    code: "FIL7",
    isCoreCurriculum: null,
    programCodes: [],
    ...overrides,
  };
}

describe("isCoreSubject — DepEd JHS core learning areas", () => {
  it.each([
    ["FIL7", "Filipino"],
    ["ENG7", "English"],
    ["MATH7", "Mathematics"],
    ["SCI_BIO7", "Science - Biology"],
    ["SCI_CHEM7", "Science - Chemistry"],
    ["SCI_ES7", "Science - Earth Science"],
    ["SCI_PHYS7", "Science - Physics"],
    ["AP7", "Araling Panlipunan"],
    ["ESP7", "Edukasyon sa Pagpapakatao"],
    ["TLE7", "TLE"],
    ["TLE_AFA_EXP7", "TLE exploratory branch"],
    ["TLE_HE7", "TLE home-economics branch"],
    ["MAPEH7", "MAPEH"],
    ["MUSIC7", "MAPEH component"],
    ["ARTS7", "MAPEH component"],
    ["PE7", "MAPEH component"],
    ["HEALTH7", "MAPEH component"],
  ])("marks %s as core", (code) => {
    expect(isCoreSubject(subject({ code }))).toBe(true);
    expect(resolveCoreLearningArea(code)).not.toBeNull();
  });

  it.each([
    ["SPA_SPEC7", "SPA specialization"],
    ["SPS_SPEC8", "SPS specialization"],
    ["STE_RESEARCH7", "STE research"],
    ["STE_APPLIED_CHEM9", "STE applied chemistry"],
    ["DEVL_READING7", "Developmental Reading"],
    ["HG7", "Homeroom Guidance"],
    ["ROBOTICS7", "unclassified elective"],
  ])("does not mark %s as core", (code) => {
    expect(isCoreSubject(subject({ code }))).toBe(false);
    expect(resolveCoreLearningArea(code)).toBeNull();
  });

  it("lets ATLAS override the legacy code table", () => {
    expect(isCoreSubject(subject({ code: "SCI_BIO7", isCoreCurriculum: false }))).toBe(false);
    expect(isCoreSubject(subject({ code: "ROBOTICS7", isCoreCurriculum: true }))).toBe(true);
  });
});

describe("isProgramCoreSubject — SCP retention subjects", () => {
  const cases: Array<[string, string, boolean, boolean]> = [
    // section program, code, isCore, isProgramCore
    ["STE", "SCI_BIO7", true, true],
    ["STE", "MATH7", true, true],
    ["STE", "ENG7", true, true],
    ["STE", "STE_RESEARCH7", false, true],
    ["STE", "STE_APPLIED_CHEM9", false, true],
    ["STE", "FIL7", true, false],
    ["STE", "MAPEH7", true, false],
    ["SPA", "SPA_SPEC7", false, true],
    ["SPA", "MAPEH7", true, false],
    ["SPA", "SCI_BIO7", true, false],
    ["SPS", "SPS_SPEC8", false, true],
    ["SPS", "FIL7", true, false],
    ["REGULAR", "FIL7", true, false],
    ["REGULAR", "ROBOTICS7", false, false],
  ];

  it.each(cases)("%s / %s → isCore=%s, isProgramCore=%s", (program, code, core, programCore) => {
    const row = subject({ code });
    expect(isCoreSubject(row)).toBe(core);
    expect(isProgramCoreSubject(row, program)).toBe(programCore);
  });

  it("uses ATLAS programCodes before the legacy prefix fallback", () => {
    expect(
      isProgramCoreSubject(subject({ code: "CUSTOM7", programCodes: ["SPA"] }), "SPA"),
    ).toBe(true);
    expect(
      isProgramCoreSubject(subject({ code: "CUSTOM7", programCodes: ["SPA"] }), "SPS"),
    ).toBe(false);
    // An explicit allow-list outranks the code prefix.
    expect(
      isProgramCoreSubject(subject({ code: "SPA_SPEC7", programCodes: ["SPS"] }), "SPA"),
    ).toBe(false);
    expect(
      isProgramCoreSubject(subject({ code: "SCI_BIO7", programCodes: ["REGULAR"] }), "STE"),
    ).toBe(false);
  });

  it("treats [] as all programs, not as SPA/SPS/STE membership", () => {
    expect(isProgramCoreSubject(subject({ code: "FIL7", programCodes: [] }), "SPA")).toBe(false);
    expect(isProgramCoreSubject(subject({ code: "FIL7", programCodes: [] }), "STE")).toBe(false);
  });

  it("applies the other-SCP Science/Mathematics rule", () => {
    expect(isProgramCoreSubject(subject({ code: "SCI_BIO7" }), "SPFL")).toBe(true);
    expect(isProgramCoreSubject(subject({ code: "MATH7" }), "SPFL")).toBe(true);
    expect(isProgramCoreSubject(subject({ code: "FIL7" }), "SPFL")).toBe(false);
    // SPFL_* has no profile at ATLAS; it is only program-core when declared.
    expect(isProgramCoreSubject(subject({ code: "SPFL_FRENCH7" }), "SPFL")).toBe(false);
    expect(
      isProgramCoreSubject(subject({ code: "SPFL_FRENCH7", programCodes: ["SPFL"] }), "SPFL"),
    ).toBe(true);
  });
});

const STUDENT = "student-flags";

function assignment(overrides: Partial<PublishAssignment> = {}): PublishAssignment {
  return {
    id: "ca-1",
    isActive: true,
    createdAt: new Date("2026-08-01T00:00:00Z"),
    teacherName: "Teacher",
    subject: {
      code: "SCI_BIO7",
      name: "Science - Biology 7",
      isNonPromotional: false,
      rotationTermGroupId: null,
      rotationTermRank: null,
      rotationOutputLabel: null,
      isCoreCurriculum: null,
      programCodes: [],
    },
    ...overrides,
  };
}

describe("sync-grades rows carry the flags in every status", () => {
  it("GRADED row", () => {
    const rows = buildStudentSubjectRows({
      assignments: [assignment()],
      grades: [
        {
          id: "g1",
          studentId: STUDENT,
          classAssignmentId: "ca-1",
          term: "T1",
          quarterlyGrade: 90,
          finalizedAt: new Date("2026-09-01T00:00:00Z"),
          createdAt: new Date("2026-08-15T00:00:00Z"),
        },
        {
          id: "g2",
          studentId: STUDENT,
          classAssignmentId: "ca-1",
          term: "T2",
          quarterlyGrade: 91,
          finalizedAt: new Date("2026-09-01T00:00:00Z"),
          createdAt: new Date("2026-08-15T00:00:00Z"),
        },
        {
          id: "g3",
          studentId: STUDENT,
          classAssignmentId: "ca-1",
          term: "T3",
          quarterlyGrade: 92,
          finalizedAt: new Date("2026-09-01T00:00:00Z"),
          createdAt: new Date("2026-08-15T00:00:00Z"),
        },
      ],
      studentId: STUDENT,
      sectionProgram: "STE",
    });

    const [row] = finalizeSubjectRows(rows);
    expect(row).toMatchObject({
      status: "GRADED",
      isCore: true,
      isProgramCore: true,
    });
  });

  it("PARTIAL and NG rows", () => {
    const partial = finalizeSubjectRows(
      buildStudentSubjectRows({
        assignments: [assignment()],
        grades: [
          {
            id: "g1",
            studentId: STUDENT,
            classAssignmentId: "ca-1",
            term: "T1",
            quarterlyGrade: 90,
            finalizedAt: new Date("2026-09-01T00:00:00Z"),
            createdAt: new Date("2026-08-15T00:00:00Z"),
          },
        ],
        studentId: STUDENT,
        sectionProgram: "STE",
      }),
    );
    expect(partial[0]).toMatchObject({ status: "PARTIAL", isCore: true, isProgramCore: true });

    const ng = finalizeSubjectRows(
      buildStudentSubjectRows({
        assignments: [assignment()],
        grades: [],
        studentId: STUDENT,
        sectionProgram: "STE",
      }),
    );
    expect(ng[0]).toMatchObject({ status: "NG", isCore: true, isProgramCore: true });
  });

  it("keeps a regular elective false/false", () => {
    const rows = buildStudentSubjectRows({
      assignments: [
        assignment({
          subject: {
            code: "ROBOTICS7",
            name: "Robotics 7",
            isNonPromotional: false,
            rotationTermGroupId: null,
            rotationTermRank: null,
            rotationOutputLabel: null,
            isCoreCurriculum: false,
            programCodes: [],
          },
        }),
      ],
      grades: [],
      studentId: STUDENT,
      sectionProgram: "REGULAR",
    });

    expect(finalizeSubjectRows(rows)[0]).toMatchObject({
      isCore: false,
      isProgramCore: false,
    });
  });

  it("ORs the flags across a merged rotation group", () => {
    const row = (code: string, rank: number) => ({
      subjectCode: code,
      subjectName: code,
      T1: rank === 1 ? 90 : null,
      T2: rank === 2 ? 91 : null,
      T3: rank === 3 ? 92 : null,
      rotationTermGroupId: "SCIENCE",
      rotationTermRank: rank,
      rotationOutputLabel: "SCIENCE",
      isCore: true,
      isProgramCore: true,
    });

    const [merged] = finalizeSubjectRows([row("SCI_BIO7", 1), row("SCI_CHEM7", 2), row("SCI_ES7", 3)]);
    expect(merged).toMatchObject({
      subjectCode: "SCIENCE",
      status: "GRADED",
      isCore: true,
      isProgramCore: true,
    });
  });

  it("does not let an archived/active handoff change the flags", () => {
    const archived = assignment({ id: "ca-old", isActive: false });
    const active = assignment({ id: "ca-new", isActive: true });

    const rows = buildStudentSubjectRows({
      assignments: [archived, active],
      grades: [],
      studentId: STUDENT,
      sectionProgram: "STE",
      gradedAssignmentIds: new Set(["ca-old"]),
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isCore: true, isProgramCore: true });
  });
});
