# PLAN — Subject Classification & Grading Weight Fixes

| Field | Value |
|---|---|
| **Date** | 2026-11-28 |
| **Status** | Orchestrator plan — ready for workhorse session |
| **Owner** | SMART (implementation) |
| **Scope** | Subject classification, versioned grading profiles, historical-grade safety, ATLAS ingestion, admin review, cleanup |
| **Related** | `docs/ATLAS-SUBJECT-CLASSIFICATION-HANDOFF-2026-11-28.md`, `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md`, `docs/ATLAS-SUBJECT-CLASSIFICATION-FOLLOWUP-2026-11-28.md`, `docs/GRADING-SYSTEM-STATUS.md`, `docs/PROGRAM-SUPPORT-PLAN.md`, `docs/AIMS/PLAN_AIMS_SUBJECT_GRADING_WEIGHTS_2026-11-18.md`, `AGENTS.md` |

---

## 1. Purpose

This plan fixes the SMART-side gaps found while drafting the ATLAS subject-classification
handoff. It is written so a separate workhorse session can execute it without re-deriving the
analysis.

The work is split into tracks:

| Track | Starts when | Purpose |
|---|---|---|
| **A. Immediate safety** | Now | Stop historical-grade damage and fix known grading-config bugs |
| **B. Schema & resolver** | Now, behind a flag | Versioned grading profiles and a single weight resolver |
| **C. ATLAS ingestion** | After ATLAS emits the new fields | Consume declared classification, flag drift |
| **D. Admin UI & observability** | After B/C | Review, approve, and monitor classifications |
| **E. Backfill & dual-read** | After B/C | Migrate data, run dual-read, switch authority |
| **F. Cutover & cleanup** | After one dual-read period | Remove legacy inference and dead code |

**Do not change default grading behavior until ATLAS confirms the contract.** Tracks A and B
can proceed immediately because they do not depend on ATLAS data. Track C waits for ATLAS.

---

## 2. Decisions already made

| Decision | Value |
|---|---|
| Ownership model | ATLAS declares classification facts; SMART owns versioned numeric profiles |
| Profile key style | Policy-era keys: `CORE_2026`, `MAPEH_2026`, `TLE_2026` |
| Future policy | New key (`CORE_2028`); never redefine an existing key |
| Special-program weights | School supplementary policy under DO 015; school head/division confirms |
| `MATH_SCIENCE` | Retired for current years; DO 015 puts Math and Science at 20/50/30 |
| Default runtime mode | `LEGACY` until ATLAS is ready; then `DUAL`; then `ATLAS` |
| Historical years | **Freeze.** Do not recompute pre-2026-2027 grades (Decision DEC-0) |
| Dual-read duration | **One full term**, then switch to `ATLAS` (Decision DEC-5) |

### 2.1 ATLAS response (2026-11-28)

ATLAS accepted the contract in principle and is building Phase 1 now. The full reply is at
`docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md`.

| Item | ATLAS answer | Plan impact |
|---|---|---|
| Catalog origin | ATLAS is authoritative; it does not mirror EnrollPro | No change to the ownership model |
| Profile keys | `CORE_2026` / `MAPEH_2026` / `TLE_2026` accepted | Keep the versioned-key design |
| Phase 1 | ATLAS cleared Phase 2 to start on 2026-11-28 | Track C is unblocked; start after the resolver |
| Coverage | ATLAS expects 100% of active G7–G10 subjects in the same release | Phase 3 gate is realistic |
| Contract version | `subjectCatalogVersion: "2026.1"`; missing/unknown → fall back | Add version handling to Track C |
| `gradeLevels` | ATLAS sends `int[]`; SMART may keep internal grade-suffixed rows; no base-code migration. Read `gradeLevels` as authoritative, create only listed grades, retire dropped grades; SMART→ATLAS always sends the base code | **Resolved — see §2.2** |
| `programCodes` | `[]` = all programs; `["REGULAR"]` = regular-only. ATLAS corrected its first cut | **Resolved — see §2.2** |
| `componentOf` | `null` in Phase 1; ATLAS models MAPEH as one subject | Keep component grouping as legacy fallback only |
| `SPFL_*` / `SPJ_*` / `SPR_*` | ATLAS emits **no** `gradingProfile`; never guesses `CORE` | SMART must flag `needsReview`, not infer |
| Special programs | SPA/SPS/STE profiles are provisional school policy | Keep school-head confirmation gate |
| `isActive: false` | Archive for scheduling, keep history, never delete | Matches current SMART behavior |
| Grade scope | ATLAS covers G7–G10 only; no SHS in this endpoint | No SHS work in this plan |

### 2.2 Resolved — `gradeLevels` and `programCodes` (2026-11-28)

ATLAS confirmed the compatibility approach and corrected its `programCodes` rule. Full text in
the addendum of `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md`.

**Grade-suffixed rows are approved.** ATLAS emits one subject with `gradeLevels[]`; SMART may
store one internal row per grade (`SCI_BIO7` … `SCI_BIO10`). The suffix is SMART-internal and
ATLAS will never emit it. Three conditions:

1. **SMART → ATLAS always sends the base code.** ATLAS does not resolve `SCI_BIO7`; if a grade
   is needed, send it as a field, not as part of the code.
2. **`gradeLevels` is authoritative both ways.** Create an internal row only for a grade ATLAS
   lists. When ATLAS drops a grade, retire the internal row: keep it for history, stop offering
   it for new assignments.
3. **No base-code-only migration.** The existing grade-suffixed model stays.

**`programCodes` is corrected.** `[]` = all programs. A regular-only subject emits
`["REGULAR"]`, not `[]`.

| Scopes in ATLAS | `programCodes` |
|---|---|
| REGULAR + SPA + SPS + STE | `[]` |
| REGULAR only | `["REGULAR"]` |
| SPA only | `["SPA"]` |
| SPA + SPS | `["SPA", "SPS"]` |

Live catalog examples: every core subject (FIL, ENG, MATH, SCI_BIO, SCI_CHEM, SCI_ES, AP, ESP,
HG, MAPEH, TLE) emits `[]`; `SPA_SPEC` → `["SPA"]`; `SPS_SPEC` → `["SPS"]`; `STE_*` → `["STE"]`;
`DEVL_READING` → `["SPA","SPS"]`.

**`HG` is confirmed non-promotional.** `isCoreCurriculum: false`, `CORE_2026` profile. Treat it
as a form row that does not drive promotion, matching current behavior.

### 2.3 Phase 2 greenlit — rotating Science and unclassified codes (2026-11-28)

