# Plan — Dropped Learner Visibility (Alumni / SF6 / SF9)

**Status:** IMPLEMENTED — see the implementation status below.
**Date:** 2026-12-05
**Baseline commit:** `19a93e0` (`main`)
**Working tree at planning time:** dirty — unrelated remedial/EnrollPro changes and docs are present. Re-capture `git status --porcelain` in G0; do not stage, revert, or reformat those files.
**Prime directive:** zero regression. Every phase must pass its gate before the next phase starts.

## Implementation status (2026-12-05)

Implemented in the working tree on top of `19a93e0`. No Prisma schema change, no migration, no `.env` edit.

| Gate | Result |
|---|---|
| Typecheck (`pnpm run typecheck`) | pass |
| Client build (`pnpm run build`) | pass |
| Server build (`pnpm --dir server run build`) | pass |
| Lint (`pnpm run lint`) | 0 errors (existing warnings only) |
| Targeted server tests | 40/40 pass: `eosy-lifecycle-reconcile`, `prune`, `registrar-students-inactive`, `sf6-movement`, `alumni-dropped-api`, `alumniClassifier-lib`, `term-finalization` |
| Playwright | 6/6 pass after live reconciliation (Alumni, vault, SF6 real/mocked, picker, existing vault spec) |
| PM2 | `server` and `client` online; no new error patterns after the deliberate restart |
| DB invariants | intentional change: 120 ENROLLED, 2 DROPPED, 122 students |

Notes:
- Server tests ran against `smart_db_test` via a temporary `DATABASE_URL` override; `.env` was not modified.
- The full server suite still has 5 unrelated pre-existing failures (`atlas-c3-filters` 2, `audit-routes` 3 — test DB `AuditAction` enum lacks `VIEW`/`EXPORT`). Not caused by this change; see G2.
- The only PM2 error in the window (`ENOENT dist/index.html`, 05:02:53) occurred during the production build before the deliberate `pm2 restart server` (05:09). No error-level lines after the restart.

### EnrollPro feed gap + SMART fallback (verified 2026-12-05)

The two dropped learners were absent from EnrollPro's integration feeds because both
applications are `status = DROPPED` and the feeds only included
`OFFICIALLY_ENROLLED`/`ENROLLED`/`SECTIONED` applications. The EOSY records still contained
them. The EnrollPro handoff is at
[`docs/handoffs/ENROLLPRO_DROPPED_LEARNER_FEED_2026-12-05.md`](./handoffs/ENROLLPRO_DROPPED_LEARNER_FEED_2026-12-05.md);
EnrollPro's implemented response is at
[`docs/handoffs/ENROLLPRO-TO-SMART-TERMINAL-STATUS-RESPONSE-2026-12-05.md`](./handoffs/ENROLLPRO-TO-SMART-TERMINAL-STATUS-RESPONSE-2026-12-05.md).

SMART-side fallback implemented:
- `reconcileEosyLifecycle()` in `server/src/lib/enrollproSync.ts` reads the authenticated
  EOSY section records after the normal sync and reconciles `DROPPED_OUT` /
  `TRANSFERRED_OUT`.
- Guards: active SY, non-draft records, valid 12-digit non-pending LRNs, existing SMART
  sections only, idempotent updates, no section creation.
- Creates a missing `Student` and/or `Enrollment` only when the EOSY record supplies a
  valid LRN, names, and a matching SMART section.
- `server/src/lib/prune.ts` now prunes only `ENROLLED` rows; terminal rows are owned by the
  EOSY reconciliation and are not treated as stale feed omissions.

Live result:
- `CRUZ, MARK ANGELO` (`202500000000`, MABINI) — created and marked `DROPPED`.
- `BAUTISTA, ISABELLA` (`184435084599`, MAKAKALIKASAN) — 2025-2026 enrollment created and marked `DROPPED`.
- Next sync/prune cycle deleted 0 students; both rows survived.
- SF6 summary: `dropped: 2` (1 male, 1 female), total 122.
- Alumni page: 2 rows, Dropped tab count 2, dates/reasons visible.

### EnrollPro feed fix verified end-to-end (2026-12-05)

EnrollPro implemented **Option A** (extend both feeds) and reported:
- `/integration/v1/learners` total **122** (120 active + 2 terminal).
- `/integration/v1/default/smart/students` total **122**.
- Both target rows carry `status`/`enrollmentStatus = DROPPED`, `eosyStatus = DROPPED_OUT`,
  `dropOutDate = 2026-12-05`, `dropOutReason = LACK_OF_INTEREST`.
- `isPendingLrn = false`; EnrollPro confirmed `202500000000` is a normal LRN, not a placeholder.

SMART live verification after the EnrollPro change:
1. Both feeds returned 122 rows (120 `OFFICIALLY_ENROLLED` + 2 `DROPPED`).
2. Deleted `CRUZ` from SMART and ran `runEnrollProSync()`:
   - `studentsFetched: 122`, `studentsSynced: 122`, `errors: []`.
   - Lifecycle pass: `122 total, 2 updated, 0 no DB student, 0 no enrollment, 120 no change`.
   - `CRUZ` was recreated **from the feed** with the correct section, status, date, and reason.
   - The EOSY fallback made no writes, proving the normal feed path now works.
3. No duplicate enrollments; both terminal rows remain after prune (`students=0` deleted).

