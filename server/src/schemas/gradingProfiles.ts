/**
 * Zod schemas for the admin grading-profile configuration API (D3).
 */

import { z } from "zod";

export const gradingProfileKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{2,49}$/, "Profile key must match ^[A-Z][A-Z0-9_]{2,49}$.");

const weightsShape = {
  writtenWorkWeight: z.number().int().min(0).max(100),
  performanceTaskWeight: z.number().int().min(0).max(100),
  quarterlyAssessWeight: z.number().int().min(0).max(100),
  templateGroup: z.enum(["CORE", "PERFORMANCE"]),
};

export const gradingProfileCreateSchema = z.object({
  body: z
    .object({
      key: gradingProfileKeySchema,
      schoolYear: z.string().min(1, "schoolYear is required."),
      ...weightsShape,
    })
    .refine(
      (value) =>
        value.writtenWorkWeight + value.performanceTaskWeight + value.quarterlyAssessWeight === 100,
      { message: "Weights must sum to exactly 100.", path: ["writtenWorkWeight"] },
    ),
});

export const gradingProfileUpdateSchema = z.object({
  params: z.object({
    id: z.string().min(1, "id is required."),
  }),
  body: z
    .object(weightsShape)
    .refine(
      (value) =>
        value.writtenWorkWeight + value.performanceTaskWeight + value.quarterlyAssessWeight === 100,
      { message: "Weights must sum to exactly 100.", path: ["writtenWorkWeight"] },
    ),
});
