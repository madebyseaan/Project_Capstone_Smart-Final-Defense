/**
 * atlas.ts — Zod schemas for ATLAS Annual Teaching Load contract validation.
 *
 * Enforces the ATLAS Annual Teaching Load Integration contract:
 *  - Correct school + year scope
 *  - isActiveSchoolYear must be true
 *  - state ∈ {EMPTY, POPULATED}
 *  - version is a positive integer
 *  - No duplicate (subjectId, sectionId) pairs
 *
 * @see smart-annual-teaching-load-integration-handoff-2026-09-07.md
 */

import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

const positiveInt = z.number().int().positive();

// ---------------------------------------------------------------------------
// Effective payload sub-schemas
// ---------------------------------------------------------------------------

const atlasEffectiveSourceSchema = z.object({
  schoolId: positiveInt,
  schoolYearId: positiveInt,
  state: z.enum(['EMPTY', 'POPULATED']),
  version: positiveInt,
  initializedAt: z.string().min(1),
  updatedAt: z.string().min(1),
  isActiveSchoolYear: z.boolean(),
});

export const atlasEffectiveAssignmentSchema = z.object({
  subjectId: positiveInt,
  sectionId: positiveInt,
  facultyId: positiveInt,
  facultyName: z.string().optional(),
  specializationCode: z.string().nullable().optional(),
  specializationLabel: z.string().nullable().optional(),
  // Phase 1A cover visibility: keep the raw object so the tolerant adapter
  // (lib/atlasCover.ts) decides what it means. Unknown shapes must reach the
  // log, never the UI. `role` is pass-through only.
  coveredBy: z.unknown().optional(),
  role: z.string().nullable().optional(),
});

const atlasCoverageTotalsSchema = z.object({
  assignedPairs: z.number().int().min(0),
  activeAssignedPairs: z.number().int().min(0),
  realFacultyAssignedPairs: z.number().int().min(0),
  syntheticPlaceholderPairs: z.number().int().min(0),
  rawAssignedPairs: z.number().int().min(0),
  totalPairs: z.number().int().min(0),
  unassignedPairs: z.number().int().min(0),
  rawUnassignedPairs: z.number().int().min(0),
}).passthrough();

// Departures (contract 2026-12-01). Kept tolerant: the adapter in
// lib/atlasDepartures.ts decides what is usable and skips the rest by name.
const atlasDepartureClassSchema = z.object({
  subjectId: positiveInt.optional(),
  sectionId: positiveInt.optional(),
  toFacultyId: positiveInt.nullable().optional(),
  toFacultyExternalId: z.union([z.string(), z.number()]).nullable().optional(),
}).passthrough();

const atlasDepartureSchema = z.object({
  facultyId: positiveInt.optional(),
  facultyExternalId: z.union([z.string(), z.number()]).nullable().optional(),
  reason: z.string().optional(),
  on: z.string().min(1),
  state: z.string().optional(),
  classes: z.array(atlasDepartureClassSchema).optional(),
}).passthrough();

// ---------------------------------------------------------------------------
// Top-level effective response schema (with duplicate-key validation)
// ---------------------------------------------------------------------------

export const atlasEffectiveTeachingLoadSchema = z.object({
  source: atlasEffectiveSourceSchema,
  assignments: z.array(atlasEffectiveAssignmentSchema),
  coverageTotals: atlasCoverageTotalsSchema,
  departures: z.array(atlasDepartureSchema).optional(),
}).superRefine((data, ctx) => {
  // Reject duplicate (subjectId, sectionId) keys
  const seen = new Set<string>();
  for (const [i, a] of data.assignments.entries()) {
    const key = `${a.subjectId}:${a.sectionId}`;
    if (seen.has(key)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate ownership key (subjectId=${a.subjectId}, sectionId=${a.sectionId})`,
        path: ['assignments', i],
      });
    }
    seen.add(key);
  }
});

export type AtlasEffectivePayload = z.infer<typeof atlasEffectiveTeachingLoadSchema>;

// ---------------------------------------------------------------------------
// Scope validator — enforces school/year/active invariants post-parse
// ---------------------------------------------------------------------------

export interface AtlasScopeConstraints {
  schoolId: number;
  schoolYearId: number;
}

/**
 * Validates the parsed payload against the expected scope.
 * Returns null on success, or a rejection reason string.
 */
export function validateAtlasScope(
  payload: AtlasEffectivePayload,
  constraints: AtlasScopeConstraints,
): string | null {
  const s = payload.source;

  if (s.schoolId !== constraints.schoolId) {
    return `Wrong school: got ${s.schoolId}, expected ${constraints.schoolId}`;
  }
  if (s.schoolYearId !== constraints.schoolYearId) {
    return `Wrong school year: got ${s.schoolYearId}, expected ${constraints.schoolYearId}`;
  }
  if (!s.isActiveSchoolYear) {
    return `Inactive school year (schoolYearId=${s.schoolYearId})`;
  }

  return null;
}