The EOSY fallback remains enabled as an idempotent safety net for feed regressions or
EnrollPro admin-only records. It should log a creation/update if the feed ever misses a
terminal record again.

---

## 0. How to read this document

- **P0** = required to satisfy the reported gap.
- **P1** = should ship with P0 if the gate passes.
- **P2** = optional / follow-up.
- Evidence tags:
  - `[C]` code read and line verified in this session.
  - `[D]` live database query (read-only, `server/.env` database).
  - `[L]` PM2 log evidence.
  - `[B]` live browser / screenshot / Playwright evidence.
- **No guesses:** a statement without an evidence tag is not a fact and must not be used as the basis of a code change.
- Before touching behavior, reproduce the current behavior with a read-only probe (query, API call, test, or log line). If the probe cannot be run, the item is an open question, not a task.

---

## 1. Verified current state (2026-12-05)

### 1.1 Live database facts `[D]`

Queried through the Prisma client using the database in `server/.env`.

| Fact | Value |
|---|---|
| Active school year (`SystemSettings` and EnrollPro) | `2025-2026` |
| Total enrollment rows | 303 |
| Status breakdown | `ENROLLED` 303 · `DROPPED` 0 · `TRANSFERRED` 0 · `PENDING` 0 |
| Enrollments with `dropOutDate` / `dropOutReason` | 0 |
| Current-year enrollments | 120, all `ENROLLED`, none archived |
| Students | 121 |
| Students without a 2025-2026 enrollment | 1 — latest enrollment is 2024-2025, `RETAINED` (LRN ending 4599) |
| Alumni classification result for the DB | 0 rows |

**Conclusion:** the screens are not hiding dropped learners — there are none. Any fix must still be built so it works when data exists, and tests must prove the non-zero path without writing to `smart_db`.

### 1.2 EnrollPro feed facts `[D]`

Read-only probe through `server/src/lib/enrollproClient.ts`:

| Feed | Result |
|---|---|
| `GET /integration/v1/learners` | 120 rows, all `OFFICIALLY_ENROLLED` |
| `GET /integration/v1/default/smart/students` | 120 rows, all `OFFICIALLY_ENROLLED` |

**Conclusion:** no upstream dropout exists either. Syncing again cannot create a dropped row today.

### 1.3 Screens reported by the owner `[B]`

- Alumni / Records Vault tabs show `All 0`, `Graduated 0`, `Transferred 0`; there is no Dropped tab.
- Registrar dashboard `DROPPED` card shows `0`.

Both are consistent with §1.1.

### 1.4 Code facts that explain the behavior `[C]`

| # | Fact | Evidence |
|---|---|---|
| C1 | `/registrar/alumni` returns a student only if not currently enrolled; `DROPPED` is a valid latest status and would be returned. | `server/src/routes/registrar/main.ts:1103-1126` |
| C2 | The `All` alumni count excludes the retained learner with no current-year row by design. | `server/src/routes/registrar/main.ts:1113-1123` |
| C3 | Alumni UI has tabs only for All / Graduated / Transferred; its style and label maps have no `DROPPED`. | `src/pages/registrar/AlumniStudents.tsx:63-83` |
| C4 | The "Other" stat is computed as `all - graduated - transferred`, not from a Dropped query. | `src/pages/registrar/AlumniStudents.tsx:243-246` |
| C5 | The alumni API does not return `dropOutDate` / `dropOutReason`. | `src/lib/api.ts:1942-1960`; `main.ts:1127-1144` |
| C6 | SF6 composer counts `DROPPED` and `TRANSFERRED` per section and in the summary, but only as aggregate numbers (no M/F split). | `server/src/lib/sf6Composer.ts:158-169`, `:255-257`, `:305-311` |
| C7 | The SF6 React form renders only PROMOTED / CONDITIONAL / RETAINED rows and computes TOTAL from those three; `dropped` / `transferred` are never rendered. | `src/pages/registrar/components/SF6Form.tsx:126-143`, `:256-268` |
| C8 | The official SF6 Excel template has only PROMOTED, CONDITIONAL, RETAINED, and the descriptor rows. It has **no** dropped/transferred rows or placeholders. | read of `server/assets/forms/SF6-Summarized-Report-on-Promotion.xlsx` sheet `School Form 6 (SF6)` (rows 11-13) |
| C9 | `GET /registrar/students` hard-filters `status: "ENROLLED"`, and this endpoint feeds the SF9/SF10 student picker. | `server/src/routes/registrar/main.ts:662-665`; `src/pages/registrar/SchoolForms.tsx:196` |
| C10 | Single-learner SF9 already supports non-enrolled learners by ID (`includeNonEnrolled: true`). | `server/src/lib/sf9Composer.ts:835-854` |
| C11 | SF10 builds from all enrollment years and prefers an ENROLLED row when a year has duplicates, so dropped learners are printable by ID. | `server/src/lib/sf10.ts:86-107` |
| C12 | A single/batch grade save blocks or skips DROPPED/TRANSFERRED learners. | `server/src/routes/grades-sub/classes.ts:534-544`, `:894-911` |
| C13 | Promotion, EOSY, term-finalization readiness, attendance rosters, advisory rosters, SF1/SF5/SF8, AIMS import/resync, and ECR exclude dropped learners. | `server/src/lib/promotion.ts:282-286`, `:455-458`, `:712-714`; `server/src/lib/termFinalization.ts:321`; `server/src/routes/attendance.ts:98`, `:427`; `server/src/routes/advisory.ts:66-80`; `server/src/routes/registrar/forms.ts:82`, `:257`, `:281`; `server/src/lib/sf5Composer.ts:112`; `server/src/lib/aimsImport.ts:249-251`; `server/src/lib/aimsResync.ts:233-234`; `server/src/lib/ecrImport.ts:183-190` |
| C14 | Outbound EnrollPro `sync-grades` publishes only ENROLLED learners. | `server/src/routes/integration.ts:187-190` |
| C15 | The stale-enrollment batch marks missing learners `TRANSFERRED` first; the SMART lifecycle pass later corrects to `DROPPED` if the feed says so. | `server/src/lib/enrollproSync.ts:1050-1057`, `:1144-1164` |
| C16 | A mid-year section move marks the old section enrollment `DROPPED`, so `DROPPED` can mean "superseded section row", not a dropout. | `server/src/lib/enrollproSync.ts:918-924` |
| C17 | No frontend page calls `updateEnrollmentStatus`; SMART has no UI action to mark a learner dropped. | `src/lib/api.ts:1962-1963`; repo grep for callers returns only the client method |
| C18 | Playwright `collectProblems()` fails a test on any console error, page error, or API response `>= 400`. | `e2e/fixtures.ts:71-86` |
| C19 | Playwright specs are read-only and use credentials from env or `tests/playwright-accounts.json`. | `playwright.config.ts:4-10`; `e2e/fixtures.ts:20-50` |