ATLAS cleared Phase 2 to start now: read/store `classificationSource: ATLAS`, flag unknowns as
`needsReview`, and log mismatches against prefix inference.

Two classification rules:

1. **Rotating Science branches are core, not program extras.** `SCI_BIO`, `SCI_CHEM`, and
   `SCI_ES` are each one term of one Science class. They are `isCoreCurriculum: true`,
   `programCodes: []`, and follow `CORE_2026`. Rotation metadata handles term placement. Do not
   classify them as STE or special-program subjects.
2. **`SPFL_*`, `SPJ_*`, `SPR_*` still have no profile on purpose.** ATLAS will not guess. SMART
   keeps the current fallback and flags them `needsReview` until the school classifies them.

---

## 3. Problem inventory

| ID | Problem | Impact | Severity | Depends on ATLAS? |
|---|---|---|---|---|
| G1 | Subject type is guessed from code prefix, only when the row is created | New code silently becomes `CORE` with wrong weights | High | No |
| G2 | `GradingConfig` is global; profiles are not effective-dated | A future weight change can rewrite historical grades | High | No |
| G3 | `realignStoredGrades()` calls `recomputeStoredGrades()` with no school-year filter | Any weight/transmutation edit recomputes archived years | High | No |
| G4 | `seed.ts` deletes `GradingConfig` but does not recreate it | MAPEH/TLE fall back to 20/50/30 until admin opens Grading Config | High | No |
| G5 | `SubjectWeightsPanel` dedupes by base code (`SCI_BIO7` → `SCI_BIO`) | Grade-specific overrides cannot be managed reliably | Medium | No |
| G6 | GradingConfig UI groups CORE+MATH_SCIENCE and MAPEH+TLE but saves only one | Hidden sibling keeps old values | Medium | No |
| G7 | `MATH_SCIENCE` enum/config is unused under DO 015 | Dead configuration, misleading UI | Low | No |
| G8 | Startup `reclassifySpecialProgramSubjects()` only fixes SPA/SPS `CORE → MAPEH` | Other misclassifications remain; console-only, no audit | Medium | No |
| G9 | No `classificationSource` / `needsReview` on `Subject` | Drift between ATLAS and SMART is invisible | High | Partly |
| G10 | ATLAS new fields are not consumed; no diff or audit | Corrections never reach existing subjects | High | Yes |
| G11 | SF10 names/order, ECR template group, program colors are hardcoded | Adding a program touches several files | Medium | Partly |
| G12 | SPA/SPS/STE weights are not explicitly in DO 015 | Unconfirmed policy applied silently | High | No (school decision) |
| G13 | `computeExamPS` sums available sub-tests without renormalizing | Missing TE understates the exam PS | Medium | No |
| G14 | No per-year profile for DO 8-era grades | Historical years cannot be reproduced if recomputed | High | No |
| G15 | `server/prisma/canonicalGrade.ts` duplicates the resolver | Seed/repair scripts can drift from runtime | Medium | No |
| G16 | ECR template selection uses `subject.type` | Will break when profile keys replace type | Medium | No |
| G17 | AIMS/advisory APIs expose only `type` | Consumers cannot see the declared profile | Low | Partly |
| G18 | No health counters for unclassified subjects | Problems surface only after grades are wrong | Medium | No |
| G19 | ATLAS sends `gradeLevels`; SMART appends the section grade and never retires dropped grades | Catalog gaps / stale assignable subjects | High | Yes |
| G20 | `subjectCatalogVersion` is not parsed | An incompatible future payload could be trusted silently | Medium | Yes |
| G21 | ATLAS emits no `gradingProfile` for unknown codes | SMART's legacy fallback still yields `CORE`; must flag `needsReview` instead | High | Yes |
| G22 | No retirement flag when ATLAS drops a grade from `gradeLevels` | Dropped subject stays selectable for new assignments | Medium | Yes |

---

## 4. Target design

### 4.1 Data model

Add to `Subject` (all nullable/additive):

```prisma
enum ClassificationSource {
  ATLAS
  INFERRED
  ADMIN
}

model Subject {
  // existing fields...
  gradingProfileKey         String?              // effective key, e.g. "CORE_2026"
  declaredGradingProfileKey String?              // ATLAS-declared key, pending approval
  programCodes              String[] @default([])
  isCoreCurriculum          Boolean?
  learningAreaCode          String?
  learningAreaLabel         String?
  componentOf               String?
  displayOrder              Int?
  classificationSource      ClassificationSource @default(INFERRED)
  classificationUpdatedAt   DateTime?
  classificationSyncedAt    DateTime?
  needsReview               Boolean @default(false)
  needsReviewReason         String?
  effectiveFrom             String?              // SY label from ATLAS, e.g. "2026-2027"
  retiredAt                 DateTime?             // ATLAS dropped this grade; keep history, stop assigning
  retiredReason             String?
  atlasClassification       Json?                // last ATLAS payload for audit/diff
}
```

New table:

```prisma
model GradingProfile {
  id                    String   @id @default(cuid())
  key                   String   // "CORE_2026"
  schoolYear            String   // "2026-2027"
  writtenWorkWeight     Int
  performanceTaskWeight Int
  quarterlyAssessWeight Int
  templateGroup         String   @default("CORE") // CORE | PERFORMANCE
  isDepEdDefault        Boolean  @default(true)
  source                String   @default("SYSTEM") // SYSTEM | ADMIN | ATLAS
  notes                 String?
  createdAt             DateTime @default(now())
  updatedAt             DateTime @updatedAt

  @@unique([key, schoolYear])
  @@index([schoolYear])
}
```

Add to `ClassAssignment`:

```prisma
model ClassAssignment {
  // existing fields...
  gradingProfileKey String? // snapshot for this class + school year
}
```

Rationale: `Subject` is global, but a class assignment is school-year scoped. Snapshotting the
profile key on the assignment keeps historical class records readable with the weights that
applied when the class was created. ATLAS can change the subject's current classification
without changing last year's ledger.

Notes:

- Do **not** add a foreign key from `Subject.gradingProfileKey` to `GradingProfile.key`;
  the profile is unique per school year, while the subject key is global.
- Keep `Subject.type` and `GradingConfig` as the legacy fallback for at least one release.
- Do **not** remove `MATH_SCIENCE` yet if any historical data or tests depend on it. Retire it
  in Track F after a data audit.
- When ATLAS drops a grade from `gradeLevels`, set `Subject.retiredAt`; keep the row and its
  historical grades, but exclude it from new assignment options and schedule sync.

