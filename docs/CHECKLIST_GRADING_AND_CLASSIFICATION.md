# CHECKLIST — Grading Weights, Transmutation & Subject Classification

| Field | Value |
|---|---|
| **Purpose** | One place to remember what is done, what is next, and what not to touch |
| **Last updated** | 2026-11-29 |
| **Current mode** | `LEGACY` (`SUBJECT_CLASSIFICATION_MODE` unset) |
| **Current test DB** | `smart_test_db` (isolated); `smart_db` active SY **2023-2024** |
| **Latest code** | H1.1–H8 complete; 851 tests passing; rollover rehearsal + dual-read shadow complete |

> Read this before changing grading weights, transmutation, or subject classification.
> If you are unsure, stop and read §10 first.

---

## 0. The two separate systems

Do not mix these up.

| System | What it controls | Current state |
|---|---|---|
| **Grading weights** | How much WW / PT / Exam count | Weights per subject type (`GradingConfig`) + versioned `GradingProfile` per school year |
| **Transmutation** | How the raw average becomes the report-card grade | One global 41-row table; `SchoolYear.gradingMode` per year; descriptors hardcoded |
| **Subject classification** | What each subject is (core, STE, SPA, etc.) | ATLAS fields ingested; admin review API/UI built; `LEGACY` mode |

---

## 1. Right now — rollover test

- [x] Finish the current rollover test on `smart_test_db` (rehearsal, 2026-11-29).
- [x] Confirm the three archive blockers are clear on `smart_db` before the real run.
- [ ] Run the real rollover after EnrollPro advances (2026-11-30). Runbook: `docs/RUNBOOK_ROLLOVER_2026-11-30.md`.
- [x] Confirm the old year is archived and its data is preserved.
- [x] Confirm the new year has the expected sections, assignments, enrollments, and grades.
- [x] If the new year should have learners but has 0 enrollments, bring EnrollPro online and sync.

**Current observed state:**

| Year | Status | Sections | Enrollments | Assignments | Grades |
|---|---|---:|---:|---:|---:|
| 2022-2023 | Archived | 12 | 30 | 112 | 1,080 |
| 2023-2024 | Active | 12 | **61** | 234 | **1,950** |

- [x] 61 enrollments is the expected count (all 61 have a stored `promotionStatus`; 0 draft blockers; 1,950 `EOSY_FINALIZE` snapshots; 0 pending remedial rows).
- [ ] Do not run subject classification backfill for 2023-2024.

---

## 2. Before any dual-read

Only do this on a real **2026-2027** database with students and 2026-2027 class assignments.

- [ ] Confirm the active school year is 2026-2027.
- [ ] Confirm `CORE_2026`, `MAPEH_2026`, and `TLE_2026` exist in Admin → Grading Profiles.
- [ ] Run the audit:
      `cd server && pnpm exec ts-node prisma/audit-subject-classification.ts --school-year 2026-2027`
- [ ] Review `activeSubjectsWithoutProfile`.
- [ ] Review `specialCodesWithoutProfile` (`SPFL_*`, `SPJ_*`, `SPR_*`).
- [ ] Review `programMismatches`.
- [ ] Run B5 backfill dry-run on 2026-2027; confirm zero pending.
- [ ] Clear the Subject Classification review queue.
- [ ] Get SPA/SPS/STE sign-off from the school head/division.
- [ ] Confirm EnrollPro/ATLAS sync is stable.

**Do not run these on the 2023-2024 rollover test DB:**

- [ ] Do not run B5 backfill for 2023-2024.
- [ ] Do not create 2023-2024 grading profiles.
- [ ] Do not set `DUAL` on 2023-2024.

---

## 3. Dual-read — one full term

- [ ] Set `SUBJECT_CLASSIFICATION_MODE=DUAL` in the deployment environment,
      not in the repository `.env`.
- [ ] Restart the server.
- [ ] Confirm the process received `DUAL`.
- [ ] Confirm grades still use the old weights.
- [ ] Monitor `[GradingWeights] DUAL weight mismatch` logs.
- [ ] Check Admin → System Health → Subject Classification weekly.
- [ ] Work the review queue: `RECLASSIFICATION_PENDING`, `UNKNOWN_PROFILE`,
      `MISSING_CLASSIFICATION`, `SPECIAL_PROGRAM_CONFIRMATION`, `ADMIN_OVERRIDE`,
      `PROGRAM_MISMATCH`.
- [ ] Keep a weekly note of mismatches and decisions.
- [ ] Run for one full term (DEC-5).

Runbook: `docs/RUNBOOK_SUBJECT_CLASSIFICATION_DUAL_READ.md`

---

## 4. ATLAS cutover

