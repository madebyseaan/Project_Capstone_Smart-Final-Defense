# PLAN — Hardcoded Grading & Classification Fixes

| Field | Value |
|---|---|
| **Date** | 2026-11-29 |
| **Status** | Handoff plan |
| **Owner** | Workhorse |
| **Scope** | Remove or isolate hardcoded subject lists, mappings, descriptors, and policy values |
| **Related** | `docs/CHECKLIST_GRADING_AND_CLASSIFICATION.md`, `docs/GRADING_POLICY_PROFILES_PLAN.md`, `docs/AIMS_GRADING_PARAMETERS_EVALUATION.md`, `docs/PLAN_SUBJECT_CLASSIFICATION_AND_WEIGHTS_2026-11-28.md`, `AGENTS.md` |

---

## 1. Purpose

Several grading and classification values are still hardcoded. Some are harmless defaults;
others will break when the curriculum, programs, or subject codes change.

This plan separates:

- **Safe defaults** that should stay as fallbacks.
- **Hardcoded lists/mappings** that should come from the database or ATLAS.
- **Policy values** that should become per-school-year configuration.

The goal is a codebase where a new DepEd memo, subject, or program does not require
editing several files.

---

## 2. Current state

- `SUBJECT_CLASSIFICATION_MODE` is `LEGACY`.
- `GradingProfile` per school year is implemented for **weights**.
- `GradingConfig` still exists as the legacy fallback.
- `TransmutationEntry` is still one global table.
- Descriptors are still hardcoded in several places.
- Grading Config cards are being converted to data-driven subject lists.

**In progress:** uncommitted changes in:

- `src/pages/admin/GradingConfig.tsx`
- `src/lib/api.ts`
- `server/src/routes/admin-sub/grading.ts`
- `server/src/__tests__/grading-config-usage.test.ts`

Finish and commit H1 before starting anything else.

---

## 3. Principles and constraints

1. **Do not change grade math, weights, or historical data.**
2. **Do not remove policy constants** like passing 75 and floor 60. Centralize them; keep them fixed.
3. **Do not duplicate `GRADING_POLICY_PROFILES_PLAN.md`.** Transmutation/descriptor work follows that plan.
4. **Table stays authoritative.** AIMS's formula is preview/metadata only.
5. **Keep fallbacks** for legacy rows and old school years.
6. **No `.env` edits, no schema changes unless the task explicitly requires them.**
7. **Small commits, one track at a time.**
8. **`pnpm run verify` must pass.**

---

## 4. Inventory

| ID | Hardcoded thing | Location | Risk | Priority |
|---|---|---|---|---|
| H1 | Subject names on Grading Config cards | `GradingConfig.tsx` | Duplicates / missing subjects | P0, in progress |
| H2 | Program options and colors | `SubjectClassification.tsx`, `programColor.ts` | New programs need code changes | P1 |
| H3 | Reset school year `2026-2027` | `gradingProfilesAdmin.ts` | Reset breaks when active year changes | P1 |
| H7 | ATLAS catalog version `"2026.1"` | `subjectClassificationSync.ts`, `subjectGradeLevelsSync.ts`, `atlasSync.ts` | Future version is skipped until code update | P1 |
| H4 | SF10 area names/order/group map | `sf10Utils.ts`, `subjectDisplay.ts` | New learning areas need code changes; two copies can drift | P2 |
| H8 | Passing/floor constants | `promotion.ts`, `remedial.ts`, `externalRecordValidation.ts` | Copies can drift; values must stay fixed | P2 |
| H5 | Subject code → type prefix inference | `atlasUtils.ts`, sync creation paths | New code silently becomes CORE | P3, after ATLAS mode |
| H6 | Rotating Science / special prefixes | `subjectClassificationSync.ts`, `subjectGradeLevelsSync.ts` | New codes need code changes | P3, after ATLAS mode |
| H9 | Transmutation table + descriptors | `grading.ts`, `gradeMath.ts`, `ecrExport.ts`, teacher pages | One global table; descriptors duplicated | P4, separate plan |
| H10 | `MATH_SCIENCE` enum/config | schema, seeds, grading config, backfill, UI | Legacy group; removal needs migration | P5, after audit |