### 4.2 Resolution precedence

| Mode | Order |
|---|---|
| `LEGACY` (default) | subject override → `GradingConfig(subject.type)` → generic fallback |
| `DUAL` | compute legacy and profile; **return legacy**; log mismatches |
| `ATLAS` | subject override → `GradingProfile(classAssignment.gradingProfileKey ?? subject.gradingProfileKey, classAssignment.schoolYear)` → legacy config → generic fallback |

Rules:

1. Subject override wins in every mode.
2. The class-assignment snapshot wins over the subject's current key. This keeps historical
   class records stable when ATLAS reclassifies a subject.
3. A missing or unknown profile key never throws; it falls back and sets `needsReview`.
4. The resolver returns the source: `subject-override`, `grading-profile`, `subject-type`,
   `generic-fallback`.
5. The resolver is pure and shared by runtime and seed/repair scripts.

### 4.3 Feature mode

Add to `server/src/config/env.ts` (optional, validated):

```
SUBJECT_CLASSIFICATION_MODE=LEGACY | DUAL | ATLAS
```

Default: `LEGACY`.

- `LEGACY`: current behavior. No profile reads.
- `DUAL`: read profiles, compute both, log mismatches, keep legacy results.
- `ATLAS`: profile is authoritative; legacy is fallback only.

This allows deployment without a code change and instant rollback.

### 4.4 Historical-year policy

Default decision:

- Stored grades for years before the active school year are **immutable**.
- Historical class assignments keep their own `gradingProfileKey` snapshot (or legacy
  fallback), so a current-year reclassification does not change last year's ledger.
- Historical reads must use stored `initialGrade` / `quarterlyGrade` (and stored PS) rather
  than re-resolving weights from today's config. Audit the ledger read path in Track A.
- `recomputeStoredGrades()` requires an explicit scope:
  - `{ schoolYear: "2026-2027" }` — normal admin changes.
  - `{ schoolYears: ["2025-2026", "2026-2027"] }` — explicit, audited.
  - `{ allYears: true }` — dangerous, requires a separate admin action and audit.
- No caller may silently recompute all years.

If the school later wants to correct pre-2026-2027 calculations, that is a separate approved
remediation project (see Decision DEC-0).

---

## 5. Work breakdown

### Track A — Immediate safety (start now)

| ID | Task | Files | Acceptance | Tests |
|---|---|---|---|---|
| **A1** | Add `SUBJECT_CLASSIFICATION_MODE` env parsing with `LEGACY` default | `server/src/config/env.ts`, `server/src/config/services.ts` (if needed) | Invalid value fails fast with a clear message; default is `LEGACY` | Unit: valid/invalid values |
| **A2** | Scope `realignStoredGrades()` to the active school year; add explicit all-years recompute | `server/src/routes/admin-sub/grading.ts`, `server/src/lib/gradeRecalc.ts` | Weight/transmutation edits affect only active SY by default; all-years requires explicit option + audit | Integration: two SYs, assert only active changes |
| **A3** | Ensure `GradingConfig` rows exist at startup and after seed/wipe | `server/src/lib/gradingConfig.ts` (new), `server/src/index.ts`, `server/prisma/seed.ts`, `server/scripts/seed-offline-fixtures.ts` | Fresh seed → CORE/MAPEH/TLE rows exist; MAPEH resolves 20/60/20 without opening admin UI | Unit + seed test |
| **A4** | Fix `SubjectWeightsPanel` dedupe by base code | `src/pages/admin/components/SubjectWeightsPanel.tsx` | `SCI_BIO7` and `SCI_BIO8` are separate rows; grade-specific overrides editable | Component/API test or manual checklist |
| **A5** | Fix GradingConfig group save divergence | `src/pages/admin/GradingConfig.tsx` | Either show CORE/MATH_SCIENCE and MAPEH/TLE separately, or save both siblings atomically | UI test / manual checklist |
| **A6** | Add classification audit script | `server/prisma/audit-subject-classification.ts` (new) | Prints subjects by type, code prefix, profile key, active assignments, grade counts, unknown prefixes, program mismatches; `--json` and `--school-year` | Script run on test DB |
| **A7** | Add classification health counters (legacy data) | `server/src/lib/systemHealth.ts`, admin health response | Counts: subjects, missing profile, needs review, unknown prefix, program mismatch | Unit test |
| **A8** | Verify exam completeness behavior | `server/src/lib/examMath.ts`, `server/src/lib/gradeCompleteness.ts` | Confirm whether missing ST1/ST2/TE is blocked; if not, add a warning or renormalization rule | Unit: missing TE, missing ST2 |
| **A9** | Audit historical read paths for weight resolution | `server/src/routes/grades-sub/*`, `src/pages/teacher/components/ClassRecord*`, `src/pages/registrar/components/*` | Archived-year views use stored `initialGrade`/`quarterlyGrade`; no silent re-resolution with current config | Manual + targeted reading |

**A2 detail (important):**

- Change `realignStoredGrades(context, options?: { schoolYear?: string; allYears?: boolean })`.
- Default `schoolYear` = active school year.
- Call `recomputeStoredGrades({ schoolYear })`.
- For transmutation-table edits, default to active year only. Add an admin "Recompute all
  years" action with a typed confirmation and `AuditSeverity.CRITICAL`.
- Update all call sites in `grading.ts`.

**A3 detail:**

- `ensureGradingConfigs()` upserts the four current rows:
  - CORE 20/50/30
  - MATH_SCIENCE 20/50/30 (keep until Track F)
  - MAPEH 20/60/20
  - TLE 20/60/20
- Call at startup and after `seed.ts` cleanup.
- Do not overwrite admin-customized rows (`isDepEdDefault === false`).

### Track B — Schema, profiles, resolver (start now, behind `LEGACY`)

