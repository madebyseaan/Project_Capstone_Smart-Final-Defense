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

**Done:** H1 and H1.1 are committed. Cards are data-driven; Core, MAPEH, and TLE
are always visible, and only the legacy Math & Science card is hidden at zero usage.
The next tracks are H2, H3, and H7.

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
- **Core, MAPEH, and TLE are always visible.** If usage is zero, show a
  “No active classes” badge and keep the inputs editable.
- Math & Science appears only if old subjects use `MATH_SCIENCE`.
- Hide only the legacy Math & Science card when usage is zero.
- Remove hardcoded subject chips.

**Acceptance:**
- No duplicate subject appears.
- No subject disappears.
- TLE remains visible even with zero active-year subjects.
- No weight or grade change.
- Manual checklist passes.

### H1.1 — Keep Core, MAPEH, TLE always visible (P0, amendment)

The first H1 pass hides any group with zero active-year usage. That hides TLE in the
current test DB and leaves only two cards. Amend H1:

- Always render Core, MAPEH, and TLE.
- If a group has zero active-year subjects, show a muted “No active classes yet” badge
  and keep its weight inputs editable.
- Hide only the legacy Math & Science card when its usage is zero.
- Update the API/UI tests and the manual checklist.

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

Load these skills before UI work:
- design-system
- ui-design
- frontend-design
- accessibility
- doesntbreak
- vercel-react-best-practices

The user is AFK. You are authorized to run autonomously through H1, H2, H3, and H7.
Do not wait for confirmation unless a step is destructive, changes historical grades, or
needs a policy decision.

First: check the worktree. H1 (data-driven Grading Config cards) may already be in
progress. Finish and commit H1 before starting another track.

Then do H2, H3, and H7 only. Stop after H7 and report.

For every task, run the AFK protocol in §11: baseline, implementation, tests,
anti-regression, Playwright checks, UI drift guardrails, PM2 log checks, database
safety, evidence, commit.

Rules:
- No grade/weight/formula changes.
- No historical recompute.
- No .env edits.
- Keep fallbacks.
- Do not remove MATH_SCIENCE yet.
- Do not start H4/H5/H6/H9/H10.
- Do not change SUBJECT_CLASSIFICATION_MODE.
- Use pnpm. Keep files under 1000 lines.
- Reuse the existing design system. Do not invent a new visual style.

Report: commits, files, behavior changed, tests run, Playwright results, UI drift
results, PM2 log results, database safety results, evidence paths, rollback.
```

---

## 11. AFK execution protocol — anti-regression, Playwright, PM2 logs

The user is away. Do not stop for routine confirmation. Stop only for:

- a destructive database migration,
- a change that would rewrite historical grades,
- a policy decision the plan cannot answer,
- a missing production credential.

### 11.1 Baseline before changing code

1. Ensure the worktree is clean after H1 is committed.
2. Record the starting commit:
   ```bash
   git rev-parse HEAD
   git status --short
   ```
3. Confirm no pending migrations:
   ```bash
   cd server
   pnpm exec prisma migrate status
   ```
4. Run the full verification once and record the counts:
   ```bash
   cd ..
   pnpm run verify
   ```
5. Snapshot database counts (read-only) for anti-regression:
   - `Grade`
   - `ClassAssignment`
   - `Subject`
   - `GradingConfig`
   - `GradingProfile`
   - `TransmutationEntry`

   Use a temporary Prisma script or `psql`; do not commit it. Save the output under
   the evidence directory.

### 11.2 Per-task gate

For every task (H1, H2, H3, H7):

1. Implement the smallest change that satisfies the task.
2. Add/update tests.
3. Run:
   ```bash
   pnpm run verify
   ```
   Record: typecheck, frontend build, server build, lint errors (warnings are
   pre-existing), server tests passed/skipped.
4. Restart and check PM2:
   ```bash
   pm2 restart server client --update-env
   pm2 status
   pm2 logs server --lines 200 --nostream
   pm2 logs client --lines 100 --nostream
   ```
   Wait until the server log shows `Server running on http://localhost:5003` before
   running Playwright. Do not count pre-restart log lines as new errors.