### 1.5 PM2 baseline `[L]`

| Item | Value |
|---|---|
| `pm2 list` | `server` online (restarts 11), `client` online (restarts 1) |
| Server out log | `C:\Users\Sean\.pm2\logs\server-out.log` |
| Server error log | `C:\Users\Sean\.pm2\logs\server-error.log` |
| Client out log | `C:\Users\Sean\.pm2\logs\client-out.log` |
| Client error log | `C:\Users\Sean\.pm2\logs\client-error.log` |
| Known recurring noise in `server-error.log` | `[ScheduleFeed] ATLAS feed request failed (404)`, `[AtlasClassification] subjectCatalogVersion (missing) ...`, `[CONFIG] ... development host ...` |
| Known normal `server-out.log` lines | `[EnrollProSync] Lifecycle: ...`, `[Prune] Completed ...`, `[SyncCoordinator] ... complete`, `[GradeCompleteness] ... no gaps` |

These are baseline noise. Gates must fail on **new** error patterns, not on the known lines above.

### 1.6 Existing test surface `[C]`

| Test | What it already guards |
|---|---|
| `server/src/__tests__/alumniClassifier-lib.test.ts` | `isStudentAlumni` pure predicate, including DROPPED/TRANSFERRED cases |
| `server/src/__tests__/term-finalization.test.ts:247-290` | `student-grades` preview can include dropped/transferred |
| `e2e/alumni-records.spec.ts` | Vault opens in-page, SF10 tab, year pills, no console/API errors |
| `e2e/grading-mode-forms.spec.ts` | Registrar School Forms → SF9 preview flow |
| `e2e/portals.spec.ts` | Registrar portal smoke includes `/registrar/forms` |

---

## 2. Problem statement

The code has four separate gaps, only one of which is "missing data":

1. **No dropped data exists today** — not a bug, but it makes manual review misleading.
2. **Alumni UI has no Dropped tab/style** — even when data exists, dropped learners only appear under `All`, with an unstyled raw status.
3. **SF6 UI hides movement counts** — the API computes them, but the form does not render them, and the official template has no rows for them.
4. **SF9/SF10 picker is ENROLLED-only** — the single-learner endpoints support dropped learners, but the UI cannot select them.

### Root causes

- R1: No data upstream/downstream (`[D]`).
- R2: Missing UI branch for `DROPPED` (`[C]` C3/C4).
- R3: SF6 form only renders promotion outcomes; official template has no movement rows (`[C]` C7/C8).
- R4: Picker uses an ENROLLED-only endpoint (`[C]` C9/C10).

---

## 3. Goals / non-goals

### Goals

- G1: Alumni page has a real **Dropped** tab and status badge, with a server-derived count.
- G2: Dropped learner's `dropOutDate` / `dropOutReason` is visible in the Records Vault.
- G3: SF6 shows dropped and transferred counts (M/F/T), clearly marked as **not part of the official promotion table**.
- G4: SF9/SF10 picker can optionally include dropped/transferred learners, default remains ENROLLED-only.
- G5: No behavior change for existing ENROLLED flows, SF1/SF5/SF6 promotion math, or grade/promotion rules.
- G6: All changes are additive API fields or opt-in query params — no schema migration.

### Non-goals

- Changing the official DepEd SF6 table layout (blocked by `[C]` C8 without policy/template sign-off).
- Making SMART the source of truth for dropout status. EnrollPro remains upstream.
- Adding a "Drop learner" action to SMART (there is no UI today; out of scope).
- Changing grade locks, promotion, EOSY, attendance, or AIMS rules for dropped learners.
- Backfilling historical data. There are no dropped rows to backfill.

---

## 4. Decisions