| ID | Task | Files | Acceptance | Tests |
|---|---|---|---|---|
| **B0.1** | Keep `GradingProfile` in the academic wipe allow-list | `server/scripts/wipe-academic.ts` | Add `GradingProfile` to `allowed` and the KEEP summary; `wipe-academic` succeeds with profiles present | Script dry-run/test |
| **B1** | Prisma migration: `ClassificationSource`, Subject fields, `GradingProfile` | `server/prisma/schema.prisma`, `server/prisma/migrations/<timestamp>_subject_classification_profiles/migration.sql` | `prisma generate` succeeds; migration is additive; existing rows keep working | Migration on test DB |
| **B2** | Seed 2026-2027 profiles | `server/src/lib/gradingProfiles.ts` (new), `server/prisma/seed.ts`, startup ensure | `CORE_2026` 20/50/30; `MAPEH_2026` 20/60/20; `TLE_2026` 20/60/20 | Unit/seed test |
| **B3** | Extract shared pure resolver | `server/src/lib/gradingWeightsCore.ts` (new), `server/src/routes/grades-sub/helpers.ts`, `server/prisma/canonicalGrade.ts` | Runtime and scripts use the same precedence; no duplicated logic | Unit: all precedence branches |
| **B4** | Add mode-aware resolver | `server/src/lib/gradingWeights.ts` (new or same as B3) | `LEGACY` behavior unchanged; `DUAL` logs mismatch; `ATLAS` uses profile with fallback | Unit: 3 modes × 4 precedence cases |
| **B5** | Backfill current-year profile keys | `server/prisma/backfill-subject-classification.ts` (new) | CORE→`CORE_2026`, MAPEH→`MAPEH_2026`, TLE→`TLE_2026`, MATH_SCIENCE→`CORE_2026`; set `ClassAssignment.gradingProfileKey` for active-year assignments; `source=INFERRED`; idempotent; `--dry-run`/`--apply` | Run twice, no changes on second run |
| **B6** | ECR template group helper | `server/src/lib/gradingProfiles.ts`, `server/src/lib/ecrExport.ts` | Profile `templateGroup` selects CORE vs PERFORMANCE template; legacy fallback for null profile | Unit + existing `ecr-export-weights` |
| **B7** | Additive API fields | `server/src/routes/advisory.ts`, `server/src/lib/advisoryStudentGrades.ts`, `server/src/routes/admin-sub/grading.ts`, `server/src/routes/integration-sub/aimsGradingWeights.ts`, `src/lib/api.ts` | Responses include `gradingProfile`, `learningArea`, `programCodes`, `classificationSource`; `type`/`subjectType` kept | API/unit tests |
| **B8** | Update seed/repair scripts | `server/prisma/seed-grades.ts`, `server/prisma/seed-grades-term.ts`, `server/prisma/seed-teacher-scores.ts`, `server/scripts/realign-seeded-grades.ts`, `server/prisma/recompute-stale-grades.ts`, `server/prisma/check-grade-alignment.ts` | All use the shared resolver; no hardcoded fallback drift | Script smoke tests |

**B1 migration sketch:**

```sql
CREATE TYPE "ClassificationSource" AS ENUM ('ATLAS', 'INFERRED', 'ADMIN');

ALTER TABLE "Subject"
  ADD COLUMN "gradingProfileKey" TEXT,
  ADD COLUMN "declaredGradingProfileKey" TEXT,
  ADD COLUMN "programCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "isCoreCurriculum" BOOLEAN,
  ADD COLUMN "learningAreaCode" TEXT,
  ADD COLUMN "learningAreaLabel" TEXT,
  ADD COLUMN "componentOf" TEXT,
  ADD COLUMN "displayOrder" INTEGER,
  ADD COLUMN "classificationSource" "ClassificationSource" NOT NULL DEFAULT 'INFERRED',
  ADD COLUMN "classificationUpdatedAt" TIMESTAMP(3),
  ADD COLUMN "classificationSyncedAt" TIMESTAMP(3),
  ADD COLUMN "needsReview" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "needsReviewReason" TEXT,
  ADD COLUMN "effectiveFrom" TEXT,
  ADD COLUMN "retiredAt" TIMESTAMP(3),
  ADD COLUMN "retiredReason" TEXT,
  ADD COLUMN "atlasClassification" JSONB;

ALTER TABLE "ClassAssignment" ADD COLUMN "gradingProfileKey" TEXT;

CREATE TABLE "GradingProfile" (
  "id" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "schoolYear" TEXT NOT NULL,
  "writtenWorkWeight" INTEGER NOT NULL,
  "performanceTaskWeight" INTEGER NOT NULL,
  "quarterlyAssessWeight" INTEGER NOT NULL,
  "templateGroup" TEXT NOT NULL DEFAULT 'CORE',
  "isDepEdDefault" BOOLEAN NOT NULL DEFAULT true,
  "source" TEXT NOT NULL DEFAULT 'SYSTEM',
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GradingProfile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GradingProfile_key_schoolYear_key"
  ON "GradingProfile"("key", "schoolYear");
CREATE INDEX "GradingProfile_schoolYear_idx"
  ON "GradingProfile"("schoolYear");
```

**B3 resolver signature (proposed):**

```ts
export type WeightSource =
  | "subject-override"
  | "grading-profile"
  | "subject-type"
  | "generic-fallback";

export interface ResolveWeightsInput {
  subject: {
    type: string;
    writtenWorkWeight: number | null;
    perfTaskWeight: number | null;
    quarterlyAssessWeight: number | null;
    gradingProfileKey?: string | null;
  };
  classAssignment: {
    gradingProfileKey?: string | null;
  };
  schoolYear: string;
  profiles: Array<{
    key: string;
    schoolYear: string;
    writtenWorkWeight: number;
    performanceTaskWeight: number;
    quarterlyAssessWeight: number;
  }>;
  legacyConfigs: Array<{
    subjectType: string;
    writtenWorkWeight: number;
    performanceTaskWeight: number;
    quarterlyAssessWeight: number;
  }>;
  mode: "LEGACY" | "DUAL" | "ATLAS";
}

export function resolveWeights(input: ResolveWeightsInput): {
  ww: number;
  pt: number;
  qa: number;
  source: WeightSource;
  profileKey: string | null;
  mismatch?: { legacy: { ww: number; pt: number; qa: number }; profile: { ww: number; pt: number; qa: number } };
};
```

**B4 mode behavior:**

- `LEGACY`: compute legacy only.
- `DUAL`: compute legacy and profile; return legacy; attach `mismatch` when both exist and
  differ; log once per subject/school year (avoid log spam).
- `ATLAS`: return profile when found; otherwise legacy; set `needsReview` at sync time, not in
  the hot path.

### Track C — ATLAS ingestion (Phase 2 unblocked 2026-11-28)

> **C2 is split.** C2a ingests fields and flags (complete). C2b covers `gradeLevels`
> expansion/retirement. C3 covers schedule sync and retired-row filters. D1/D2 cover the
> approval API/UI.