---

## 5. Work breakdown

### H1 — Data-driven Grading Config cards (P0, in progress)

**Goal:** Each card shows the subjects that actually have that `Subject.type`; no hardcoded chips.

**Files:**
- `src/pages/admin/GradingConfig.tsx`
- `src/lib/api.ts`
- `server/src/routes/admin-sub/grading.ts`
- `server/src/__tests__/grading-config-usage.test.ts`

**Rules:**
- Backend returns `usageCount` and the actual subject list per type.
- Core shows `CORE` subjects, including Math/Science if that is their type.
- MAPEH shows `MAPEH`; TLE shows `TLE`.
- Math & Science appears only if old subjects use `MATH_SCIENCE`.
- Hide a card only when usage is zero.
- Remove hardcoded subject chips.

**Acceptance:**
- No duplicate subject appears.
- No subject disappears.
- No weight or grade change.
- Manual checklist passes.

---

### H2 — Program options and colors from data (P1)

**Goal:** New special programs appear without editing arrays.

**Files:**
- `src/pages/admin/SubjectClassification.tsx`
- `src/lib/programColor.ts`
- `src/components/ProgramBadge.tsx`
- API route that lists programs (prefer existing section/program data or ATLAS `programCodes`)

**Rules:**
- Build options from distinct programs in the database, not a fixed `["REGULAR","SPA","SPS","STE"]`.
- Keep a sensible fallback for REGULAR.
- Colors: map known programs; use a deterministic fallback color for future codes.
- Do not hardcode new program names.

**Acceptance:**
- A new section program appears in the filter without a code change.
- Unknown program gets a stable badge/color.
- Existing badges unchanged.

---

### H3 — Reset school year year-aware (P1)

**Goal:** Remove `RESET_SCHOOL_YEAR = "2026-2027"`.

**Files:**
- `server/src/lib/gradingProfilesAdmin.ts`
- `server/src/routes/admin-sub/gradingProfiles.ts`
- `src/pages/admin/GradingProfiles.tsx`

**Rules:**
- Reset the active school year's built-in defaults when they exist.
- If the active year has no built-in defaults, return a clear 409: `NO_BUILT_IN_DEFAULTS`.
- Archived years remain read-only.
- Do not create profiles for a year without defaults.

**Acceptance:**
- Reset works in 2026-2027.
- Reset gives a clear message in a year with no built-ins.
- No hardcoded year remains.

---

### H7 — ATLAS catalog version registry (P1)

**Goal:** Stop comparing against one literal everywhere.

**Files:**
- `server/src/lib/subjectClassificationSync.ts`
- `server/src/lib/subjectGradeLevelsSync.ts`
- `server/src/lib/atlasSync.ts`
- `server/src/schemas/atlasSubject.ts`

**Rules:**
- Introduce `SUPPORTED_ATLAS_CATALOG_VERSIONS` (start with `2026.1`).
- Known version: ingest.
- Missing/unknown: fall back, log once, store version in `SyncHistory.metadata`.
- Do not trust new fields on unknown versions.

**Acceptance:**
- Adding a new supported version is one constant change.
- Tests cover missing, unknown, and known versions.

---

### H4 — SF10 learning areas from ATLAS (P2)

**Goal:** Prefer `learningArea` / `componentOf` / `displayOrder`; keep hardcoded maps as fallback.

**Files:**
- `src/pages/registrar/components/sf10Utils.ts`
- `server/src/lib/subjectDisplay.ts`
- `server/src/routes/registrar/forms.ts` or SF10 builder
- `src/pages/registrar/components/SF10Form.tsx`

**Rules:**
- If the subject has `learningAreaLabel`, use it for the row name.
- If `displayOrder` exists, use it for ordering; otherwise fall back to `DEPED_AREA_ORDER`.
- If `componentOf` exists, group under it; otherwise use `SF10_GROUP_MAP`.
- Do not delete the fallback maps until ATLAS coverage is complete.
- Keep one shared server-side mapping; remove the duplicate frontend copy only when safe.

**Acceptance:**
- A new learning area renders without a code change.
- Legacy rows still render exactly as before.
- SF10 snapshots/tests pass.