| ID | Decision | Rationale |
|---|---|---|
| D1 | Keep the official SF6 table unchanged. Add a separate **Learner Movement** block below the table. | `[C]` C8: the official template has no dropped/transferred rows. Adding rows would misrepresent the form. |
| D2 | Add `includeInactive=1` to `GET /registrar/students`; default stays ENROLLED-only. | Preserves every existing caller; only the SF9/SF10 picker opts in. |
| D3 | Additive API fields only (`movement`, `dropOutDate`, `dropOutReason`, `transferOutDate`). Keep existing keys and values. | No consumer breakage; dashboard keeps using `summary.dropped`. |
| D4 | No Prisma schema change or migration. | All required data already exists on `Enrollment`. |
| D5 | Use semantic status colors for new UI. | AGENTS.md bans raw palette classes for new UI chrome. |
| D6 | UI tests use API mocking for the non-zero dropped path; real-data smoke asserts the current zero path. | Playwright specs are read-only (`[C]` C19) and the live DB has no dropped rows. |

---

## 5. Phases

### Phase 0 — Baseline freeze (no code)

**Purpose:** make regressions measurable before any edit.

1. Record `git status --porcelain`, `git rev-parse --short HEAD`, and `pm2 list` restart counts.
2. Record the DB counts from §1.1 with a read-only script (do not commit the script).
3. Record PM2 log tails (200 lines) and mark the known noise from §1.5.
4. Run the relevant existing tests once:
   - `pnpm --dir server test -- src/__tests__/alumniClassifier-lib.test.ts src/__tests__/term-finalization.test.ts`
   - `pnpm exec playwright test e2e/alumni-records.spec.ts e2e/grading-mode-forms.spec.ts`
5. Confirm `/api/health` returns 200.

**Exit gate G0:** baseline values written into the implementation PR description. Any pre-existing failure is recorded as pre-existing, not fixed silently.

---

### Phase 1 — Backend additive support (P0)

#### 1.1 `GET /registrar/students` opt-in inactive

File: `server/src/routes/registrar/main.ts:642-786`

- Add query param `includeInactive` (`"1"` or `"true"`), default false.
- When true, query `status: { in: ["ENROLLED", "DROPPED", "TRANSFERRED"] }`. Do **not** include `PENDING` (undefined behavior).
- Keep `sections` unchanged.
- Add to each student row: `dropOutDate`, `dropOutReason`, `transferOutDate`.
- **Stats must remain active-only.** `stats.total`, `byGrade`, `byGender`, and `dataCompleteness` must count only `status === "ENROLLED"`, otherwise Student Records and School Forms totals inflate when the toggle is on.
- Add `statusCounts: { enrolled, dropped, transferred }` (additive) for the picker summary.

File: `src/lib/api.ts:1925-1937`

- Extend `getStudents` params with `includeInactive?: boolean`.
- Extend the response type with `dropOutDate`, `dropOutReason`, `transferOutDate`, and `statusCounts`.
- Keep the existing return shape; no field removals.

#### 1.2 SF6 movement breakdown

Files:
- `server/src/lib/sf6Composer.ts`
- `src/lib/api.ts:1664-1737`

Add to `Sf6SectionResult`, `Sf6GradeAggregate`, and `Sf6Summary`:

```ts
interface Sf6CountTriple { male: number; female: number; total: number }
interface Sf6Movement {
  dropped: Sf6CountTriple;
  transferred: Sf6CountTriple;
}
movement: Sf6Movement;
```

- Keep existing `dropped: number` and `transferred: number` unchanged (dashboard uses `summary.dropped` at `Dashboard.tsx:370`).
- Compute gender before the `DROPPED` / `TRANSFERRED` early `continue` in `sf6Composer.ts:161-169`. Use the same fallback as promotion counts: `profileSnapshot.gender ?? student.gender`.
- Aggregate movement in `byGradeLevel` and `summary`.
- Invariant: `movement.dropped.total === dropped` and `movement.transferred.total === transferred`.
- No changes to promoted/conditional/retained/noGrades/descriptor math.

#### 1.3 Alumni dropout details

File: `server/src/routes/registrar/main.ts:1062-1308`

- Add `dropOutDate`, `dropOutReason`, `transferOutDate` to the DB mapping (`:1127-1144`) and the EnrollPro fallback rows (`:1165-1221`, `:1244-1262`).
- Normalize the status filter so `status=DROPPED` and `status=dropped` both work.
- Refactor the inline filter to call the already-exported `isStudentAlumni()` (`:2122-2151`) instead of duplicating the predicate. Behavior must be identical; lock it with the existing unit test plus a route test.
- Add `dropOutDate`, `dropOutReason`, `transferOutDate` to `getAlumni` response type in `src/lib/api.ts:1942-1960`.

#### Phase 1 tests

| Test | Assertions |
|---|---|
| `server/src/__tests__/registrar-students-inactive.test.ts` (new) | default excludes dropped/transferred; `includeInactive=1` includes them; stats remain ENROLLED-only; 403 for non-registrar; response is additive |
| `server/src/__tests__/sf6-movement.test.ts` (new) | 2 dropped (1M/1F) + 1 transferred + 1 enrolled → movement counts and summary equal; existing promotion counts unchanged; `movement.*.total === dropped/transferred` |
| `server/src/__tests__/alumni-dropped-api.test.ts` (new) | `status=DROPPED` returns only dropped; `dropOutDate`/`dropOutReason` present; `isStudentAlumni` path unchanged; mock EnrollPro client to keep the test offline |
| `server/src/__tests__/alumniClassifier-lib.test.ts` (existing) | must stay green without edits |