5. Run the Playwright checks in §11.3.
6. Run the database safety check in §11.4.
7. Commit only the task's files. Do not mix tasks.

If any gate fails:

- Fix it if the fix is inside the task's scope.
- If it cannot be fixed safely, revert that task's commit and report.
- Never leave a failing test or a broken page committed.

### 11.3 Playwright checks

Use the Playwright MCP if available. If it is not available, use the in-app browser
or API-level checks and say so explicitly in the report.

Local admin test account (never production):

```text
URL:      http://localhost:5173/login/admin
Username: 1234501
Password: DepEdSY2026!
```

Check these pages:

1. `/admin/grading` — Grading Config
   - Core, MAPEH, and TLE cards are always visible, even with 0 active classes.
   - Zero-usage groups show a muted “No active classes” state; inputs stay editable.
   - Core shows Math/Science if their type is `CORE`.
   - Math & Science card is hidden when usage is 0.
   - No subject appears twice.
   - No hardcoded-card regression.
   - Save buttons are visible and only affect their own card.
   - Screen is readable at 1366×768 and 390×844; no horizontal scroll.

2. `/admin/subject-classification`
   - Page loads; filters work.
   - Approve/Reject disabled when no declared key.
   - Override and Release to ATLAS render correctly.
   - No console errors.

3. `/admin/grading-profiles`
   - Active year preselects.
   - Archived year is read-only.
   - Reset/Add/Edit buttons render and enabled/disabled correctly.
   - No console errors.

4. `/admin/health`
   - Subject Classification card renders.
   - Database is online.
   - No console errors.

5. `/admin` — Dashboard still loads.

Console rule:

- Fail on any **new** console error.
- Known/allowed error while EnrollPro is offline:
  `502` on `/api/integration/media/photo-urls`.
- Report every console error, including the known one.

Screenshots:

- Save under the evidence directory:
  `C:\Users\Sean\AppData\Local\Temp\opencode\hardcoded-fixes-<date>\`
- Do not commit large screenshots.
- Include the paths in the report.

### 11.3.1 UI drift guardrails

Load and follow the repo skills before touching UI:

- `design-system`
- `ui-design`
- `frontend-design`
- `accessibility`
- `doesntbreak`
- `vercel-react-best-practices`

Read `AGENTS.md` → Design System. Reuse the existing patterns; do not invent a new
visual language.

Rules:

- Use `PageHeader` for the page header.
- Use `Card`, `Badge`, `Button`, `DataTable`, `AppModal`, `ConfirmDialog` where they fit.
- Use semantic tokens only:
  - `text-foreground`, `text-muted-foreground`, `bg-card`, `bg-muted`, `border-border`,
    `text-primary`, `bg-primary`, `text-destructive`.
- Do not use `text-gray-*`, `text-slate-*`, `text-zinc-*`, `bg-blue-*`, or inline colors.
- Do not use `font-black` or `font-light`.
- Page root: `space-y-6`.
- Match the existing Grading Profiles and Subject Classification page rhythm.
- Do not change unrelated pages.
- Do not fork shared components; extend them or add a small local component.
- If a new shared pattern is needed, stop and report instead of inventing one.

UI drift checks:

1. Capture before/after screenshots at:
   - 1366×768 desktop
   - 390×844 mobile
2. Compare:
   - Header, spacing, card radius, borders, badges, buttons.
   - No overlapping or squished cards.
   - No text clipping.
   - Inputs and buttons remain tappable (at least ~40px high).
   - No horizontal scroll:
     `document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`
3. Dark mode:
   - Use Playwright `emulateMedia({ colorScheme: "dark" })`.
   - Text remains readable; no white-on-white or black-on-black.
4. After H1 is committed, capture the **new baseline** for the four admin pages.
   H2/H3/H7 must not visually drift from that baseline except for their intended change.
5. For H1, list every intentional visual change in the report.

Screenshots go under the evidence directory, not the repo.

If the page looks different from the rest of the admin portal, fix it before
committing.

### 11.4 Database safety / anti-regression

For H1, H2, H3, H7 there must be **zero grade writes**.

After each task:

- `Grade` count unchanged.
- No `Grade` row with `updatedAt` after the task started.
- `ClassAssignment` count unchanged.
- `Subject` count unchanged unless the task explicitly creates data.
- `GradingConfig` / `GradingProfile` / `TransmutationEntry` counts unchanged
  unless the task explicitly changes them (H3 may reset profile values, not counts).
- `prisma migrate status` shows no pending migrations.
- No new `AuditLog` entries with `CLASSIFICATION` or `GradingProfile` unless the
  task explicitly triggers them.

If a grade or assignment count changes unexpectedly, stop and report immediately.

### 11.5 PM2 log rules

Only entries **after the task started** count. Older errors in the log buffer are
history, not a regression.

Allowed known warnings in this local environment:

- EnrollPro offline / timeout / fast-fail.
- EnrollPro media signed URL failures.
- AIMS/EnrollPro development-host warnings.
- SyncCoordinator partial sync because EnrollPro is offline.

Fail on:

- `Invalid prisma` / missing column / missing table.
- `Unhandled` / `FATAL` / uncaught exception.
- New `[GradingWeights]` errors.
- New `SubjectClassification` / `GradingProfile` errors.
- Server crash or restart loop.
- Client build/HMR errors caused by the change.

Capture:

```bash
pm2 logs server --lines 200 --nostream
pm2 logs client --lines 100 --nostream
```

Save the relevant excerpts to the evidence directory.

### 11.6 Evidence bundle

At the end, provide:

- Starting and ending commit hashes.
- Per-task commit hashes.
- `pnpm run verify` summary (passed/skipped).
- Playwright page results and screenshots paths.
- PM2 log excerpts (allowed warnings vs new errors).
- Database count before/after.
- Any known limitation.
- Rollback commands.

### 11.7 Definition of done

A task is done only when all are true:

- [ ] Code + tests implemented.
- [ ] `pnpm run verify` passes.
- [ ] No new PM2 errors.
- [ ] Playwright pages load with no new console errors.
- [ ] UI drift guardrails pass: existing design system, no banned colors, no horizontal scroll,
      no text clipping, dark mode readable.
- [ ] No grade or historical data changed.
- [ ] No duplicate/missing subjects on Grading Config.
- [ ] Task committed separately.
- [ ] Evidence recorded.

### 11.8 Final stop

After H7:

- Leave the worktree clean.
- Do not start H4/H5/H6/H9/H10.
- Do not change the classification mode.
- Post the full report using the format in §10.

---

## 12. Reference map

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

---

## 13. Execution log — 2026-11-29

| Task | Commit | Result |
|---|---|---|
| H1.1 | `3196dfd` | Core, MAPEH, and TLE always render. Zero-usage groups show a muted “No active classes” badge and stay editable; only the legacy Math & Science card is usage-gated. |
| H2 | `a476d84` | `GET /admin/subject-classification/programs` returns distinct `Subject.programCodes` + `Section.program` values. The filter builds options from that list; REGULAR is the only forced code. |
| H3 | `84d28d8` | Reset targets the active school year. A year without built-in defaults returns 409 `NO_BUILT_IN_DEFAULTS` instead of rewriting 2026-2027. Archived years stay read-only. |
| H7 | `27363d1` | `SUPPORTED_ATLAS_CATALOG_VERSIONS` registry + `isSupportedAtlasCatalogVersion`. Missing/unknown versions fall back, log once, and remain in `SyncHistory.metadata`. |
| H4 | `7bf5a3d` | SF10 rows resolve from `learningAreaCode` / `learningAreaLabel` / `componentOf` / `displayOrder`; both DepEd maps stay as fallback. The payload gains additive `learningAreas` + `sf10Area*` fields. |
| H8 | `8a779dd` | `gradingConstants.ts` exports `PASSING_GRADE = 75` and `FLOOR_GRADE = 60`. Promotion, remedial, prior-school validation, and the ECR helper table consume them. Values unchanged. |

Stopped after H8 per the follow-up brief. H5/H6/H9/H10 were not started,
`SUBJECT_CLASSIFICATION_MODE` is unchanged, and no grade, weight, formula, or
historical row was touched.

Verification: `pnpm run verify` → 841 passed / 77 skipped / 119 files, 0 lint errors.
Database counts unchanged across both tasks (Grade 3030, ClassAssignment 346, Subject 77,
GradingConfig 4, GradingProfile 3, TransmutationEntry 41) and `Grade.updatedAt` max stayed
`2026-11-29T05:46:03.494Z`.

## 14. Follow-up - live SF9/SF10 verification - 2026-11-29

The H4 report listed the SF9/SF10 page as unverified because no registrar login was
available. A registrar account was found afterwards, so the page was opened for real. The
run was read-only: no grades were entered, no forms were printed, and no sync was triggered
by hand.

Setup: registrar portal → School Forms → Student Forms → `2023-2024` → Grade 7 →
section `BONIFACIO (STE)` (10 learners, `STE` badge).

| Check | Result |
|---|---|
| SF9 Report Card preview | Renders; learning areas alphabetical (`Araling Panlipunan, EsP, English, Environmental Science, Filipino, MAPEH, Mathematics, Research, Science, TLE`); band table `90-100 / 80-89 / 75-79 / 65-74 / 0-64` unchanged |
| SF10 Permanent Record preview | Renders; area order `Filipino, English, Mathematics, Science, Araling Panlipunan, EsP, TLE, MAPEH, Developmental Reading, SPA Specialization, Research, Environmental Science`; blank rows for the two ungraded specials match legacy output |
| SF10 school-year filter | Shows the "covers all school years" notice and disables the year combobox |
| Horizontal scroll | None (`scrollWidth === clientWidth` at 1530px on both forms) |
| Console errors | 0 (1 pre-existing warning) |
| Dark mode | Form paper stays white with dark text - intended for print |
| Database counts | Unchanged: Grade 3030, ClassAssignment 346, Subject 77, GradingConfig 4, GradingProfile 3, TransmutationEntry 41, Enrollment 91 |
| PM2 | No errors from the form requests; logs show the usual scheduler cycles |

Every area resolved from the fallback path (`source: FALLBACK`), which is expected: this
database still has no ATLAS learning-area metadata. The metadata path stays covered by
`server/src/__tests__/sf10-learning-areas.test.ts`.

Two sync warnings seen in the same log window, both pre-existing and still open:

- `[AtlasClassification] subjectCatalogVersion (missing) is not one of 2026.1` - ATLAS has
  not sent the catalog version yet, so classification fields are still skipped.
- `ATLAS active year 1 ≠ EnrollPro active year 2 - partial rollover` - ATLAS and EnrollPro
  disagree on the active school year; teaching load was not applied in that cycle.

EnrollPro reported 61 learners and 12 sections on every cycle, matching SMART's 61 students,
so the earlier 61-vs-62 discrepancy is closed.

## 15. Follow-up - SF10 ghost rows - 2026-11-29

Opening a real SF10 exposed a defect the API-only checks had missed: blank learning-area
rows. Eduardo Reyes (LRN 202300000003, 7-BONIFACIO) printed **Developmental Reading** and
**Special Program in the Arts: Specialization** with no ratings, inside an STE section.

Cause: SF10 seeds one row per class assignment on the section, then fills ratings from
`Grade`. Every section in 2023-2024 carries two batches - a stale EnrollPro batch archived
by the later ATLAS teaching-load sync, and the live batch. The stale batch contributed
subjects that no learner was ever graded in.

| Measure | Value |
|---|---|
| Class assignments, 2023-2024 | 234 |
| Archived leftovers with 0 grades | 106 |
| Sections carrying a stale batch | 12 |
| Sections printing ghost rows | 8 |
| Learners affected today | 31 (7-AGUINALDO, 7-BONIFACIO, 8-MAKATAO) |
| Ghost rows removed | 62 |

Fix (`0f2296b`): archived assignments render only when the learner has grades on them -
the same rule `sf9Composer.ts` already used. A school year whose assignments are all
archived keeps every row, so historical forms are unchanged. Graded rows are merged from
`Grade` records separately, so no graded row can disappear.

Verification:

- `pnpm run verify` → **843 passed** (+2) / 77 skipped / 120 files, 0 lint errors.
- `server/src/__tests__/sf10-archived-rows.test.ts` covers both branches and fails without
  the fix (checked by stashing `sf10.ts`).
- Read-only sweep of all 61 learners in 2023-2024: **528 rows, 0 blank rows**.
- Eduardo's SF10 now prints 10 areas; general average still 99; no horizontal scroll;
  0 console errors. Screenshot: `h4-sf10-after-ghost-fix.png`.
- PM2 restarted clean; no new errors in the server log.

Not changed: grade math, weights, schema, historical rows. The stale assignment rows were
left in the database - this fix stops them reaching the form, it does not delete data.

Note for the rollover: the ATLAS teaching-load version moved from `14000000` to `19000000`
during this session and the sync reports `preserved=106` archived assignments, so the stale
batch survives future syncs and will keep being filtered by this rule.

## 16. Rollover rehearsal + dual-read shadow — 2026-11-29

Rehearsal on `smart_test_db` only. `smart_db` was read-only throughout; its 17
rehearsal-relevant tables match the pre-run baseline exactly (row counts and
`max(updatedAt)`). Tomorrow's procedure: `docs/RUNBOOK_ROLLOVER_2026-11-30.md`.

### 16.1 Preflight (G0)

| Check | Result |
|---|---|
| HEAD | `b10b476`, worktree clean |
| `pnpm run verify` (test DB) | 843 passed / 77 skipped / 120 files, 0 lint errors |
| `smart_test_db` schema | 19/19 enums and 538/538 app columns identical to `smart_db` |
| Schema build method | `prisma db push` — `migrate deploy` fails on missing enum `Term` (§16.5) |
| Server quiesced | live sync rewrites `updatedAt` every ~5 min, so the baseline needed `pm2 stop server` |

### 16.2 Sandbox (G1)

Copied `SchoolYear, User, Teacher, Student, Subject, Section, Enrollment,
ClassAssignment, Grade, GradeSnapshot, RemedialClass, TermGradeLock,
YearGradeLock, GradingConfig, GradingProfile, TransmutationEntry,
SystemSettings` with explicit column lists and `json_populate_recordset`.
Every table matched the source exactly (count + `md5(jsonb_agg(to_jsonb(t)))`):

```
SchoolYear 2, User 46, Teacher 45, Student 61, Subject 77, Section 24,
Enrollment 91, ClassAssignment 346, Grade 3030, GradeSnapshot 6060,
RemedialClass 0, TermGradeLock 6, YearGradeLock 2, GradingConfig 4,
GradingProfile 3, TransmutationEntry 41, SystemSettings 1
```

Column order differs between `smart_db` (built incrementally) and
`smart_test_db` (`db push`), so comparisons must use jsonb row images or explicit
column names, never `t::text` positionally.

### 16.3 Rollover chain (G2)

`server/scripts/rehearse-rollover-chain.ts` drives
`ensureSchoolYearFromEnrollPro()` → `handleYearChangeRollover()` →
`archiveYearInTx()`; only the EnrollPro announcement is stubbed.

| Step | Outgoing | Incoming | Grades | Sections | Assignments | Lock |
|---|---|---|---|---|---|---|
| T1→T2 | 2023-2024 ARCHIVED | 2024-2025 ACTIVE | 1,950 preserved / 1,950 archived | 12 preserved, all COMPLETED | 234 preserved, 0 active | YEAR_LOCKED |
| T2→T3 | 2024-2025 ARCHIVED | 2025-2026 ACTIVE | 0 | 0 | 0 | YEAR_LOCKED |
| T3→T4 | 2025-2026 ARCHIVED | 2026-2027 ACTIVE | 0 | 0 | 0 | YEAR_LOCKED |

53/53 checks passed: exactly one ACTIVE year after every advance, start/end
dates preserved, global grade count 3,030 and the 24-subject distribution
unchanged, no duplicate section/assignment rows, archived-year writes rejected
with `ARCHIVED` (existing grade) and `YEAR_LOCKED` (new grade).

Negative control: disabling the remedial guard in `archiveYearInTx` turned the
run red (48/53) on exactly the five guard assertions; restoring the guard made
it green again.

Deliberate blocker: an enrollment set to `CONDITIONALLY_PROMOTED` with a
`PENDING` `RemedialClass` refused the rollover, reverted `SystemSettings` to
2023-2024, unlocked the year, and archived nothing.

### 16.4 Dual-read (G3)

New `GET`-free runtime field on `resolveEffectiveWeightsForClassAssignment()`:
DUAL returns a `shadow` record (`requestedProfileKey`, `profileKey`,
`profileWeights`, `missingProfile`, `mismatch`) and logs missing profiles once.
No writes, no schema change, official weights still legacy.

Evidence on a 2026-2027 section using `CORE_2026` / `MAPEH_2026` / `TLE_2026`:

| Subject | Legacy official | Shadow profile | Mismatch | Missing |
|---|---|---|---|---|
| CORE | 20/50/30 → 84 → 86 | 20/50/30 | none | no |
| MAPEH | 20/60/20 → 84.4 → 87 | 20/60/20 | none | no |
| TLE | 20/60/20 → 84.4 → 87 | 20/60/20 | none | no |
| CUSTOM | 20/50/30 → 84 → 86 | 10/70/20 | yes | no |
| CROSS-YEAR | 20/50/30 → 84 → 86 | none (profile exists only for 2027-2028) | none | **yes** |

Official grades were byte-identical between LEGACY and DUAL (`official JSON
identical: true`). DUAL wrote nothing (grade count unchanged). Cross-year
profiles are never borrowed; the subject falls back to legacy and is flagged.

### 16.5 Anti-regression (G4)

- `pnpm run verify` → **851 passed** (+8) / 77 skipped / 122 files, 0 lint errors.
- New tests: `dual-read-shadow.test.ts` (6) and `rollover-remedial-guard.test.ts` (2).
  Both were observed RED before their implementation/guard, then GREEN after.
  The test database must be clean (`db push --force-reset`) — leftover sandbox
  rows collide with `grading-profiles-admin` and the ATLAS classification tests.
- `smart_db` rows + `max(updatedAt)` identical to the frozen G0 baseline across
  all 17 tables (zero writes by the rehearsal).
- PM2 restarted clean; 0 error-level server entries after the restart; client
  Vite ready; `/api/health` 200.
- Playwright 1366×900 with real logins: `/admin/grading`,
  `/admin/subject-classification`, `/admin/grading-profiles`, `/admin/health`,
  and registrar SF10 (Eduardo Reyes, 7-BONIFACIO). All loaded, 0 console errors,
  `scrollWidth === clientWidth`, stable layout, dark tokens at 17.1:1 contrast.
  Pre-existing `text-zinc-*`/`border-zinc-200` weight badges remain on the admin
  pages (not touched by this task). The SF10 paper stays white; forcing `.dark`
  makes its inherited text light, but the app has no dark-mode toggle, so this
  is unreachable today (noted for a future theme task).
- Screenshots: `rollover-rehearsal-2026-11-29/g4/screenshots/`.

### 16.6 Findings and non-goals

- **Blocked rollover leaves a stray ACTIVE year**: `ensureSchoolYearFromEnrollPro`
  creates the incoming year with `status = "ACTIVE"` before the archive runs; a
  refusal reverts settings but leaves the row ACTIVE. Clear blockers before the
  real run so the guard never fires. Not fixed here (no schema/flow change in
  scope).
- **Migration chain cannot build a fresh DB**: `20260829120000_t2_t3…` references
  enum `Term`, which no migration creates. Test DBs use `prisma db push`. Not
  fixed here.
- **Live sync rewrites `updatedAt`** on seven tables every cycle; freeze the
  server for any baseline.
- **Rollover does not clone sections/assignments**; EnrollPro's sync creates the
  new year's rows. The archive preserves and deactivates the old ones.
- Not started: H5, H6, H9, H10. `SUBJECT_CLASSIFICATION_MODE` remains unset.
  No grading formula, weight, schema, or historical row changed.

Commits: `cb37707` (rehearsal + remedial guard test), `6b38537` (DUAL shadow),
plus this docs commit. `server/scripts/rollover-preflight.ts` is the read-only
readiness checker used by the runbook.

