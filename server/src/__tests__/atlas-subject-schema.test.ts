/**
 * atlas-subject-schema.test.ts — C2a contract parsing.
 * Known/unknown version is a sync decision, not a schema decision; the schema
 * only enforces field types and tolerates absent/null values.
 */

import { describe, it, expect } from "vitest";
import {
  atlasSubjectSchema,
  atlasSubjectsEnvelopeSchema,
} from "../schemas/atlasSubject";

const FULL_SUBJECT = {
  id: 101,
  code: "FIL",
  name: "Filipino",
  isActive: true,
  rotationTermGroupId: null,
  rotationTermRank: null,
  outputLabel: null,
  gradingProfile: "CORE_2026",
  programCodes: [],
  isCoreCurriculum: true,
  learningArea: { code: "FILIPINO", label: "Filipino" },
  effectiveFrom: "2026-2027",
  classificationUpdatedAt: "2026-05-12T08:00:00Z",
  gradeLevels: [7, 8, 9, 10],
  componentOf: null,
  displayOrder: 3,
};

describe("atlasSubjectSchema", () => {
  it("accepts a complete classification payload", () => {
    const parsed = atlasSubjectSchema.parse(FULL_SUBJECT);
    expect(parsed.gradingProfile).toBe("CORE_2026");
    expect(parsed.gradeLevels).toEqual([7, 8, 9, 10]);
    expect(parsed.learningArea).toEqual({ code: "FILIPINO", label: "Filipino" });
  });

  it("tolerates absent and null classification fields", () => {
    expect(() => atlasSubjectSchema.parse({ code: "FIL", name: "Filipino" })).not.toThrow();
    expect(() =>
      atlasSubjectSchema.parse({
        code: "FIL",
        gradingProfile: null,
        programCodes: null,
        isCoreCurriculum: null,
        learningArea: null,
        effectiveFrom: null,
        classificationUpdatedAt: null,
        gradeLevels: null,
        componentOf: null,
        displayOrder: null,
      }),
    ).not.toThrow();
  });

  it("rejects wrong field types", () => {
    const cases = [
      { ...FULL_SUBJECT, gradeLevels: "7,8,9,10" },
      { ...FULL_SUBJECT, programCodes: [7, 8] },
      { ...FULL_SUBJECT, isCoreCurriculum: "yes" },
      { ...FULL_SUBJECT, learningArea: { code: "FILIPINO" } },
      { ...FULL_SUBJECT, gradingProfile: "core_2026" },
      { ...FULL_SUBJECT, classificationUpdatedAt: "not-a-date" },
      { ...FULL_SUBJECT, displayOrder: "3" },
    ];

    for (const payload of cases) {
      expect(atlasSubjectSchema.safeParse(payload).success).toBe(false);
    }
  });
});

describe("atlasSubjectsEnvelopeSchema", () => {
  it("accepts an optional string or null version and unknown subjects", () => {
    expect(
      atlasSubjectsEnvelopeSchema.safeParse({ subjects: [{ code: "FIL" }] }).success,
    ).toBe(true);
    expect(
      atlasSubjectsEnvelopeSchema.safeParse({
        subjectCatalogVersion: "2026.1",
        subjects: [],
      }).success,
    ).toBe(true);
    expect(
      atlasSubjectsEnvelopeSchema.safeParse({
        subjectCatalogVersion: null,
        subjects: [],
      }).success,
    ).toBe(true);
  });

  it("rejects a non-array subjects field", () => {
    expect(
      atlasSubjectsEnvelopeSchema.safeParse({
        subjectCatalogVersion: "2026.1",
        subjects: { code: "FIL" },
      }).success,
    ).toBe(false);
  });
});