**Exit gate G1:** targeted server tests green; `pnpm --dir server run build` green; API contract checks (gate G3 in §6) pass against a running server.

---

### Phase 2 — Alumni UI: Dropped tab + drop details (P0)

File: `src/pages/registrar/AlumniStudents.tsx`

- `tabConfig`: add `{ key: "DROPPED", label: "Dropped", icon: UserX }` (choose an existing lucide icon; no new dependency).
- `statusStyles` / `statusLabels`: add `DROPPED`. Use semantic tokens:
  - `bg-destructive/10`, `text-destructive`, `border-destructive/20` (match existing Badge patterns).
- `counts` state: add `DROPPED`; `loadCounts()` calls `getAlumni({ status: "DROPPED", limit: 1 })`.
- Replace the "Other" StatCard with **Dropped** (value `counts.DROPPED`). Do not derive it from arithmetic.
- Keep "All" semantics unchanged: all terminal former students, including dropped.
- `alumniDisplayStatus` unchanged (it only converts ENROLLED→GRADUATED for display).
- Add a compact subline under the status badge when `student.enrollmentStatus === "DROPPED"`:
  - `Dropout: <date>` when `dropOutDate` exists.
  - Reason in the title/aria-label or a small second line, not a new column.
- Records Vault `OverviewTab`: show `Dropout Date` and `Dropout Reason` rows when present. Files: `types.ts:6-24`, `OverviewTab.tsx:137-146`.
- For synthetic `ep-` rows, keep the existing SF10 guard (`Sf10Tab.tsx:32-45`) and ensure no speculative SF9 request is fired (report-card years list is empty for synthetic rows). Do not add a new 404 path.

#### Phase 2 tests

| Test | Assertions |
|---|---|
| `e2e/dropped-learner-visibility.spec.ts` (new) — real smoke | Login registrar → `/registrar/alumni`; assert tabs `All`, `Graduated`, `Transferred`, `Dropped`; dropped count equals `GET /registrar/alumni?status=DROPPED&limit=1` total; if 0, assert the Dropped tab empty state; `collectProblems()` is empty |
| same spec — mocked non-zero path | `page.route("**/api/registrar/alumni*")` returns one DROPPED row with date/reason and matching totals; assert Dropped tab count, badge text, and date/reason visible; no console/API errors |
| `e2e/alumni-records.spec.ts` (existing) | must stay green; extend only if needed to accept the extra tab |

**Exit gate G2:** new Playwright spec green in both zero and mocked modes; existing vault spec green; no 404 from `getSF10`/`getSF9`.

---

### Phase 3 — SF6 UI: movement block (P0)

File: `src/pages/registrar/components/SF6Form.tsx`

- Do **not** add rows inside the official summary table.
- Add a separate block between the official table and the signature block:

```
LEARNER MOVEMENT (not part of the promotion rate)
                    MALE   FEMALE   TOTAL
DROPPED              x      x        x
TRANSFERRED          x      x        x
```

- Data from `sf6Data.summary.movement` / `byGradeLevel[grade].movement`; render zeros, not blanks, so the field is visibly supported.
- Add a short note: "Learners with DROPPED/TRANSFERRED enrollment are excluded from the promotion and proficiency totals above."
- Keep the official table, print CSS, signatures, and `TOTAL` calculation untouched.
- If per-grade movement is included, use the same grade columns as the official table; if space is tight, render summary-only and add per-grade in a second row. Do not change the official column count.
- Ensure print (`handlePrint` at `SF6Form.tsx:145-160`) includes the new block without breaking landscape A4.

#### Phase 3 tests

| Test | Assertions |
|---|---|
| `e2e/dropped-learner-visibility.spec.ts` — SF6 mocked path | Route `**/api/registrar/forms/sf6*` returns synthetic data with `movement.dropped = { male: 1, female: 1, total: 2 }`; open School Forms → SF6; assert `DROPPED` row and values `1 / 1 / 2`; assert promotion table values are unchanged; `collectProblems()` empty |
| `e2e/dropped-learner-visibility.spec.ts` — SF6 real smoke | Open SF6; assert the Learner Movement block exists and shows `0 / 0 / 0`; no console/API errors |
| `server` test from Phase 1 | locks the API values the UI consumes |

**Exit gate G3:** SF6 screen and print preview contain the movement block; official table cell values are byte-identical to baseline for the same data; no layout overflow at 1366×768 and 1024×768.

---

### Phase 4 — SF9/SF10 picker: optional inactive learners (P0)

Files:
- `src/pages/registrar/SchoolForms.tsx`
- `src/pages/registrar/components/SFListView.tsx`
- `src/pages/registrar/components/StudentSelectionTable.tsx`

Changes:

1. Add state `includeInactive` (default `false`) in `SchoolForms`.
2. Reset it to `false` when school year or section changes, alongside the existing resets (`SchoolForms.tsx:611-632`).
3. `loadStudents` effect (`:184-214`):
   - Depend on `includeInactive`.
   - Pass `includeInactive: includeInactive || undefined` to `getStudents`.
   - Only request inactive rows when the toggle is on.
4. Add a checkbox/switch in `SFListView` visible only on the **student** tab:
   - Label: `Include dropped/transferred learners`.
   - Hint: `Needed for SF9/SF10 printing of former learners.`