| ID | Task | Files | Acceptance | Tests |
|---|---|---|---|---|
| **C0** | Implement agreed `gradeLevels` rules | `server/src/lib/atlasSync.ts`, `server/src/lib/subjectClassification.ts` | Create only grades listed by ATLAS; retire dropped grades; SMART→ATLAS sends base code; no base-code migration | Integration |
| **C1** | Zod schema for ATLAS classification fields | `server/src/schemas/atlasSubject.ts` (new) or `server/src/schemas/atlas.ts` | Optional fields; `subjectCatalogVersion`; `gradeLevels: int[]`; unknown profile key allowed; bad types rejected; `effectiveFrom` accepts SY label or ISO date and normalizes to SY | Unit fixtures |
| **C2** | Consume fields in `atlasSync.ts` | `server/src/lib/atlasSync.ts` | Existing subject: update classification, never name; new subject: create with declared fields; expand/retire internal subjects from `gradeLevels`; new class assignments snapshot the effective profile key; audit changes; continue on one bad subject | Integration fixtures |
| **C2b.1** | Inherit non-promotional / weight overrides on expanded rows | `server/src/lib/subjectGradeLevelsSync.ts` | New grade rows copy `isNonPromotional` from the base row; `HG*` defaults to true; complete subject weight overrides are copied | Unit + integration |
| **C3** | Consume fields in `atlasScheduleSync.ts` | `server/src/lib/atlasScheduleSync.ts` | Auto-created subjects get fallback type + `source=INFERRED` + `needsReview`; respects `gradeLevels` and retired rows; no duplicate logic | Integration |
| **C4** | Reclassification safety | `server/src/lib/atlasSync.ts`, `server/src/lib/gradingProfiles.ts` | If grades exist, store `declaredGradingProfileKey`, keep effective, set `needsReview`; no auto-recompute | Integration: with/without grades |
| **C5** | Program validation | `server/src/lib/atlasSync.ts`, `server/src/lib/subjectClassification.ts` (new) | `[]` = all programs; `["REGULAR"]` = regular-only; assignment to a section outside the list → `PROGRAM_MISMATCH` warning | Integration |
| **C6** | Sync summary + audit | `server/src/lib/atlasSync.ts`, `server/src/lib/logger.ts` | Log counts: created, updated, reclassified, retired, unknownProfile, missingProgram, missingClassification, invalidPayload, skippedInactive | Log assertion / manual |
| **C7** | Idempotency | `server/src/lib/atlasSync.ts` | Re-sync with identical payload produces no writes and no audit entries | Integration |
| **C8** | `needsReview` reasons | `server/src/lib/subjectClassification.ts` | Enum-like strings: `UNKNOWN_PROFILE`, `PROGRAM_MISMATCH`, `MISSING_CLASSIFICATION`, `RECLASSIFICATION_PENDING`, `SPECIAL_PROGRAM_CONFIRMATION`, `ADMIN_OVERRIDE`, `INVALID_PAYLOAD` | Unit |
| **C9** | Catalog version handling | `server/src/lib/atlasSync.ts`, `server/src/schemas/atlasSubject.ts`, `SyncHistory.metadata` | Missing/unknown `subjectCatalogVersion` → fall back to legacy/dual; store the last seen version for health | Unit + integration |
| **C10** | Local fixtures | `server/src/__tests__/fixtures/atlas-subject-classification.json` (new) | Covers the ATLAS acceptance list; swap to `docs/handoffs/smart-subject-classification-fixtures.json` when ATLAS ships it | Fixture tests |
| **C11** | Outbound base-code audit | `server/src/lib/sync/httpClient.ts`, all `atlasPost` call sites | SMART→ATLAS always sends the base code; grade is a separate field, never a code suffix | Search + unit |
| **C12** | Retire dropped grades | `server/src/lib/atlasSync.ts`, `server/src/routes/admin-sub/classAssignments.ts` | Dropped grade → `Subject.retiredAt`; keep history; exclude from new assignment options and schedule sync | Integration |

**C2 rules:**

1. If `gradingProfile` is present and known in `GradingProfile` for the active SY:
   - no grades → apply immediately (`gradingProfileKey = declared`, clear review).
   - grades → store `declaredGradingProfileKey`, keep `gradingProfileKey`, set
     `RECLASSIFICATION_PENDING`.
2. If `gradingProfile` is present but unknown:
   - store `declaredGradingProfileKey`, keep effective, set `UNKNOWN_PROFILE`.
3. If `gradingProfile` is absent:
   - keep existing effective key/type; set `MISSING_CLASSIFICATION` for any active subject,
     not only new ones.
   - for `SPFL_*`, `SPJ_*`, `SPR_*`, always set `needsReview`; ATLAS intentionally emits no
     profile for them.
4. Always update `programCodes`, `isCoreCurriculum`, `learningArea`, `componentOf`,
   `displayOrder`, `effectiveFrom`, `classificationUpdatedAt`, `atlasClassification`,
   `classificationSyncedAt`.
5. Never overwrite `name` or `displayName`.
6. Audit only actual changes.
7. Skip inactive ATLAS subjects for creation; existing rows stay.
8. Special programs: set `SPECIAL_PROGRAM_CONFIRMATION` until the school head/division approves
   the SPA/SPS/STE profile. Clear it through the admin approval flow.
9. `gradeLevels`: create/update only the grades ATLAS lists (`SCI_BIO7` … `SCI_BIO10`). When a
   grade disappears, set `retiredAt` on that internal row: keep grades and history, exclude it
   from new assignments. Never delete the row. Do not create a base-code row unless it already
   exists. The suffix is SMART-internal.
10. `subjectCatalogVersion`: if missing or unknown, do not trust the new fields for computation;
    run the legacy/dual fallback and record a warning. Store the last seen version in
    `SyncHistory.metadata.atlas.subjectCatalogVersion`.
11. `programCodes`: `[]` = all programs; `["REGULAR"]` = regular-only; any other list is an
    explicit allow-list. Validate against the section's program.
12. Outbound: SMART→ATLAS payloads always carry the base code. A grade is a separate field.
    Never send `SCI_BIO7`.
13. Rotating Science branches (`SCI_BIO`, `SCI_CHEM`, `SCI_ES`): `isCoreCurriculum: true`,
    `programCodes: []`, `CORE_2026`. Rotation metadata handles term placement. Never flag them
    as STE or special-program extras.
14. Never overwrite an `ADMIN` override: store `declaredGradingProfileKey`, keep the effective
    key, set `needsReview = ADMIN_OVERRIDE`.

### Track D — Admin UI & observability

