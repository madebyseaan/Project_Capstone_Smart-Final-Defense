# FINAL PASS — result: **GREEN** (freeze ready)

| Field | Value |
|---|---|
| HEAD at run start | `7a7c3402049fbbb5fd6dc806c80e707ef7a785f8` (`docs: FIX-06 audit and the final verification checklist`) |
| Tree under test | `7a7c340` **plus** the two approved test-only changes in §7 (uncommitted at run time, committed in this freeze commit) |
| Window | 2026-12-10 19:56 → 22:57 +08:00 |
| Verdict | **verify GREEN · Playwright GREEN (0 failed, exit 0) · PM2/health GREEN · data checks match exactly · spot tests GREEN** |

## 1. Preconditions

| Check | Result |
|---|---|
| `git rev-parse HEAD` | `7a7c340` |
| Working tree clean | **No** — ` M docs/regression/2026-12-09/fix-04/on-leave-row.png` was already dirty **before** the pass. It is the screenshot artifact written by `e2e/admin-on-leave.spec.ts:55` on every run, not a source change. Left as produced. |
| Dev stack | `pm2 status`: `server` online (↺ 9, unchanged through the pass), `client` online (↺ 1). No restart loop. |
| Test DB URL | derived inline from `server/.env` → `…:5432/smart_test_db` (`.env` never edited) |

## 2. Step 1 — `pnpm run verify` — **PASS** (exit 0, twice)

`docs/regression/2026-12-09/final/verify.txt` (run 1 and the post-change re-run)

| Step | Result |
|---|---|
| typecheck | pass |
| root build | pass |
| PWA check | pass |
| server build | pass |
| lint | pass — **0 errors**, 1414 pre-existing warnings |
| server suite | **161 passed / 14 skipped files**, **1243 passed / 77 skipped tests**, **0 failed** (178s / 182s) |

## 3. Step 2 — full Playwright — **PASS**

Final run (`docs/regression/2026-12-09/final/playwright.txt`), 65 tests, 9.8m:

**47 passed · 18 skipped · 0 failed · exit 0**, no out-of-test error.

Skips (all built-in data/config guards, every one with a data reason):

| Spec | Skips | Reason |
|---|---|---|
| `advisory-inherited` | 2 | `SMART_TEST_INHERITED_SESSION_FILE is not set` |
| `advisory-observed-values` | 1 | Teacher account has no advisory section |
| `advisory-printables` | 8 (E-01, E-02, E-03/E-04, E-05/E-06, E-07, E-08/E-09, E-16, E-17) | Teacher account has no advisory section |
| `advisory-printables` | 1 (E-11/E-12/E-13/E-14) | `GET /advisory/sf9` → 404, i.e. teacher account has no advisory section |
| `advisory-printables` | 1 (E-15) | `SMART_TEST_TEACHER2_* not configured` |
| `grades-alignment` | 1 | Teacher has no advisory learners |
| `grading-mode-forms` | 1 | No learner SF9 preview available in this environment |
| `grading-mode-teacher` | 1 | No teacher classes / no initial grade (`spec:20,40` guards) |
| `term-finalization-guard` | 2 | Selected class has no grade rows in this environment |

Fixture check after the run: `Test-Path "server\School Form 1 (SF 1) School Register.xlsx"` → **False**.

### Run history (why it took four runs)

| Run | Tree | Result | Cause |
|---|---|---|---|
| 1 (full) | `7a7c340` clean | 41 passed / 15 skipped / **6 failed** / 3 did not run | 2 deterministic data failures (E-17, E-11 — teacher has no advisory) + 4 upstream-latency flakes (`waitForURL` 30s login timeout, `route.fetch: Test ended`) |
| 2 (targeted, the 6 files) | same | 15 / 8 / 4 failed | **different** failures — proves the latency group is non-deterministic (`docs/regression/2026-12-09/final/playwright-rerun.txt`) |
| 3 (full) | + advisory data guards | 47 passed / 17 skipped / **0 failed** | still `exit 1`: one out-of-test `route.fetch: Test ended` from `admin-on-leave.spec.ts:18` (`docs/regression/2026-12-09/final/playwright-run2-advisory-guards.txt`) |
| 4 (full) | + route settle | **47 / 18 / 0 failed, exit 0** | green |

