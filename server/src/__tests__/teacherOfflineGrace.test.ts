import { describe, it, expect, afterEach, vi } from "vitest";
import {
  getTeacherOfflineGraceHours,
  isWithinTeacherOfflineGrace,
} from "../lib/teacherOfflineGrace";

const ORIGINAL = process.env.TEACHER_OFFLINE_GRACE_HOURS;

function restoreEnv(): void {
  if (ORIGINAL === undefined) delete process.env.TEACHER_OFFLINE_GRACE_HOURS;
  else process.env.TEACHER_OFFLINE_GRACE_HOURS = ORIGINAL;
}

describe("teacher offline grace", () => {
  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
  });

  it("defaults to 24 hours when unset", () => {
    delete process.env.TEACHER_OFFLINE_GRACE_HOURS;
    expect(getTeacherOfflineGraceHours()).toBe(24);
  });

  it("uses a valid override", () => {
    process.env.TEACHER_OFFLINE_GRACE_HOURS = "12";
    expect(getTeacherOfflineGraceHours()).toBe(12);
  });

  it("allows 0 to disable the grace window", () => {
    process.env.TEACHER_OFFLINE_GRACE_HOURS = "0";
    expect(getTeacherOfflineGraceHours()).toBe(0);
  });

  it("falls back on invalid values", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.TEACHER_OFFLINE_GRACE_HOURS = "not-a-number";
    expect(getTeacherOfflineGraceHours()).toBe(24);
    process.env.TEACHER_OFFLINE_GRACE_HOURS = "-1";
    expect(getTeacherOfflineGraceHours()).toBe(24);
    process.env.TEACHER_OFFLINE_GRACE_HOURS = "999";
    expect(getTeacherOfflineGraceHours()).toBe(24);
    expect(warn).toHaveBeenCalled();
  });

  it("accepts a recent verification and rejects stale/missing ones", () => {
    process.env.TEACHER_OFFLINE_GRACE_HOURS = "24";
    const now = Date.UTC(2026, 10, 27, 12, 0, 0);

    expect(isWithinTeacherOfflineGrace(new Date(now - 60 * 60 * 1000), now)).toBe(true);
    expect(isWithinTeacherOfflineGrace(new Date(now - 24 * 60 * 60 * 1000), now)).toBe(true);
    expect(isWithinTeacherOfflineGrace(new Date(now - 25 * 60 * 60 * 1000), now)).toBe(false);
    expect(isWithinTeacherOfflineGrace(null, now)).toBe(false);
    expect(isWithinTeacherOfflineGrace(undefined, now)).toBe(false);
  });

  it("is disabled when the configured window is 0", () => {
    process.env.TEACHER_OFFLINE_GRACE_HOURS = "0";
    const now = Date.now();
    expect(isWithinTeacherOfflineGrace(new Date(now - 60 * 1000), now)).toBe(false);
  });
});