Only after the one-term dual-read is clean.

- [ ] Confirm every active G7–G10 subject has a known profile for the active SY.
- [ ] Confirm SPA/SPS/STE sign-off.
- [ ] Set `SUBJECT_CLASSIFICATION_MODE=ATLAS`.
- [ ] Restart the server.
- [ ] Verify a class record, SF9, SF10, ECR, and AIMS.
- [ ] Keep `DUAL`/`LEGACY` available for rollback.
- [ ] Roll back by changing the mode and restarting only.

---

## 5. Grading weights — already future-proofed

- [x] `GradingProfile` keyed by `(key, schoolYear)`.
- [x] Policy-era keys: `CORE_2026`, `MAPEH_2026`, `TLE_2026`.
- [x] Existing keys are never redefined.
- [x] `ClassAssignment.gradingProfileKey` snapshot.
- [x] Active-year-only recompute; historical years frozen (DEC-0).
- [x] Admin Grading Profiles page.
- [x] Audit on profile edits.
- [x] AIMS gets profile metadata read-only.

Reminders:

- [ ] New school year = new profile key, never edit the old key.
- [ ] If weights are unchanged, copy the old profile numbers to the new key.
- [ ] Do not add year selectors to the legacy 4-card Grading Config page.

---

## 6. Transmutation & descriptors — not future-proof yet

This is the AIMS discussion. The direction is right; the formula is not the engine.

**Decisions:**

- [x] Keep the official transmutation table authoritative.
- [x] Keep passing grade fixed at 75.
- [x] Keep floor grade fixed at 60.
- [x] Do not use AIMS's formula as the official calculator.
- [x] AIMS gets the six values as read-only metadata.
- [x] Correct values: 2026-2027 ceiling 99.50; DO 8 ceiling 100; zero-based 100.

**To do — Grading Policy Profiles** (`docs/GRADING_POLICY_PROFILES_PLAN.md`):

- [ ] Add `GradingPolicy`, `TransmutationBand`, `GradeDescriptor` tables.
- [ ] Link `SchoolYear.gradingPolicyId`.
- [ ] Seed built-in policies:
      - DO 015 Adjusted Table (2026-2027)
      - DO 015 Zero-Based (2027-2028+)
- [ ] Copy the existing 41 rows into the built-in adjusted policy.
- [ ] Update grade conversion to read the year's policy.
- [ ] Add descriptor configuration per policy.
- [ ] Add admin policy UI (list, duplicate, assign).
- [ ] Add AIMS read-only metadata endpoint.
- [ ] Add formula engine only after parity tests against the official table.
- [ ] Do not replace the table with a formula.

---

## 7. Cleanup — later, not during rollover/dual-read

- [x] Make the Grading Config card subject lists **data-driven**, not hardcoded.
      Each card must show the subjects whose actual `Subject.type` matches that group.
- [x] Show Math and Science under **Core** if their type is `CORE`.
      Do not remove them from Core just because a separate legacy group exists.
- [x] Keep Core, MAPEH, and TLE cards **always visible**; show a muted
      “No active classes” badge when usage is zero. Weight inputs stay editable.
- [x] Hide only the legacy **Math & Science** card when no subject uses that type.
- [x] Show the legacy **Math & Science** card only when old subjects actually use it.
- [x] Add a note that Math & Science is a legacy group.
- [ ] After a full data audit, remove the `MATH_SCIENCE` type properly:
      audit, map old rows to `CORE`, migration, code/UI/tests cleanup.
- [ ] After ATLAS mode is stable, retire the legacy 4-card `GradingConfig`.
- [ ] Remove the startup SPA/SPS reclassification patch.
- [ ] Remove prefix-based subject-type guessing from creation paths.

---

## 8. Do not do

- [ ] Do not set `DUAL` on a test DB with no students or no 2026-2027 assignments.
- [ ] Do not backfill 2023-2024 classification data.
- [ ] Do not create 2023-2024 grading profiles.
- [ ] Do not edit `CORE_2026` to represent 2027-2028 rules.
- [ ] Do not let AIMS compute the official report-card grade.
- [ ] Do not replace the official transmutation table with AIMS's formula.
- [ ] Do not make passing grade or floor grade freely editable.
- [ ] Do not recompute historical years.

---

## 9. Key decisions

| ID | Decision |
|---|---|
| DEC-0 | Historical grades before 2026-2027 are frozen. |
| DEC-1 | ATLAS owns subject classification; SMART owns numeric profiles. |
| DEC-2 | SPA/SPS/STE weights are school supplementary policy, confirmed by the school head. |
| DEC-3 | Keep `MATH_SCIENCE` until a data audit; retire later. |
| DEC-4 | Per-subject weight overrides stay global for now. |
| DEC-5 | Dual-read lasts one full term. |
| DEC-6 | Admin-only classification review in v1. |
| DEC-7 | SMART keeps internal grade-suffixed subject rows; ATLAS sends base code + `gradeLevels`. |