| ID | Task | Files | Acceptance | Tests |
|---|---|---|---|---|
| **D1** | Admin classification API | `server/src/routes/admin-sub/subjectClassification.ts` (new), `server/src/routes/admin.ts` | List/filter/detail; approve/reject declared; manual override; bulk approve; provisional special-program confirmation; role-guarded | API tests |
| **D1.1** | Align classification audit entries | `server/src/lib/subjectClassificationSync.ts`, `server/src/lib/subjectGradeLevelsSync.ts` | Use `AuditAction.CONFIG` and `targetType: SubjectClassification` consistently | Existing tests |
| **D1.2** | Bulk approve: one recompute + profile options | `server/src/lib/subjectClassificationReview.ts`, `server/src/routes/admin-sub/subjectClassification.ts` | Apply all approvals first; recompute active SY once at the end; expose `GET /profiles` for the active SY | API tests |
| **D2** | Classification review page | `src/pages/admin/SubjectClassification.tsx` (new), `src/App.tsx`, `src/layouts/AdminLayout.tsx`, `src/lib/api.ts` | Table + filters + detail drawer; approve/reject/override; shows declared vs effective, source, review reason, provisional flag, grade counts | Component/manual |
| **D3** | Profile config UI | `src/pages/admin/GradingProfiles.tsx` (new) or tab in `GradingConfig.tsx` | List by school year; edit weights; sum=100 validation; reset defaults; add profile key; audit | UI/API tests |
| **D3.1** | Clear admin override | `subjectClassificationReview.ts`, `subjectClassification.ts`, `SubjectClassification.tsx` | Admin can clear an ADMIN override: source INFERRED, clear declared/review, keep effective until ATLAS re-declares; audit CRITICAL | API + UI tests |
| **D4** | Health/dashboard card | `server/src/lib/systemHealth.ts`, `src/pages/admin/SystemHealth.tsx` | Shows counts, last sync, and last `subjectCatalogVersion`; links to review page | Unit/manual |
| **D5** | Fix existing UI gaps | `SubjectWeightsPanel.tsx`, `GradingConfig.tsx` | A4/A5 verified in the new UI | Manual checklist |

**D2 offline behavior:** the review page and API read the local database only.

- **EnrollPro offline:** existing sections, students, enrollments, and assignments remain readable. The active school year is resolved from `SystemSettings`/`SchoolYear` in the local DB, not EnrollPro. Data may be stale, but the page does not fail.
- **ATLAS offline:** the last successfully synced classification remains. No new declarations or flags arrive, and `health.lastSubjectCatalogVersion` shows the last successful sync. Approve/reject/override still work on existing local data.
- **Approve/override/recompute:** local DB only. No EnrollPro or ATLAS call.
- **Local config failure:** if no active school year is linked in `SystemSettings`, the API returns an error. That is a local configuration issue, not an offline dependency.

**D1 endpoints:**

```
GET    /api/admin/subject-classification?search=&program=&profile=&needsReview=&page=
GET    /api/admin/subject-classification/:subjectId
POST   /api/admin/subject-classification/:subjectId/approve
POST   /api/admin/subject-classification/:subjectId/reject
PUT    /api/admin/subject-classification/:subjectId/override
POST   /api/admin/subject-classification/bulk-approve
GET    /api/admin/subject-classification/health
```

All endpoints `authenticateToken` + `requireAdmin`. Audit every mutation with
`AuditAction.CONFIG`, entity `SubjectClassification`, severity `WARNING` for reclassification
with grades, `INFO` otherwise.

**Approval semantics:**

- `approve`: move `declaredGradingProfileKey` → `gradingProfileKey`, set source `ATLAS`, clear
  review. If grades exist in the active SY, recompute **active SY only** and log counts.
- `reject`: clear `declaredGradingProfileKey`, keep effective, clear review, audit.
- `override`: set `gradingProfileKey` manually, source `ADMIN`, clear review, audit; recompute
  active SY only.

### Track E — Backfill & dual-read

| ID | Task | Acceptance |
|---|---|---|
| **E0** | Dual-read runbook | `docs/RUNBOOK_SUBJECT_CLASSIFICATION_DUAL_READ.md` (new) | Prerequisites, mode switch, monitoring, one-term duration, ATLAS cutover, rollback | Doc review |
| **E1** | Run `audit-subject-classification.ts` on production snapshot | Report reviewed; unknown prefixes listed |
| **E2** | Run backfill `--dry-run`, review, then `--apply` | 100% of active subjects have a profile or an explicit `MISSING_CLASSIFICATION` flag; no grade changes |
| **E3** | Set `SUBJECT_CLASSIFICATION_MODE=DUAL` | Logs show mismatches; grades unchanged |
| **E4** | Review mismatches with school head/division | SPA/SPS/STE mappings signed off; `SPFL_*`/`SPJ_*`/`SPR_*` classified or explicitly accepted as flagged |
| **E5** | Set `SUBJECT_CLASSIFICATION_MODE=ATLAS` | `subjectCatalogVersion` recognized; grades, SF9/SF10, ECR, AIMS match expected |
| **E6** | Run one full term of dual-read before cleanup | No unresolved mismatches; rollback plan tested |

**Dual-read duration:** one full term (Decision DEC-5, resolved 2026-11-28). Extend only if
mismatches remain.

### Track F — Cutover & cleanup

| ID | Task | Files | Acceptance |
|---|---|---|---|
| **F1** | Remove startup SPA/SPS reclassification patch | `server/src/index.ts` | No startup mutation; audit clean |
| **F2** | Remove prefix inference from creation paths | `server/src/lib/atlasSync.ts`, `atlasScheduleSync.ts` | New subjects require a declared profile or an explicit `MISSING_CLASSIFICATION` flag; legacy fallback only in the resolver |
| **F3** | Remove `MATH_SCIENCE` if unused | `server/prisma/schema.prisma`, migration | Data audit confirms zero subjects/config rows; build passes |
| **F4** | Deprecate/remove `GradingConfig` | `server/prisma/schema.prisma`, `grading.ts`, `helpers.ts` | All years have profiles; legacy fallback removed or read-only |
| **F5** | Replace hardcoded SF10 names/order where covered | `src/pages/registrar/components/sf10Utils.ts`, `SchoolForms` | `learningArea`/`displayOrder` drive rows; fallback retained |
| **F6** | Update docs and `AGENTS.md` file map | `AGENTS.md`, `docs/GRADING-SYSTEM-STATUS.md`, `docs/PROGRAM-SUPPORT-PLAN.md` | Docs match code |
| **F7** | Final verification | — | `pnpm run verify` passes; manual smoke test |

