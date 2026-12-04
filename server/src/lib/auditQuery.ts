import { AuditAction, AuditSeverity, Prisma } from "@prisma/client";

/**
 * Audit query helpers shared by the admin audit routes and their tests.
 *
 * This module is intentionally free of Express so the date/where logic can be
 * unit-tested without booting the app or touching the database.
 */

/** Target types that belong to the "Grades & corrections" category filter. */
export const GRADE_CATEGORY_TARGET_TYPES = [
  "Grades",
  "Grade",
  "Grade Edit Request",
  "GradeEditRequest",
];

/**
 * Target types that represent an actual grade-data mutation.
 *
 * Every grade write path (teacher save/batch/clear/delete, AIMS import/resync,
 * ECR import) uses "Grades". "Grade" is used by term finalization, EOSY and the
 * daily Grade Completeness report, which are not grade edits. Do not add
 * "Grade" here without changing those call sites to a distinct target type.
 */
export const GRADE_MUTATION_TARGET_TYPES = ["Grades"];

const NON_GRADE_MUTATION_PREFIXES = [
  "E-Class-Record Export",
  "AIMS Course Link",
  "AIMS Course Unlink",
];

/** Counts only real grade-data writes, never system reports or finalization. */
export const GRADE_MUTATION_WHERE: Prisma.AuditLogWhereInput = {
  targetType: { in: GRADE_MUTATION_TARGET_TYPES },
  NOT: NON_GRADE_MUTATION_PREFIXES.map((prefix) => ({
    target: { startsWith: prefix },
  })),
};

export const AUDIT_CATEGORY_KEYS = [
  "grades",
  "attendance",
  "accounts",
  "records",
  "system",
  "auth",
  "forms",
  "integrations",
  "other",
] as const;

export type AuditCategoryKey = (typeof AUDIT_CATEGORY_KEYS)[number];

const contains = (value: string): Prisma.AuditLogWhereInput => ({
  targetType: { contains: value, mode: "insensitive" },
});

const inTargetTypes = (...values: string[]): Prisma.AuditLogWhereInput => ({
  targetType: { in: values },
});

const BASE_CATEGORY_FILTERS: Record<
  Exclude<AuditCategoryKey, "other">,
  Prisma.AuditLogWhereInput
> = {
  grades: {
    OR: [
      inTargetTypes(...GRADE_CATEGORY_TARGET_TYPES),
      { targetType: { contains: "grade edit", mode: "insensitive" } },
    ],
  },
  attendance: contains("attendance"),
  accounts: {
    OR: [contains("user"), contains("account")],
  },
  records: {
    OR: [
      contains("class"),
      contains("section"),
      contains("student"),
      contains("enroll"),
      contains("eosy"),
      contains("remedial"),
      contains("external"),
      contains("teacher archive"),
    ],
  },
  system: {
    OR: [
      contains("setting"),
      contains("system"),
      contains("school year"),
      contains("lock"),
      contains("config"),
      contains("grading"),
      contains("transmut"),
      contains("calendar"),
      contains("label"),
      contains("logo"),
      contains("color scheme"),
      contains("audit"),
      contains("dev"),
    ],
  },
  auth: {
    OR: [
      contains("auth"),
      contains("sso"),
      contains("login"),
      contains("logout"),
      contains("session"),
    ],
  },
  forms: {
    OR: [contains("template"), contains("form"), contains("export"), contains("import")],
  },
  integrations: {
    OR: [
      contains("atlas"),
      contains("aims"),
      contains("enrollpro"),
      contains("sync"),
      contains("integration"),
    ],
  },
};

export const CATEGORY_FILTERS: Record<AuditCategoryKey, Prisma.AuditLogWhereInput> = {
  ...BASE_CATEGORY_FILTERS,
  // "Other" is everything no other category claims. The categories overlap,
  // so this is the negation of the union, not a separate targetType pattern.
  other: {
    NOT: {
      OR: Object.values(BASE_CATEGORY_FILTERS),
    },
  },
};

