import { z } from "zod";
import { AUDIT_CATEGORY_KEYS, isValidAuditDate } from "../lib/auditQuery";

/**
 * Query contract for the admin audit log list and CSV export.
 *
 * Values are normalized to the shape `buildAuditLogWhere` expects:
 * - action / severity / userRole: uppercase (the Prisma enums are uppercase)
 * - outcome: lowercase ("success" | "failure")
 * - limit/offset: coerced integers; limit is clamped to 200, never rejected
 * - from/to: a date-only local day or a full ISO instant
 */
const uppercase = (value: unknown): unknown =>
  typeof value === "string" ? value.toUpperCase() : value;

const actionSchema = z.preprocess(
  uppercase,
  z.enum(["CREATE", "UPDATE", "DELETE", "LOGIN", "LOGOUT", "CONFIG", "VIEW", "EXPORT", "ALL"]).optional(),
);

const severitySchema = z.preprocess(
  uppercase,
  z.enum(["INFO", "WARNING", "CRITICAL", "ALL"]).optional(),
);

const userRoleSchema = z.preprocess(
  uppercase,
  z.enum(["ADMIN", "TEACHER", "REGISTRAR", "SYSTEM", "UNKNOWN", "ALL"]).optional(),
);

const outcomeSchema = z.enum(["success", "failure", "all"]).optional();

const categorySchema = z
  .union([z.enum(AUDIT_CATEGORY_KEYS), z.literal("all")])
  .optional();

const dateSchema = z
  .string()
  .trim()
  .max(40)
  .refine(isValidAuditDate, "Invalid date (use YYYY-MM-DD or an ISO timestamp)")
  .optional();

export const auditLogQuerySchema = z.object({
  query: z.object({
    action: actionSchema,
    severity: severitySchema,
    network: z.string().max(40).optional(),
    deviceType: z.string().max(20).optional(),
    outcome: outcomeSchema,
    userId: z.string().max(40).optional(),
    userRole: userRoleSchema,
    targetType: z.string().max(60).optional(),
    category: categorySchema,
    from: dateSchema,
    to: dateSchema,
    search: z.string().max(200).optional(),
    limit: z
      .coerce
      .number()
      .int("limit must be an integer")
      .min(1, "limit must be at least 1")
      .transform((value) => Math.min(value, 200))
      .optional(),
    offset: z.coerce.number().int("offset must be an integer").min(0, "offset cannot be negative").optional(),
  }),
});

export type AuditLogQueryInput = z.infer<typeof auditLogQuerySchema>["query"];