Root cause of the advisory failures is dev data, not product: the E2E teacher account has no advisory
section. Server log on every teacher login:
`[TeacherSync] Done for 1000001: advisory=none …` and
`[TeacherSync] ATLAS /faculty/advisers: no advisory assigned for atlasMember.id=29`.
The API correctly answers **404** and the page correctly renders no print center, so the specs now skip
on that condition exactly as E-01…E-16 already did.

## 4. Step 3 — PM2 + health — **PASS**

`docs/regression/2026-12-09/final/pm2-status.txt`, `docs/regression/2026-12-09/final/health.json`

- `server` online, ↺ 9 unchanged through the pass; `client` online, ↺ 1.
- `GET http://localhost:5003/api/health` → **200** `{"status":"ok"}`.
- No `Unhandled` rejection, no `PrismaClient` error. One `level:"error"` line inside the window
  (`2026-12-10T12:09:43.021Z`): `Failed to fetch EnrollPro teachers for user management mapping:
  EnrollPro is marked unreachable …`, thrown from `routes/admin-sub/users.ts:66` — the documented
  EnrollPro-offline fallback (the admin user list still rendered; `portals.spec` admin smoke passed).
- Remaining server noise is expected offline-integration warnings (`Timeout fetching …`, `HTTP 502`,
  `EnrollPro is marked unreachable`, `MISSING SUBJECT MAPPING`) plus sync-cycle info lines.
- Client `vite` proxy errors in the 100-line tail are stale (the tail holds Vite startup blocks from
  earlier restarts and no request from this pass failed at the proxy).

## 5. Step 4 — data checks — **PASS (exact match)**

`docs/regression/2026-12-09/final/data-check.txt`, `…/counts.md`

`pnpm -C server run data:check` (dev DB): `2026-2027`, sections 12, subject families 104, archived
assignments with grades 0 → `OK — no stranded grade placement found.`

| Check | Expected | Measured |
|---|---|---|
| Sections with a blank name | 0 | **0** (61 sections, all years) |
| Placeholder sections in 2026-2027 | 1 (`UNASSIGNED` / `GRADE_8`) | **1** (`UNASSIGNED/GRADE_8`) |
| Enrollments in the placeholder | 1 | **1** |
| Enrollments 2026-2027 | 123 = 122 ENROLLED + 1 TRANSFERRED | **123** (`ENROLLED=122, TRANSFERRED=1`) |
| `Enrollment.exitReason` not null | 0 | **0** |
| Duplicate 2026-2027 enrollments per student | 0 | **0** |
| Active-school-year label | 2026-2027 | **2026-2027** (FK year ACTIVE, `currentTerm=T1`) |

## 6. Step 5 — acceptance spot checks — **PASS**

`docs/regression/2026-12-09/final/spot-tests.txt` (isolated `smart_test_db`):
**6 files / 51 tests passed, 0 failed** — `enrollpro-placeholder-section`, `term-write-guard`,
`enrollpro-faculty-leave`, `enrollment-exit-reason`, `sf1-exit-inclusion`, `sf10-exit-record`.

## 7. Deviations from "verification only" (approved by the owner before they were made)

Two **test-only** edits, both in `e2e/`, no product code touched:

1. `e2e/advisory-printables.spec.ts` — added the existing data-skip guard
   (`test.skip(true, "Teacher account has no advisory section")`) to E-17 and to E-11/E-12/E-13/E-14
   (skips on the `404` that a non-adviser teacher legitimately gets). This is the same guard E-01…E-16
   already used; without it the two specs failed permanently on dev data.
2. `e2e/admin-on-leave.spec.ts` — `await page.unrouteAll({ behavior: "ignoreErrors" })` after the
   screenshot, so an in-flight intercepted `/api/admin/users` cannot be torn down mid-fetch (Playwright
   was reporting that as an out-of-test error and exiting 1 despite 0 failed tests).

Everything else is untouched: no product code, schema, migration, `.env`, or config change.

## 8. Known limitations (copied, not softened)

1. SF1 **Excel** download needs the DepEd template at
   `server/School Form 1 (SF 1) School Register.xlsx`; returns 503 (`SF1_TEMPLATE_MISSING`) until it is
   placed. The on-screen SF1 is correct.
2. Between terms, grade writes are denied (contract-correct; no grace window).
3. `sf4` is template-only; SMART generates no SF4.
4. `skippedFutureTerm` is not surfaced in the SSE summary or the single-course AIMS response.
5. The migration history has pre-existing drift; new migrations use hand-written SQL + `deploy`.