---

### H8 — Centralize policy constants (P2)

**Goal:** One source for passing 75 and floor 60; values stay fixed.

**Files:**
- New `server/src/lib/gradingConstants.ts`
- `server/src/lib/promotion.ts`
- `server/src/lib/remedial.ts`
- `server/src/lib/externalRecordValidation.ts`
- `server/src/lib/ecrExport.ts`
- Relevant tests

**Rules:**
- Export `PASSING_GRADE = 75`, `FLOOR_GRADE = 60`, `ZERO_BASED_FLOOR = 60`.
- Replace duplicate literals.
- Do not make them editable.
- No behavior change.

**Acceptance:**
- No duplicate passing/floor literals in the listed files.
- Tests unchanged.

---

### H5 — Retire prefix-based subject-type guessing (P3, after ATLAS mode)

**Goal:** Stop creating subjects with a guessed `CORE`/`MAPEH`/`TLE` type when ATLAS has classification.

**Files:**
- `server/src/lib/atlasUtils.ts`
- `server/src/lib/atlasSync.ts`
- `server/src/lib/atlasScheduleSync.ts`
- `server/src/lib/subjectClassificationSync.ts`
- `server/src/lib/subjectGradeLevelsSync.ts`

**Rules:**
- When ATLAS provides a profile, no prefix inference.
- Missing profile: keep legacy fallback and set `needsReview`, never silently CORE.
- Isolate `inferSubjectTypeFromCode` as a legacy fallback module.
- Remove it from creation paths only after ATLAS mode is stable.
- Do not change subject codes or names.

**Acceptance:**
- New ATLAS subject with a profile gets that profile, regardless of code prefix.
- Unknown code gets `needsReview`, not a silent CORE.
- Legacy rows still resolve.

---

### H6 — Rotating Science / special prefixes from metadata (P3)

**Goal:** Stop hardcoding `SCI_BIO/SCI_CHEM/SCI_ES` and `SPFL_/SPJ_/SPR_`.

**Files:**
- `server/src/lib/subjectClassificationSync.ts`
- `server/src/lib/subjectGradeLevelsSync.ts`
- `server/src/lib/subjectClassificationRules.ts`
- `server/src/schemas/atlasSubject.ts`

**Rules:**
- Prefer ATLAS fields:
  * `isCoreCurriculum`
  * `programCodes`
  * `learningArea`
  * rotation metadata
- Keep a small fallback for legacy payloads.
- Future rotating/special codes should not require a code edit.

**Acceptance:**
- A new rotating Science code is handled from metadata.
- A new special-program code gets `needsReview` without a hardcoded prefix.
- Existing `SCI_BIO/CHEM/ES` and `SPFL/SPJ/SPR` behavior unchanged.

---

### H9 — Grading Policy Profiles (P4, separate plan)

**Goal:** Make transmutation and descriptors per school year.

Follow `docs/GRADING_POLICY_PROFILES_PLAN.md`; do not invent a new design.

**Minimum scope:**
- `GradingPolicy`, `TransmutationBand`, `GradeDescriptor` tables.
- `SchoolYear.gradingPolicyId`.
- Built-in DO 015 adjusted table and zero-based policy.
- Copy the existing 41 rows.
- Descriptor configuration per policy.
- AIMS read-only metadata.
- Table engine authoritative.
- Formula engine only after parity tests.

**Do not:**
- Replace the table with AIMS's formula.
- Allow free editing of passing/floor.
- Recompute historical years.

---

### H10 — Remove `MATH_SCIENCE` (P5, after audit)

**Goal:** Remove the legacy type only when no subject uses it.

**Steps:**
1. Audit all school years/environments for `Subject.type = MATH_SCIENCE`.
2. If any exist, map them to `CORE` and record the count.
3. Remove the enum value and config row.
4. Update seeds, backfill mapping, tests, UI.
5. Add a migration that updates rows before removing the enum.
6. Run `pnpm run verify`.

**Do not** remove it while the rollover/dual-read tests are using the legacy group.

---

## 6. Sequencing