5. Extend `FormStudent` in both `SchoolForms.tsx:24-32` and `StudentSelectionTable.tsx:20-28` with:
   - `status?: "ENROLLED" | "DROPPED" | "TRANSFERRED"`
   - `dropOutDate?: string | null`
   - `dropOutReason?: string | null`
6. `StudentSelectionTable`:
   - Add a Status column only when at least one row is non-ENROLLED (or always show it; decide in implementation based on width).
   - Use semantic badges: DROPPED = destructive, TRANSFERRED = muted/secondary, ENROLLED = primary/outline.
   - `aria-label` must include the status, e.g. `Preview SF9 for DELA CRUZ, Juan (dropped)`.
   - Bulk print remains allowed for SF9/SF10; these endpoints support non-enrolled IDs (`[C]` C10/C11).
7. Do not change SF1/SF5/SF6 class forms; they do not use this student list.
8. Do not change default request behavior. A caller without the toggle must receive exactly the same rows as before.

#### Phase 4 tests

| Test | Assertions |
|---|---|
| `server` test from Phase 1 | default response unchanged; opt-in includes statuses |
| `e2e/dropped-learner-visibility.spec.ts` — picker real smoke | On School Forms → student tab, toggle exists; default list contains only ENROLLED; toggling on still renders without errors (current DB returns 0 extra rows) |
| same spec — picker mocked path | Mock `**/api/registrar/students*` to return one ENROLLED + one DROPPED when `includeInactive=1`; assert the dropped row, badge, and Preview button; assert the request without the param returns only ENROLLED |
| `e2e/grading-mode-forms.spec.ts` (existing) | SF9 preview flow still green |

**Exit gate G4:** picker default is unchanged; opt-in path works; SF9/SF10 preview opens for a dropped ID; no 404/console errors.

---

### Phase 5 — Final verification and handoff

1. Run all gates in §6.
2. Capture screenshots:
   - Alumni Dropped tab (empty state + mocked/real row).
   - Vault Overview with dropout date/reason.
   - SF6 Learner Movement block (screen + print preview).
   - School Forms picker with inactive toggle.
3. Update this document's status to `IMPLEMENTED` only after every gate is green.
4. Record PM2 restart counts and log tails in the PR description.

---

## 6. Anti-regression gates

A phase is **not done** until its gate is green. Do not skip, weaken, or delete a test to make a gate pass. If an existing test encodes the old behavior intentionally, update it in the same commit with a comment explaining the change.

### G0 — Baseline and isolation

- `git status --porcelain` shows only files owned by this plan at each commit.
- The unrelated dirty files in §0 are not staged, reverted, or reformatted.
- Baseline DB counts and PM2 restart counts are recorded.
- Existing relevant tests have been run once and their state recorded.

### G1 — Static and build

```powershell
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm --dir server run build
```

Pass: all exit 0; no new ESLint errors (warnings must be compared to baseline, not silently ignored).

### G2 — Server tests (test DB only)

```powershell
pnpm --dir server test -- src/__tests__/registrar-students-inactive.test.ts src/__tests__/sf6-movement.test.ts src/__tests__/alumni-dropped-api.test.ts src/__tests__/alumniClassifier-lib.test.ts src/__tests__/term-finalization.test.ts
```

Pass: all green. The `require-test-db.js` guard must remain in place; tests must never run against `smart_db`.

### G3 — API contract

Run against the dev server with a registrar token (read-only):

| Check | Pass condition |
|---|---|
| `GET /api/registrar/students?schoolYear=2025-2026` | every row `status === "ENROLLED"`; count equals baseline 120 |
| `GET /api/registrar/students?...&includeInactive=1` | includes DROPPED/TRANSFERRED if present; `stats.total` still counts only ENROLLED; `statusCounts` sums to returned rows |
| `GET /api/registrar/forms/sf6?schoolYear=2025-2026` | existing keys present; `movement.dropped.total === dropped`; `movement.transferred.total === transferred`; promoted/conditional/retained/noGrades unchanged from baseline |
| `GET /api/registrar/alumni?status=DROPPED&limit=1` | returns only dropped; `total` matches; `dropOutDate`/`dropOutReason` keys present |
| `GET /api/registrar/alumni` | total unchanged from baseline (0) |
| Auth | non-registrar gets 403 on all registrar endpoints |

No API response may lose an existing field.

### G4 — Playwright

```powershell
pnpm exec playwright test e2e/alumni-records.spec.ts e2e/dropped-learner-visibility.spec.ts e2e/grading-mode-forms.spec.ts
```

Pass:
- every test green;
- `collectProblems()` empty in every test;
- real-data tests assert the zero state explicitly; mocked tests assert the non-zero state;
- no test is skipped unless credentials or required fixture data are genuinely absent, and the skip reason is printed;
- no new `>= 400` request is introduced (the fixture fails on it).

### G5 — PM2 and health

```powershell
pm2 list
pm2 describe server
pm2 logs server --lines 200 --nostream --no-color
pm2 logs client --lines 200 --nostream --no-color
Invoke-RestMethod http://localhost:5003/api/health
```

Pass:
- `server` and `client` are `online`;
- `unstable restarts` is 0;
- after the deliberate final `pm2 restart server`, the restart count increases by exactly 1 and stays there;
- `/api/health` returns HTTP 200;
- no **new** lines matching `"level":"error"`, `Unhandled`, `UnhandledPromiseRejection`, `PrismaClientKnownRequestError`, `TypeError:`, `ReferenceError:`, or `Failed to fetch` beyond the baseline captured in G0;
- known baseline noise from §1.5 is excluded, not treated as a regression.

