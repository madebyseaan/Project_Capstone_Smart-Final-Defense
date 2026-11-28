/**
 * grading-weights-core.test.ts — B3/B4 precedence matrix.
 *
 * The pure resolver is the single source of truth for runtime and
 * seed/repair scripts. These tests pin every branch of every mode.
 */

import { describe, it, expect } from "vitest";
import {
  resolveWeights,
  type ResolveWeightsInput,
  type ResolverLegacyConfig,
  type ResolverProfile,
  type ResolverSubject,
} from "../lib/gradingWeightsCore";

const CORE_CONFIG: ResolverLegacyConfig = {
  subjectType: "CORE",
  writtenWorkWeight: 20,
  performanceTaskWeight: 50,
  quarterlyAssessWeight: 30,
};

const PROFILES: ResolverProfile[] = [
  { key: "CORE_2026", schoolYear: "2026-2027", writtenWorkWeight: 20, performanceTaskWeight: 50, quarterlyAssessWeight: 30 },
  { key: "MAPEH_2026", schoolYear: "2026-2027", writtenWorkWeight: 20, performanceTaskWeight: 60, quarterlyAssessWeight: 20 },
  { key: "CORE_2028", schoolYear: "2028-2029", writtenWorkWeight: 30, performanceTaskWeight: 40, quarterlyAssessWeight: 30 },
];

function subject(overrides: Partial<ResolverSubject> = {}): ResolverSubject {
  return {
    id: "subj-1",
    code: "TEST7",
    name: "Test Subject 7",
    type: "CORE",
    writtenWorkWeight: null,
    perfTaskWeight: null,
    quarterlyAssessWeight: null,
    gradingProfileKey: null,
    ...overrides,
  };
}

function input(overrides: Partial<ResolveWeightsInput> = {}): ResolveWeightsInput {
  return {
    subject: subject({ gradingProfileKey: "CORE_2026" }),
    classAssignment: { schoolYear: "2026-2027", gradingProfileKey: null },
    profiles: PROFILES,
    legacyConfigs: [CORE_CONFIG],
    mode: "LEGACY",
    ...overrides,
  };
}

describe("LEGACY precedence", () => {
  it("uses the subject-type config and never reads profiles", () => {
    const resolved = resolveWeights(input({ mode: "LEGACY" }));
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: null });
    expect(resolved.mismatch).toBeUndefined();
  });

  it("gives a subject override precedence", () => {
    const resolved = resolveWeights(
      input({
        mode: "LEGACY",
        subject: subject({ writtenWorkWeight: 40, perfTaskWeight: 40, quarterlyAssessWeight: 20 }),
      }),
    );
    expect(resolved).toMatchObject({ ww: 40, pt: 40, qa: 20, source: "subject-override", profileKey: null });
  });

  it("falls back generically when the type has no config", () => {
    const resolved = resolveWeights(
      input({ mode: "LEGACY", subject: subject({ type: "UNKNOWN" }) }),
    );
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "generic-fallback" });
  });
});

describe("ATLAS precedence", () => {
  it("uses the subject profile when no assignment snapshot exists", () => {
    const resolved = resolveWeights(input({ mode: "ATLAS" }));
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "grading-profile", profileKey: "CORE_2026" });
  });

  it("prefers the class-assignment profile snapshot over the subject key", () => {
    const resolved = resolveWeights(
      input({
        mode: "ATLAS",
        classAssignment: { schoolYear: "2026-2027", gradingProfileKey: "MAPEH_2026" },
      }),
    );
    expect(resolved).toMatchObject({ ww: 20, pt: 60, qa: 20, source: "grading-profile", profileKey: "MAPEH_2026" });
  });

  it("gives a subject override precedence over the profile", () => {
    const resolved = resolveWeights(
      input({
        mode: "ATLAS",
        subject: subject({
          gradingProfileKey: "MAPEH_2026",
          writtenWorkWeight: 40,
          perfTaskWeight: 40,
          quarterlyAssessWeight: 20,
        }),
      }),
    );
    expect(resolved).toMatchObject({ ww: 40, pt: 40, qa: 20, source: "subject-override", profileKey: null });
  });

  it("falls back to legacy when the profile key is missing", () => {
    const resolved = resolveWeights(
      input({ mode: "ATLAS", subject: subject({ gradingProfileKey: null }) }),
    );
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: null });
  });

  it("falls back to legacy when the profile key is unknown", () => {
    const resolved = resolveWeights(
      input({ mode: "ATLAS", subject: subject({ gradingProfileKey: "NOPE_2026" }) }),
    );
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: null });
  });

  it("ignores a profile from another school year", () => {
    const resolved = resolveWeights(
      input({ mode: "ATLAS", subject: subject({ gradingProfileKey: "CORE_2028" }) }),
    );
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: null });
  });

  it("falls back generically when neither profile nor config exists", () => {
    const resolved = resolveWeights(
      input({
        mode: "ATLAS",
        subject: subject({ type: "UNKNOWN", gradingProfileKey: "NOPE_2026" }),
        legacyConfigs: [],
      }),
    );
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "generic-fallback" });
  });
});

describe("DUAL behavior", () => {
  it("returns legacy weights and reports a mismatch", () => {
    const resolved = resolveWeights(
      input({
        mode: "DUAL",
        classAssignment: { schoolYear: "2026-2027", gradingProfileKey: "MAPEH_2026" },
      }),
    );

    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: "MAPEH_2026" });
    expect(resolved.mismatch).toEqual({
      legacy: { ww: 20, pt: 50, qa: 30 },
      profile: { ww: 20, pt: 60, qa: 20 },
    });
  });

  it("reports no mismatch when both agree", () => {
    const resolved = resolveWeights(input({ mode: "DUAL" }));
    expect(resolved).toMatchObject({ ww: 20, pt: 50, qa: 30, source: "subject-type", profileKey: "CORE_2026" });
    expect(resolved.mismatch).toBeUndefined();
  });

  it("reports no mismatch when the profile is missing", () => {
    const resolved = resolveWeights(
      input({ mode: "DUAL", subject: subject({ gradingProfileKey: null }) }),
    );
    expect(resolved.profileKey).toBeNull();
    expect(resolved.mismatch).toBeUndefined();
  });

  it("short-circuits on a subject override", () => {
    const resolved = resolveWeights(
      input({
        mode: "DUAL",
        subject: subject({
          gradingProfileKey: "MAPEH_2026",
          writtenWorkWeight: 40,
          perfTaskWeight: 40,
          quarterlyAssessWeight: 20,
        }),
      }),
    );
    expect(resolved).toMatchObject({ ww: 40, pt: 40, qa: 20, source: "subject-override" });
    expect(resolved.mismatch).toBeUndefined();
  });
});
