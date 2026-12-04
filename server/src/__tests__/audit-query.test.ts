/**
 * audit-query.test.ts — Pure tests for the audit query contract.
 *
 * No Express, no database. These guard the UTC+8 day-boundary fix and the
 * category/mutation where clauses that the audit page depends on.
 */
import { describe, it, expect } from "vitest";
import {
  buildAuditLogWhere,
  CATEGORY_FILTERS,
  GRADE_MUTATION_WHERE,
  isValidAuditDate,
  parseAuditDayBoundary,
} from "../lib/auditQuery";

describe("parseAuditDayBoundary", () => {
  it("treats a date-only start as local midnight", () => {
    const date = parseAuditDayBoundary("2026-12-03", "start");
    expect(date?.getTime()).toBe(new Date(2026, 11, 3, 0, 0, 0, 0).getTime());
  });

  it("treats a date-only end as the end of the local day", () => {
    const date = parseAuditDayBoundary("2026-12-03", "end");
    expect(date?.getTime()).toBe(new Date(2026, 11, 3, 23, 59, 59, 999).getTime());
  });

  it("keeps a full ISO instant exact", () => {
    const iso = "2026-12-03T16:00:00.000Z";
    expect(parseAuditDayBoundary(iso, "start")?.toISOString()).toBe(iso);
    expect(parseAuditDayBoundary(iso, "end")?.toISOString()).toBe(iso);
  });

  it("rejects impossible calendar dates", () => {
    expect(parseAuditDayBoundary("2026-02-30", "start")).toBeNull();
    expect(parseAuditDayBoundary("not-a-date", "start")).toBeNull();
  });

  it("validates empty values as absent and rejects garbage", () => {
    expect(isValidAuditDate("")).toBe(true);
    expect(isValidAuditDate("2026-12-03")).toBe(true);
    expect(isValidAuditDate("2026-02-30")).toBe(false);
    expect(isValidAuditDate("12/03/2026")).toBe(true); // parseable by Date
    expect(isValidAuditDate("garbage")).toBe(false);
  });
});

describe("buildAuditLogWhere", () => {
  it("normalizes action, severity and role to the enum casing", () => {
    const where = buildAuditLogWhere({
      action: "update",
      severity: "warning",
      userRole: "teacher",
    });
    expect(where.action).toBe("UPDATE");
    expect(where.severity).toBe("WARNING");
    expect(where.userRole).toBe("TEACHER");
  });

  it("ignores the 'all' sentinel for action/severity/category", () => {
    const where = buildAuditLogWhere({ action: "all", severity: "all", category: "all" });
    expect(where.action).toBeUndefined();
    expect(where.severity).toBeUndefined();
    expect(where.AND).toBeUndefined();
  });

  it("builds a local day range from date-only from/to", () => {
    const where = buildAuditLogWhere({ from: "2026-12-03", to: "2026-12-03" });
    expect(where.createdAt).toEqual({
      gte: new Date(2026, 11, 3, 0, 0, 0, 0),
      lte: new Date(2026, 11, 3, 23, 59, 59, 999),
    });
  });

  it("does not add a date range without from/to", () => {
    expect(buildAuditLogWhere({}).createdAt).toBeUndefined();
  });

  it("filters 'other' as the negation of the known categories", () => {
    const where = buildAuditLogWhere({ category: "other" });
    expect(where.AND).toEqual([CATEGORY_FILTERS.other]);
    expect((CATEGORY_FILTERS.other as { NOT?: unknown }).NOT).toBeTruthy();
  });

  it("keeps the grade category broad but the mutation counter narrow", () => {
    expect(CATEGORY_FILTERS.grades).toBeTruthy();
    expect(GRADE_MUTATION_WHERE.targetType).toEqual({ in: ["Grades"] });
    const not = (GRADE_MUTATION_WHERE as { NOT?: Array<{ target?: { startsWith?: string } }> }).NOT ?? [];
    expect(not).toHaveLength(3);
  });

  it("builds the free-text search OR list", () => {
    const where = buildAuditLogWhere({ search: "rizal" });
    expect(Array.isArray(where.OR)).toBe(true);
    expect((where.OR as unknown[]).length).toBeGreaterThan(8);
  });
});
