/**
 * ATLAS `/subjects` response schema (subject-classification contract).
 *
 * The envelope and every new classification field are optional so SMART keeps
 * working with older ATLAS releases. Present fields must have the declared
 * type; null is treated as "unknown" and is tolerated.
 */

import { z } from "zod";

/**
 * ATLAS subject catalog versions this build understands.
 *
 * ATLAS now derives the version from the catalog contents:
 *   `c<count>-<12hex>` (e.g. `c27-a4dc6d54174c`)
 * The legacy `"2026.1"` literal is still accepted for older releases.
 */
export const SUPPORTED_ATLAS_CATALOG_VERSIONS = ["2026.1"] as const;

const DERIVED_ATLAS_CATALOG_VERSION = /^c\d+-[0-9a-f]{12}$/i;

export function isSupportedAtlasCatalogVersion(version: unknown): version is string {
  if (typeof version !== "string") return false;
  const value = version.trim();
  if ((SUPPORTED_ATLAS_CATALOG_VERSIONS as readonly string[]).includes(value)) return true;
  return DERIVED_ATLAS_CATALOG_VERSION.test(value);
}

const optionalNullableString = z.string().min(1).nullable().optional();

const isoDateString = z
  .string()
  .min(1)
  .refine((value) => !Number.isNaN(Date.parse(value)), {
    message: "classificationUpdatedAt must be an ISO timestamp",
  });

export const atlasLearningAreaSchema = z.object({
  code: z.string().min(1),
  label: z.string().min(1),
});

export const atlasSubjectSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  code: z.string().min(1),
  name: z.string().min(1).optional(),
  isActive: z.boolean().optional(),
  // Existing rotation fields (consumed elsewhere; accepted here so one
  // per-subject parse can validate the whole object).
  rotationTermGroupId: optionalNullableString,
  rotationTermRank: z.number().int().nullable().optional(),
  outputLabel: optionalNullableString,
  // Subject classification contract.
  gradingProfile: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{2,49}$/)
    .nullable()
    .optional(),
  programCodes: z.array(z.string().min(1)).nullable().optional(),
  isCoreCurriculum: z.boolean().nullable().optional(),
  learningArea: atlasLearningAreaSchema.nullable().optional(),
  effectiveFrom: optionalNullableString,
  classificationUpdatedAt: isoDateString.nullable().optional(),
  gradeLevels: z.array(z.number().int().min(1).max(12)).nullable().optional(),
  componentOf: optionalNullableString,
  displayOrder: z.number().int().nullable().optional(),
});

export const atlasSubjectsEnvelopeSchema = z.object({
  subjectCatalogVersion: z.string().min(1).nullable().optional(),
  subjects: z.array(z.unknown()),
});

export type AtlasSubjectPayload = z.infer<typeof atlasSubjectSchema>;
export type AtlasSubjectsEnvelope = z.infer<typeof atlasSubjectsEnvelopeSchema>;