| Order | Task | Why |
|---|---|---|
| 1 | Finish H1 | Already in progress; unblocks a clear UI |
| 2 | H2, H3, H7 | Small, safe, no grading math changes |
| 3 | H4, H8 | Presentation/constants; no behavior change |
| 4 | Finish dual-read / ATLAS mode | Required before removing prefix inference |
| 5 | H5, H6 | Classification cleanup after ATLAS authority |
| 6 | H9 | Grading policy profiles; larger separate track |
| 7 | H10 | Remove legacy type only after full audit |

---

## 7. Test plan

| Task | Tests |
|---|---|
| H1 | API usage counts; UI manual; no weight change |
| H2 | New program appears; unknown color stable |
| H3 | Reset active year; no-defaults 409; archived read-only |
| H4 | learningArea present/absent; SF10 snapshot; legacy rows |
| H5 | Profile present vs missing; no silent CORE |
| H6 | New rotating/special code from metadata |
| H7 | Missing/unknown/known catalog version |
| H8 | Constants unchanged; promotion/remedial tests |
| H9 | Per `GRADING_POLICY_PROFILES_PLAN.md` |
| H10 | Audit, migration, no data loss, full verify |

Global: `pnpm run verify`.

---

## 8. Risks

| Risk | Mitigation |
|---|---|
| Removing hardcoded fallbacks too early | Keep fallback module until ATLAS coverage is 100% |
| New UI shows fewer subjects than before | H1 must use actual `Subject.type`; test Core with Math/Science |
| Policy profile work overlaps classification work | Treat H9 as a separate track; do not mix commits |
| Historical grades change | No recompute; H9 table engine per year; archived years read-only |
| `MATH_SCIENCE` removal breaks old rows | Audit + map to CORE before enum removal |
| Descriptor copies drift | H9 makes descriptors one source; interim centralize |

---

## 9. Non-goals

- Changing WW/PT/QA weights.
- Changing grade formulas or promotion rules.
- Recomputing historical years.
- Removing passing 75 or floor 60.
- Replacing the official table with AIMS's formula.
- Adding year selectors to the legacy Grading Config page.

---

## 10. Workhorse brief

```text
Read:
- AGENTS.md
- docs/PLAN_HARDCODED_FIXES_2026-11-29.md
- docs/CHECKLIST_GRADING_AND_CLASSIFICATION.md
- docs/GRADING_POLICY_PROFILES_PLAN.md (for H9 only)

First: check the worktree. H1 (data-driven Grading Config cards) may already be in
progress. Finish and commit H1 before starting another track.

Then do H2, H3, and H7 only. Stop after H7 and report.

Rules:
- No grade/weight/formula changes.
- No historical recompute.
- No .env edits.
- Keep fallbacks.
- Do not remove MATH_SCIENCE yet.
- Do not start H9 (policy profiles) or H5/H6 before ATLAS mode.
- Use pnpm. Keep files under 1000 lines.
- pnpm run verify must pass.

Report: commits, files, behavior changed, tests run, manual checklist, rollback.
```

---

## 11. Reference map

| Concern | File |
|---|---|
| Checklist / decisions | `docs/CHECKLIST_GRADING_AND_CLASSIFICATION.md` |
| Grading Config UI | `src/pages/admin/GradingConfig.tsx` |
| Subject Classification UI | `src/pages/admin/SubjectClassification.tsx` |
| Program colors | `src/lib/programColor.ts` |
| SF10 helpers | `src/pages/registrar/components/sf10Utils.ts` |
| Server subject display | `server/src/lib/subjectDisplay.ts` |
| Prefix inference | `server/src/lib/atlasUtils.ts` |
| ATLAS sync | `server/src/lib/atlasSync.ts` |
| Classification sync | `server/src/lib/subjectClassificationSync.ts` |
| Grade-level sync | `server/src/lib/subjectGradeLevelsSync.ts` |
| Grading config API | `server/src/routes/admin-sub/grading.ts` |
| Profile admin | `server/src/lib/gradingProfilesAdmin.ts` |
| Transmutation/policy plan | `docs/GRADING_POLICY_PROFILES_PLAN.md` |
| AIMS evaluation | `docs/AIMS_GRADING_PARAMETERS_EVALUATION.md` |
