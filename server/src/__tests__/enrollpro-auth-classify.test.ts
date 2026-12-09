/**
 * enrollpro-auth-classify.test.ts — 403 TEACHER_ACCESS_RESTRICTED must be read
 * as "password verified, EnrollPro portal session refused", never as an outage.
 *
 * The ordering fact was verified against the live dev EnrollPro on 2026-12-07:
 *   unknown employee ID + wrong password → 401
 *   existing account + wrong password    → 401
 *   existing account + correct password  → 403 TEACHER_ACCESS_RESTRICTED
 */

import { describe, expect, it } from "vitest";
import { classifyEnrollProAuthError } from "../lib/enrollproAuthErrors";

const LIVE_403 =
  'HTTP 403 from https://dev-jegs.buru-degree.ts.net/api/auth/login: {"code":"TEACHER_ACCESS_RESTRICTED","message":"Access restricted. Subject teachers without class advisory or administrative assignments cannot access EnrollPro. Please use SMART for grading and classroom records."}';

describe("classifyEnrollProAuthError", () => {
  it("treats 401 as invalid credentials", () => {
    expect(
      classifyEnrollProAuthError(
        'HTTP 401 from https://dev-jegs.buru-degree.ts.net/api/auth/login: {"message":"Invalid credentials"}',
      ),
    ).toEqual({ kind: "invalid-credentials" });
  });

  it("treats 400 as invalid credentials", () => {
    expect(
      classifyEnrollProAuthError("HTTP 400 from https://example.test/api/auth/login: {}"),
    ).toEqual({ kind: "invalid-credentials" });
  });

  it("treats the live 403 TEACHER_ACCESS_RESTRICTED body as restricted", () => {
    expect(classifyEnrollProAuthError(LIVE_403)).toEqual({
      kind: "restricted",
      message:
        "Access restricted. Subject teachers without class advisory or administrative assignments cannot access EnrollPro. Please use SMART for grading and classroom records.",
    });
  });

  it("does not treat an unrelated 403 as restricted", () => {
    expect(
      classifyEnrollProAuthError(
        'HTTP 403 from https://example.test/api/auth/login: {"code":"ACCOUNT_LOCKED","message":"Locked"}',
      ),
    ).toEqual({ kind: "other" });
  });

  it("does not treat a non-JSON 403 as restricted", () => {
    expect(
      classifyEnrollProAuthError("HTTP 403 from https://example.test/api/auth/login: Forbidden"),
    ).toEqual({ kind: "other" });
  });

  it("treats server errors and transport failures as other (real outage)", () => {
    expect(classifyEnrollProAuthError("HTTP 500 from https://example.test/api/auth/login: oops")).toEqual({
      kind: "other",
    });
    expect(classifyEnrollProAuthError("Timeout fetching https://example.test/api/auth/login")).toEqual({
      kind: "other",
    });
    expect(classifyEnrollProAuthError("EnrollPro is marked unreachable — fast-failing request-path call")).toEqual({
      kind: "other",
    });
  });
});