---

## 6. Data migration detail

### 6.1 Current-year backfill (2026-2027)

| Current `Subject.type` | New `gradingProfileKey` | Source |
|---|---|---|
| `CORE` | `CORE_2026` | `INFERRED` |
| `MAPEH` | `MAPEH_2026` | `INFERRED` |
| `TLE` | `TLE_2026` | `INFERRED` |
| `MATH_SCIENCE` | `CORE_2026` | `INFERRED` |

Rules:

- Only fill null `gradingProfileKey`.
- Set `ClassAssignment.gradingProfileKey` for active-year assignments from the resolved
  subject profile; leave historical assignments null so they keep their legacy fallback.
- Do not touch `declaredGradingProfileKey`.
- Do not recompute grades.
- Idempotent.
- `--school-year` optional; default active SY.

### 6.2 Historical years

Default: **do not backfill**. Historical grades stay as stored.

DEC-0 is **freeze**, so historical correction is out of scope for this plan. If the school later
requests it, create a separate approved plan with:

- per-year subject classification (needs a `SubjectClassification` table or equivalent);
- DO 8 profile values (`CORE_2015` 30/50/20, `MATH_SCIENCE_2015` 40/40/20,
  `MAPEH_2015` 20/60/20, `TLE_2015` 20/60/20);
- school approval and audit;
- full before/after grade report.

### 6.3 Profile seed values

| Key | SY | WW | PT | QA | Template | Notes |
|---|---|---|---|---|---|---|
| `CORE_2026` | 2026-2027 | 20 | 50 | 30 | CORE | DO 015 core + STE specializations |
| `MAPEH_2026` | 2026-2027 | 20 | 60 | 20 | PERFORMANCE | MAPEH + SPA/SPS (school policy) |
| `TLE_2026` | 2026-2027 | 20 | 60 | 20 | PERFORMANCE | EPP/TLE |

Historical profiles (not used under DEC-0; listed only if the school later reverses the freeze):

| Key | SY | WW | PT | QA | Template |
|---|---|---|---|---|---|
| `CORE_2015` | ≤2025-2026 | 30 | 50 | 20 | CORE |
| `MATH_SCIENCE_2015` | ≤2025-2026 | 40 | 40 | 20 | CORE |
| `MAPEH_2015` | ≤2025-2026 | 20 | 60 | 20 | PERFORMANCE |
| `TLE_2015` | ≤2025-2026 | 20 | 60 | 20 | PERFORMANCE |

---

## 7. Rollout and rollback

| Step | Action | Rollback |
|---|---|---|
| 1 | Deploy Track A + B with `SUBJECT_CLASSIFICATION_MODE=LEGACY` | Revert deploy; no data change |
| 2 | Run audit + backfill current year | `gradingProfileKey` can be nulled; no grade change |
| 3 | Set `DUAL`; monitor mismatch logs | Set `LEGACY` |
| 4 | Resolve mismatches; set `ATLAS` | Set `DUAL` or `LEGACY` |
| 5 | One full term of dual-read | Keep `ATLAS` or roll back |
| 6 | Cleanup | Restore legacy code from tag; database fields are additive |

Rollback rules:

- Never delete `GradingConfig` or `Subject.type` until Track F is complete.
- Keep `gradingProfileKey` nullable.
- Keep `LEGACY` mode functional for at least one release after `ATLAS` cutover.

---

## 8. Test matrix

| Layer | Cases |
|---|---|
| Unit | Resolver precedence; 3 modes; unknown profile; missing profile; effective year; ECR template group; classification diff; program validation (`[]`, `["REGULAR"]`, explicit lists); `gradeLevels` expansion/retirement; `subjectCatalogVersion` missing/unknown; HG non-promotional |
| Integration | ATLAS sync fixture; reclassification with grades; reclassification without grades; idempotent re-sync; archived subject; dropped grade retires the row; rotation + componentOf; rotating Science stays core (`[]`, `CORE_2026`); unknown code with no profile → `needsReview`; provisional special program; admin approve/reject/override |
| Regression | `ecr-export-weights`, `aims-grading-weights`, `grade-derivation`, `term-finalization`, `promotion`, `remedial`, `sf10` snapshots |
| Historical | Change 2026-2027 profile; assert 2025-2026 stored grades unchanged |
| Seed/wipe | Fresh seed creates `GradingConfig` and `GradingProfile`; no fallback surprise |
| UI | SubjectWeightsPanel grade-specific rows; GradingConfig group save; classification review page |
| Build | `pnpm run verify` (typecheck + build + server build + lint + server tests) |

Test DB: follow `server/package.json` (`require-test-db.js` + `seed-test-base.ts` + `vitest`).
Do not run destructive tests against the production database.

---

## 9. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Historical grades change unexpectedly | A2 scoped recompute + freeze policy; tests with two SYs |
| ATLAS does not emit fields on time | `LEGACY` default; Tracks A/B independent |
| Profile key naming changes after ATLAS feedback | Store declared key; mapping table in SMART; no destructive migration |
| Special-program policy unconfirmed | Do not auto-apply; `needsReview` + school sign-off |
| Duplicate resolver logic drifts | B3 single pure resolver; scripts import it |
| `Subject.type` and `gradingProfileKey` diverge | Consistency check in audit script + health counters |
| ECR/AIMS consumers break | Additive API fields; keep `type`/`subjectType`; mapping helper |
| Migration on production data | Additive migration; backup; dry-run backfill; rollback plan |
| Admin edits weights for wrong year | Profile UI shows school year; audit; scoped recompute |
| Migration history incomplete on test DB | B1 validated with `db execute` + empty `migrate diff`; run `prisma migrate status` on staging before deploy; baseline if needed; never `db execute` in production without recording |
| Full seed resets `GradingConfig` but preserves `GradingProfile` | Decide: delete profiles in `seed.ts` for a deterministic full reset, or document why profiles are preserved |
| `gradeLevels` changes | C0 rules: create only listed grades; retire dropped rows; tests |
| Unknown catalog version | C9 fallback; never trust unversioned new fields |
| ATLAS omits profile for unknown codes | `MISSING_CLASSIFICATION` + `needsReview`; no silent CORE |
| HG counted as promotional | Keep `isNonPromotional = true`; test promotion excludes it |
| Expanded grade rows default `isNonPromotional=false` | C2b.1 inherits from base; `HG*` defaults true; promotion test |

---

## 10. Decisions