type QueryMap = Record<string, unknown>;

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

type DayBoundary = "start" | "end";

/**
 * Parse a query date. A date-only value (`YYYY-MM-DD`) means the local calendar
 * day: start = 00:00:00.000, end = 23:59:59.999. A full ISO datetime is used
 * as the exact instant. Returns null for an invalid date.
 *
 * The previous implementation parsed the date as UTC midnight and then applied
 * `setHours(23,59)` in local time, which dropped the first 8 hours of the day
 * in UTC+8.
 */
export function parseAuditDayBoundary(raw: string, edge: DayBoundary): Date | null {
  const value = raw.trim();
  if (!value) return null;

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const date =
      edge === "start"
        ? new Date(year, month - 1, day, 0, 0, 0, 0)
        : new Date(year, month - 1, day, 23, 59, 59, 999);
    if (
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      return null;
    }
    return date;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isValidAuditDate(raw: string): boolean {
  if (!raw.trim()) return true;
  return parseAuditDayBoundary(raw, "start") !== null;
}

/**
 * Build the Prisma where clause for the audit list/export routes.
 *
 * Callers are expected to have validated the query first, but the function
 * remains tolerant: unknown actions/severities are cast as before and Prisma
 * will reject them, so route validation is the primary guard.
 */
export function buildAuditLogWhere(query: QueryMap): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  const and: Prisma.AuditLogWhereInput[] = [];

  const action = asString(query.action);
  if (action && action !== "all") {
    where.action = action.toUpperCase() as AuditAction;
  }

  const severity = asString(query.severity);
  if (severity && severity !== "all") {
    where.severity = severity.toUpperCase() as AuditSeverity;
  }

  const network = asString(query.network);
  if (network && network !== "all") {
    where.network = network;
  }

  const deviceType = asString(query.deviceType);
  if (deviceType && deviceType !== "all") {
    where.deviceType = deviceType;
  }

  const outcome = asString(query.outcome);
  if (outcome && outcome !== "all") {
    where.outcome = outcome;
  }

  const userId = asString(query.userId);
  if (userId && userId !== "all") {
    where.userId = userId;
  }

  const userRole = asString(query.userRole);
  if (userRole && userRole !== "all") {
    where.userRole = userRole.toUpperCase();
  }

  const targetType = asString(query.targetType);
  if (targetType && targetType !== "all") {
    where.targetType = targetType;
  }

  const category = asString(query.category) as AuditCategoryKey | undefined;
  if (category && CATEGORY_FILTERS[category]) {
    and.push(CATEGORY_FILTERS[category]);
  }

  const rawFrom = asString(query.from);
  const rawTo = asString(query.to);
  const fromDate = rawFrom ? parseAuditDayBoundary(rawFrom, "start") : null;
  const toDate = rawTo ? parseAuditDayBoundary(rawTo, "end") : null;
  if (fromDate || toDate) {
    where.createdAt = {};
    if (fromDate) where.createdAt.gte = fromDate;
    if (toDate) where.createdAt.lte = toDate;
  }

  const search = asString(query.search);
  if (search) {
    where.OR = [
      { userName: { contains: search, mode: "insensitive" } },
      { userRole: { contains: search, mode: "insensitive" } },
      { target: { contains: search, mode: "insensitive" } },
      { targetType: { contains: search, mode: "insensitive" } },
      { details: { contains: search, mode: "insensitive" } },
      { ipAddress: { contains: search, mode: "insensitive" } },
      { browser: { contains: search, mode: "insensitive" } },
      { os: { contains: search, mode: "insensitive" } },
      { deviceType: { contains: search, mode: "insensitive" } },
      { network: { contains: search, mode: "insensitive" } },
      { user: { username: { contains: search, mode: "insensitive" } } },
    ];
  }

  if (and.length > 0) {
    where.AND = and;
  }

  return where;
}