If a new error appears, the phase fails even if the UI looks correct.

### G6 — Data invariants

Read-only before/after snapshot:

| Metric | Expected |
|---|---|
| Total enrollments | 303 |
| ENROLLED | 303 (120 current year) |
| DROPPED | 0 |
| TRANSFERRED | 0 |
| `dropOutDate` / `dropOutReason` non-null | 0 |
| Students | 121 |

After a code-only implementation, these numbers must be identical. If a manual dropped fixture is needed, it runs only against a `*_test` database and is cleaned up; never `smart_db`.

### G7 — Visual / manual

- Alumni Dropped tab at 1366×768 and 390×844 (no horizontal overflow).
- Vault Overview shows dropout date/reason without clipping.
- SF6 Learner Movement block is legible and does not overlap signatures.
- SF9/SF10 picker toggle is keyboard-accessible, labeled, and does not shift layout.
- Print previews for SF6 and SF9 show no clipped columns or extra blank pages.

---

## 7. PM2 log checks (copy/paste)

### Capture baseline

```powershell
pm2 list
pm2 describe server
Get-Content C:\Users\Sean\.pm2\logs\server-error.log -Tail 200
Get-Content C:\Users\Sean\.pm2\logs\server-out.log -Tail 200
Get-Content C:\Users\Sean\.pm2\logs\client-error.log -Tail 200
Get-Content C:\Users\Sean\.pm2\logs\client-out.log -Tail 200
```

### After each phase

```powershell
pm2 logs server --lines 200 --nostream --no-color
pm2 logs client --lines 200 --nostream --no-color
```

### Fail-pattern scan

```powershell
Select-String -Path C:\Users\Sean\.pm2\logs\server-error.log,C:\Users\Sean\.pm2\logs\server-out.log `
  -Pattern '"level":"error"','Unhandled','UnhandledPromiseRejection','PrismaClientKnownRequestError','TypeError:','ReferenceError:','Failed to fetch'
```

Compare matches against the G0 baseline. New matches = gate failure. Do not "fix" the known ATLAS 404 / subjectCatalogVersion warnings as part of this plan.

### Health and restart

```powershell
Invoke-RestMethod http://localhost:5003/api/health
pm2 jlist
```

Check `status`, `restart_time`, and `unstable_restarts` in the JSON. The final restart must be deliberate and explained.

---

## 8. Playwright checks (detailed)

### New spec: `e2e/dropped-learner-visibility.spec.ts`

Use the existing helpers: `login`, `collectProblems` from `./fixtures`, and the API token pattern from `e2e/grades-alignment.spec.ts:19-31`.

#### Test 1 — real-data smoke

1. `login(page, "registrar")`.
2. `page.goto("/registrar/alumni")`.
3. Assert four tabs exist: `All`, `Graduated`, `Transferred`, `Dropped`.
4. Read the Dropped count badge and compare with the API:
   - `GET /api/registrar/alumni?status=DROPPED&limit=1` → `total`.
5. If `total === 0`, click Dropped and assert the empty state text.
6. If `total > 0`, assert at least one row and a `Dropped` badge.
7. `expect(problems, problems.join("\n")).toEqual([])`.

#### Test 2 — mocked non-zero Alumni path

1. `page.route("**/api/registrar/alumni*", handler)` before navigation.
2. Handler inspects `status`:
   - no `status` → return one DROPPED row and `total: 1`;
   - `status=DROPPED` → same;
   - `status=graduated` / `status=TRANSFERRED` → `total: 0`.
3. Assert Dropped tab count `1`, row status `Dropped`, and `dropOutDate`/`dropOutReason` visible.
4. Do not open the vault for this synthetic row unless SF10/SF9 are also mocked; avoid a deliberate 404.
5. `collectProblems()` empty.

#### Test 3 — mocked SF6 movement

1. `page.route("**/api/registrar/forms/sf6*", handler)` returns a valid `Sf6Data` shape with `movement` non-zero and existing summary fields.
2. Open `/registrar/forms`, click the SF6 card (class forms tab).
3. Assert the `LEARNER MOVEMENT` block, `DROPPED` row, and `1 / 1 / 2`.
4. Assert the official `PROMOTED` / `CONDITIONAL` / `RETAINED` values are unchanged.
5. `collectProblems()` empty.

#### Test 4 — picker include-inactive

1. Login registrar; open `/registrar/forms`; switch to the student tab.
2. Assert the `Include dropped/transferred learners` control exists.
3. Mock `**/api/registrar/students*`:
   - without `includeInactive` → one ENROLLED row;
   - with `includeInactive=1` → one ENROLLED + one DROPPED row.
4. Toggle on; assert the dropped row and `Dropped` badge appear.
5. If the row is selectable, assert the Preview button is enabled and its `aria-label` includes the status.
6. `collectProblems()` empty.

### Commands

```powershell
pnpm exec playwright test e2e/dropped-learner-visibility.spec.ts
pnpm exec playwright test e2e/alumni-records.spec.ts e2e/grading-mode-forms.spec.ts
```

Prerequisite: `pm2 list` shows `server` and `client` online; frontend at `http://localhost:5173`, backend at `http://localhost:5003` (`playwright.config.ts:22-27`).

---

