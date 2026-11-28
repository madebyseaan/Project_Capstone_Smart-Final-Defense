/**
 * subject-classification-mode.test.ts — A1 guard.
 *
 * SUBJECT_CLASSIFICATION_MODE must default to LEGACY (current grading
 * behavior) and reject unknown values instead of silently falling back.
 */

import { describe, it, expect, afterEach } from "vitest";
import {
  getSubjectClassificationMode,
  parseSubjectClassificationMode,
  SUBJECT_CLASSIFICATION_MODES,
} from "../config/env";

const ORIGINAL = process.env.SUBJECT_CLASSIFICATION_MODE;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.SUBJECT_CLASSIFICATION_MODE;
  else process.env.SUBJECT_CLASSIFICATION_MODE = ORIGINAL;
});

describe("parseSubjectClassificationMode", () => {
  it("defaults to LEGACY when unset or blank", () => {
    expect(parseSubjectClassificationMode(undefined)).toBe("LEGACY");
    expect(parseSubjectClassificationMode("")).toBe("LEGACY");
    expect(parseSubjectClassificationMode("   ")).toBe("LEGACY");
  });

  it("accepts every documented mode", () => {
    for (const mode of SUBJECT_CLASSIFICATION_MODES) {
      expect(parseSubjectClassificationMode(mode)).toBe(mode);
    }
  });

  it("normalizes case and surrounding whitespace", () => {
    expect(parseSubjectClassificationMode(" dual ")).toBe("DUAL");
    expect(parseSubjectClassificationMode("atlas")).toBe("ATLAS");
    expect(parseSubjectClassificationMode("Legacy")).toBe("LEGACY");
  });

  it("fails fast with a clear message for an invalid value", () => {
    expect(() => parseSubjectClassificationMode("SHADOW")).toThrow(
      /Invalid SUBJECT_CLASSIFICATION_MODE "SHADOW"/,
    );
    expect(() => parseSubjectClassificationMode("SHADOW")).toThrow(
      /LEGACY, DUAL, ATLAS/,
    );
  });
});

describe("getSubjectClassificationMode", () => {
  it("reads the process environment", () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "DUAL";
    expect(getSubjectClassificationMode()).toBe("DUAL");
  });

  it("defaults to LEGACY when the variable is absent", () => {
    delete process.env.SUBJECT_CLASSIFICATION_MODE;
    expect(getSubjectClassificationMode()).toBe("LEGACY");
  });

  it("throws on an invalid environment value", () => {
    process.env.SUBJECT_CLASSIFICATION_MODE = "NOT_A_MODE";
    expect(() => getSubjectClassificationMode()).toThrow(
      /Invalid SUBJECT_CLASSIFICATION_MODE/,
    );
  });
});
