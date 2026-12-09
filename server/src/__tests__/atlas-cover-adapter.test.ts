/**
 * atlas-cover-adapter.test.ts — G1: tolerant `coveredBy` adapter.
 *
 * Contract (plan §3.2): aliases, null, no throw, never resolve by name alone,
 * one-time log for an unrecognised non-null object.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  parseCoveredBy,
  readCoveredBy,
  resetAtlasCoverLogState,
} from "../lib/atlasCover";
import { logger } from "../lib/logger";

const FROM = "2026-12-01T00:00:00.000Z";
const UNTIL = "2026-12-15T00:00:00.000Z";

describe("parseCoveredBy (G1 adapter)", () => {
  beforeEach(() => {
    resetAtlasCoverLogState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("null → no cover", () => {
    expect(parseCoveredBy(null)).toBeNull();
    expect(readCoveredBy(null)).toEqual({ input: null, unrecognised: false });
  });

  it("undefined → no cover", () => {
    expect(parseCoveredBy(undefined)).toBeNull();
  });

  it("{} → no cover, flagged unrecognised (keep any previous cover)", () => {
    const read = readCoveredBy({});
    expect(read.input).toBeNull();
    expect(read.unrecognised).toBe(true);
  });

  it("parses a full object", () => {
    const parsed = parseCoveredBy({
      facultyId: 42,
      facultyName: "Maria Santos",
      from: FROM,
      until: UNTIL,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.teacherAtlasId).toBe(42);
    expect(parsed!.teacherName).toBe("Maria Santos");
    expect(parsed!.from?.toISOString()).toBe(FROM);
    expect(parsed!.until?.toISOString()).toBe(UNTIL);
  });

  it("accepts the teacherId/teacherName/startDate/endDate aliases", () => {
    const parsed = parseCoveredBy({
      teacherId: 7,
      teacherName: "Roberto Alcantara",
      startDate: "2026-12-02",
      endDate: "2026-12-20",
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.teacherAtlasId).toBe(7);
    expect(parsed!.teacherName).toBe("Roberto Alcantara");
    expect(parsed!.from?.toISOString().slice(0, 10)).toBe("2026-12-02");
    expect(parsed!.until?.toISOString().slice(0, 10)).toBe("2026-12-20");
  });

  it("accepts the id/name/start/end aliases and numeric-string ids", () => {
    const parsed = parseCoveredBy({
      id: "99",
      name: "Cover Teacher",
      start: FROM,
      end: UNTIL,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.teacherAtlasId).toBe(99);
    expect(parsed!.teacherName).toBe("Cover Teacher");
  });

  it("never resolves a teacher by name alone", () => {
    const read = readCoveredBy({ facultyName: "Maria Santos", from: FROM, until: UNTIL });
    expect(read.input).toBeNull();
    expect(read.unrecognised).toBe(true);
  });

  it("unparseable dates become null (UI renders 'until further notice')", () => {
    const parsed = parseCoveredBy({
      facultyId: 42,
      from: "not-a-date",
      until: 12,
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.from).toBeNull();
    expect(parsed!.until).toBeNull();
  });

  it("ignores extra keys instead of rejecting them", () => {
    const parsed = parseCoveredBy({
      facultyId: 42,
      facultyName: "Maria Santos",
      from: FROM,
      until: UNTIL,
      reason: "maternity leave",
      nested: { anything: true },
    });
    expect(parsed?.teacherAtlasId).toBe(42);
  });

  it("logs unrecognised raw keys exactly once", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
    parseCoveredBy({ facultyName: "Maria Santos", weird: 1 });
    parseCoveredBy({ facultyName: "Maria Santos", weird: 1 });
    const coverWarnings = warn.mock.calls.filter((call) =>
      String(call[0]).includes("[AtlasCover] unrecognised coveredBy keys:"),
    );
    expect(coverWarnings).toHaveLength(1);
    expect(String(coverWarnings[0][0])).toContain("facultyName");
    expect(String(coverWarnings[0][0])).toContain("weird");
  });

  it("treats an ENDED cover as no cover (early reclaim)", () => {
    const read = readCoveredBy({
      facultyId: 42,
      facultyName: "Maria Santos",
      from: FROM,
      until: UNTIL,
      state: "ENDED",
    });
    expect(read).toEqual({ input: null, unrecognised: false });
    expect(parseCoveredBy({ facultyId: 42, state: "ended" })).toBeNull();
  });

  it("keeps an ACTIVE cover and a cover with no state", () => {
    expect(parseCoveredBy({ facultyId: 42, state: "ACTIVE" })?.teacherAtlasId).toBe(42);
    expect(parseCoveredBy({ facultyId: 42 })?.teacherAtlasId).toBe(42);
  });

  it("never throws on hostile input", () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("boom");
        },
        ownKeys() {
          throw new Error("boom");
        },
      },
    );
    vi.spyOn(logger, "warn").mockImplementation(() => logger);
    expect(() => parseCoveredBy(hostile)).not.toThrow();
    expect(parseCoveredBy(hostile)).toBeNull();
    expect(parseCoveredBy(42)).toBeNull();
    expect(parseCoveredBy("covered")).toBeNull();
    expect(parseCoveredBy([])).toBeNull();
  });
});