---

## 10. If confused, remember this

1. **Grading weights** = how much each component counts.
2. **Transmutation** = how the raw average becomes the report-card grade.
3. **DUAL** = practice mode; old grades stay official, new rules only compare.
4. **ATLAS mode** = new rules become official after a clean dual-read.
5. The **four-card page** is the old fallback. **Grading Profiles** is the future.
6. The **2023-2024 database** is a rollover test. Do not run dual-read there.
7. The **formula from AIMS** is a preview, not the official calculator.

---

## 11. Hardcoded audit — found 2026-11-29

Not all hardcoding is bad. Passing 75 and floor 60 are policy constants. The risk is
hardcoded **subject lists, mappings, and descriptors**, because those change with the
curriculum.

| Area | What is hardcoded | Risk | Status |
|---|---|---|---|
| Grading Config card subjects | Subject names on the four cards | Duplicates / missing subjects | Done — data-driven, Core/MAPEH/TLE always visible |
| Subject code → type | `inferSubjectTypeFromCode` prefixes (`SPA_`, `SPS_`, `STE_`, `TLE_`, `MAPEH`, etc.) | New codes silently become CORE | Fallback only; retire after ATLAS mode |
| SF10 area names/order | `DEPED_AREA_NAMES`, `DEPED_AREA_ORDER`, `SF10_GROUP_MAP` in `sf10Utils.ts` and `subjectDisplay.ts` | New learning areas need code changes | Done for reads — SF10 prefers ATLAS `learningArea` / `componentOf` / `displayOrder`; both maps kept as fallback |
| Transmutation table | 41 rows in `grading.ts` reset | Cannot represent two policies per year | Policy profiles |
| Descriptors | `GRADE_DESCRIPTORS` in `gradeMath.ts`, `ecrExport.ts`, teacher pages | Same bands copied in several files; can drift | Policy profiles |
| Default weights | `DEPED_DEFAULT_GRADING_CONFIGS`, `DEFAULT_GRADING_PROFILES`, `GENERIC_FALLBACK_WEIGHTS` | Acceptable as seeds/fallbacks | Keep, but DB remains source |
| Program options/colors | `PROGRAM_OPTIONS` in SubjectClassification, `programColor.ts` regexes | New programs need code changes | Done — options derived from subject/section data; unknown codes hash to a stable badge color |
| Reset school year | `RESET_SCHOOL_YEAR = "2026-2027"` | Reset stops working when active year changes | Make year-aware |
| Rotating Science / special prefixes | `SCI_BIO/SCI_CHEM/SCI_ES`, `SPFL_/SPJ_/SPR_` | New codes need code changes | Drive from ATLAS metadata later |
| ATLAS catalog version | `"2026.1"` | A future version is skipped until code updates | Done — `SUPPORTED_ATLAS_CATALOG_VERSIONS` registry; unknown versions fall back and are recorded in `SyncHistory.metadata` |
| Passing grade / floor | `75` / `60` in promotion, remedial, ECR | Intentional policy constants | Done — `server/src/lib/gradingConstants.ts`; former copies are aliases |
| Zero-based start year | `2027`, env-overridable | Acceptable | Keep |

Priority order:

1. Data-driven Grading Config cards (in progress).
2. Grading Policy Profiles: transmutation + descriptors per year.
3. SF10 area names/order from ATLAS `learningArea`.
4. Retire prefix-based subject-type guessing.
5. Program options/colors from data.
6. Remove `MATH_SCIENCE` after audit.

---

## 12. Where things live

| Topic | File |
|---|---|
| Subject classification plan | `docs/PLAN_SUBJECT_CLASSIFICATION_AND_WEIGHTS_2026-11-28.md` |
| Dual-read runbook | `docs/RUNBOOK_SUBJECT_CLASSIFICATION_DUAL_READ.md` |
| ATLAS contract | `docs/ATLAS-SUBJECT-CLASSIFICATION-HANDOFF-2026-11-28.md` |
| ATLAS answers | `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md` |
| Grading policy profiles | `docs/GRADING_POLICY_PROFILES_PLAN.md` |
| AIMS 6-parameter evaluation | `docs/AIMS_GRADING_PARAMETERS_EVALUATION.md` |
| Descriptor config plan | `docs/GRADE_DESCRIPTORS_CONFIG_PLAN.md` |
| Zero-based plan | `docs/ZERO_BASED_GRADING_PLAN.md` |