> **Resolved 2026-11-28:** DEC-0 = freeze pre-2026-2027 grades; DEC-5 = one full term of dual-read.
> ATLAS accepted the contract in principle (DEC-1) and confirmed the grade-suffix and
> `programCodes` rules (DEC-7). No contract questions remain.

| ID | Decision | Status |
|---|---|---|
| **DEC-0** | Freeze pre-2026-2027 grades vs correct them | **RESOLVED: freeze.** Historical correction is out of scope |
| **DEC-1** | Profile key naming | **ACCEPTED: school-year-scoped keys** (`CORE_2026`) |
| **DEC-2** | SPA/SPS/STE profiles | **PENDING school head/division**; ATLAS encodes provisional Appendix A |
| **DEC-3** | Remove `MATH_SCIENCE` now or keep | Keep for historical compatibility; retire in Track F after data audit |
| **DEC-4** | Year-scope per-subject weight overrides | Defer; global override + frozen history is acceptable for now |
| **DEC-5** | Dual-read duration | **RESOLVED: one full term** |
| **DEC-6** | Who approves reclassifications | Admin only in v1; registrar read-only |
| **DEC-7** | `gradeLevels` vs grade-suffixed codes | **RESOLVED: keep internal rows; no base-code migration** |

---

## 11. Workhorse brief

Paste this into the new workhorse session:

```
You are implementing B3-B4 of the SMART subject-classification plan in
docs/PLAN_SUBJECT_CLASSIFICATION_AND_WEIGHTS_2026-11-28.md.

Context:
- A1-A3 and B0-B2 are complete. Worktree is clean.
- Read AGENTS.md first.
- Read docs/ATLAS-SUBJECT-CLASSIFICATION-HANDOFF-2026-11-28.md.
- Read docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md.
- ATLAS accepted the contract and cleared Phase 2 on 2026-11-28.
- `gradeLevels` is resolved: keep SMART's internal grade-suffixed rows; read `gradeLevels` as
  authoritative; create only listed grades; retire dropped grades; SMART→ATLAS sends the base
  code.
- `programCodes`: `[]` = all programs; `["REGULAR"]` = regular-only. `HG` is non-promotional.
- Rotating Science (`SCI_BIO`, `SCI_CHEM`, `SCI_ES`) is core: `isCoreCurriculum: true`,
  `programCodes: []`, `CORE_2026`. Never treat it as STE/special-program.
- `SPFL_*`, `SPJ_*`, `SPR_*` have no profile on purpose: keep fallback, flag `needsReview`.
- Keep SUBJECT_CLASSIFICATION_MODE=LEGACY by default. No behavior change in LEGACY.
- Historical grades are frozen (DEC-0). Do not recompute pre-2026-2027.
- Dual-read lasts one full term (DEC-5).

Scope for this run: B0.1, B3, and B4. Do not start B5, C2, or the admin UI.

B0.1: Fix server/scripts/wipe-academic.ts.
- Add GradingProfile to the `allowed` keep-list and the KEEP summary.
- B2 seeds profiles, so a wipe-academic run currently fails the catalog catch-all.
- Separate commit. No behavior change to the wipe itself.

B3: Extract one pure resolver used by runtime and seed/repair scripts.
- Precedence in ATLAS mode: subject override → GradingProfile(classAssignment.gradingProfileKey
  ?? subject.gradingProfileKey, schoolYear) → legacy GradingConfig(subject.type) → generic
  fallback.
- Legacy mode: subject override → GradingConfig → fallback.
- Update helpers.ts, canonicalGrade.ts, seed/repair scripts.
- Keep response shape/source strings compatible.

B4: Add mode-aware behavior.
- LEGACY: current behavior.
- DUAL: compute legacy + profile; return legacy; attach/log mismatch.
- ATLAS: profile authoritative with legacy fallback.
- No hot-path writes; no needsReview changes here.

Rules:
- Do not modify .env or .env.*.
- Do not change subject-code derivation, resolveSubjectCode(), or isSubjectAlignedWithGrade().
- Do not touch docs.
- Use pnpm. Keep files under 1000 lines.
- Small focused commits. No unrelated refactors.
- pnpm run verify must pass.
- Report: commits, files changed, behavior changed, tests run, rollback.

Definition of done:
1. Code + tests.
2. pnpm run verify passes.
3. Report back and stop before B5/C2.
```

---

## 12. Orchestrator notes

- Tracks A and B do not wait for ATLAS. They reduce risk immediately.
- Current state: all code tasks through C5/A6 are complete. Dual-read is the next operational step.
  Track F cleanup is deferred until the one-term DUAL run and ATLAS cutover are done.
- The handoff doc is already fact-checked and patched; do not re-litigate the policy basis
  unless the signed DO 015 PDF contradicts a statement.
- If the workhorse finds a conflict between this plan and `AGENTS.md`, `AGENTS.md` wins; update
  this plan.
- If the workhorse finds a bug outside this scope, log it; do not fix it in the same change.

---

## 13. Reference map

| Concern | File |
|---|---|
| Current weight resolver | `server/src/routes/grades-sub/helpers.ts:241-307` |
| Duplicate resolver for scripts | `server/prisma/canonicalGrade.ts:41-54` |
| Grading config API | `server/src/routes/admin-sub/grading.ts` |
| Grade recompute | `server/src/lib/gradeRecalc.ts` |
| Subject schema | `server/prisma/schema.prisma:164-183` |
| ClassAssignment schema | `server/prisma/schema.prisma:185-204` |
| GradingConfig schema | `server/prisma/schema.prisma:658-667` |
| SubjectType enum | `server/prisma/schema.prisma:747-752` |
| ATLAS subject sync | `server/src/lib/atlasSync.ts:302-420` |
| ATLAS schedule subject creation | `server/src/lib/atlasScheduleSync.ts:363-380` |
| Prefix inference | `server/src/lib/atlasUtils.ts:34-49` |
| Grade-suffix code resolution | `server/src/lib/atlasUtils.ts:68-72` |
| Grade alignment check | `server/src/routes/registrar/helpers.ts:109-117` |
| Startup reclassification | `server/src/index.ts:134-163` |
| ATLAS answer | `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md` |
| SF10 row names/order | `src/pages/registrar/components/sf10Utils.ts:2-22` |
| ECR template selection | `server/src/lib/ecrExport.ts:304` |
| Subject weights UI | `src/pages/admin/components/SubjectWeightsPanel.tsx` |
| Grading config UI | `src/pages/admin/GradingConfig.tsx` |
| AIMS weights endpoint | `server/src/routes/integration-sub/aimsGradingWeights.ts` |