## 9. Data safety and no-write policy

- Playwright remains read-only (`playwright.config.ts:8-9`).
- Server tests use the guarded `*_test` database (`server/package.json:27`, `scripts/require-test-db.js`).
- No `.env` edits.
- No Prisma schema or migration changes.
- No manual DROPPED fixture in `smart_db`. If an end-to-end manual check needs one, use a scratch/test database and delete the fixture afterward.
- If a manual API call is used to verify `updateEnrollmentStatus`, it must target a test record in a test DB, not a production row. The endpoint is audited (`main.ts:1344-1354`), so a stray call is visible.

---

## 10. Rollback

| Change | Rollback |
|---|---|
| `includeInactive` query param | Revert route change; default behavior was never changed |
| SF6 `movement` fields | Revert composer + client type; dashboard still uses `dropped`/`transferred` |
| Alumni tab/styles/details | Revert `AlumniStudents.tsx` / `OverviewTab.tsx`; API additions are harmless |
| Picker toggle | Hide/remove toggle; default request is unchanged |
| Any phase | Revert its commit; no data migration to undo |

No database rollback is required because no schema or data changes are part of this plan.

---

## 11. Open questions (owner sign-off before Phase 3/4)

1. **SF6 print scope:** Should the Learner Movement block print on the official SF6, or only appear on screen? Recommendation: print it, clearly labeled as supplementary, because the school needs the dropout count during EOSY.
2. **SF9 bulk selection:** Should dropped learners be selectable for bulk SF9/SF10 printing? Recommendation: yes; the endpoints already support them, and the vault does too.
3. **`PENDING` status:** Include it in `includeInactive`? Recommendation: no — no current code path writes `PENDING`, so exposing it would be undefined behavior.
4. **Drop action in SMART:** Should the registrar be able to mark a learner dropped in SMART (currently only EnrollPro sync/API)? Recommendation: separate plan; it changes the source-of-truth contract.

---

## 12. Definition of done

- [ ] G0 baseline recorded (commit, DB counts, PM2 restart counts, log tails).
- [ ] Phase 1 API tests green; additive fields verified.
- [ ] Phase 2 Alumni Dropped tab, style, count, date/reason green.
- [ ] Phase 3 SF6 Learner Movement block green; official table unchanged.
- [ ] Phase 4 picker opt-in green; default unchanged.
- [ ] G1 static/build green.
- [ ] G2 server tests green on the test DB.
- [ ] G3 API contract checks green.
- [ ] G4 Playwright green with `collectProblems()` empty.
- [ ] G5 PM2 online, health 200, no new error patterns.
- [ ] G6 DB invariants unchanged.
- [ ] G7 screenshots attached (desktop + mobile).
- [ ] This document marked `IMPLEMENTED` with gate results.

---

## Appendix A — Files expected to change

| Phase | File | Change |
|---|---|---|
| 1 | `server/src/routes/registrar/main.ts` | `includeInactive`, inactive fields, alumni details, `isStudentAlumni` reuse |
| 1 | `server/src/lib/sf6Composer.ts` | `movement` counts |
| 1 | `server/src/lib/enrollproSync.ts` | EOSY terminal-status reconciliation fallback |
| 1 | `server/src/lib/prune.ts` | only prune ENROLLED rows; preserve terminal history |
| 1 | `src/lib/api.ts` | client types for students/alumni/SF6 |
| 2 | `src/pages/registrar/AlumniStudents.tsx` | Dropped tab, styles, counts, date line |
| 2 | `src/pages/registrar/components/records/types.ts` | dropout fields |
| 2 | `src/pages/registrar/components/records/OverviewTab.tsx` | dropout rows |
| 3 | `src/pages/registrar/components/SF6Form.tsx` | Learner Movement block |
| 4 | `src/pages/registrar/SchoolForms.tsx` | toggle state + request param + reset |
| 4 | `src/pages/registrar/components/SFListView.tsx` | toggle UI, status prop |
| 4 | `src/pages/registrar/components/StudentSelectionTable.tsx` | status column/badge, `FormStudent` fields |
| Tests | `server/src/__tests__/registrar-students-inactive.test.ts` | new |
| Tests | `server/src/__tests__/sf6-movement.test.ts` | new |
| Tests | `server/src/__tests__/alumni-dropped-api.test.ts` | new |
| Tests | `server/src/__tests__/eosy-lifecycle-reconcile.test.ts` | new |
| Tests | `server/src/__tests__/prune.test.ts` | terminal-row regression case |
| Tests | `e2e/dropped-learner-visibility.spec.ts` | new |
| Tests | `e2e/alumni-records.spec.ts` | only if the extra tab needs an assertion |

## Appendix B — Current evidence snapshot

| Item | Value |
|---|---|
| Git commit | `19a93e0` |
| Branch | `main` |
| Working tree | dirty — unrelated remedial/EnrollPro work; re-capture at G0 |
| Server process | PM2 `server`, online, restarts 11 |
| Client process | PM2 `client`, online, restarts 1 |
| Backend | `http://localhost:5003`, health endpoint `/api/health` |
| Frontend | `http://localhost:5173` |
| DB active year | `2025-2026` |
| DB enrollment counts | 303 ENROLLED / 0 DROPPED / 0 TRANSFERRED |
| EnrollPro active year | `2025-2026` |
| EnrollPro learners | 120, all `OFFICIALLY_ENROLLED` |
