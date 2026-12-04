# Audit Remediation — Live Progress Log

**Status:** IN PROGRESS — local commits only. **Nothing merged to `main`. Nothing pushed after G1.**
**Branch:** `fix/audit-remediation`
**Base:** `main` @ `49ad364` (planning doc)
**Started:** 2026-12-04 (Asia/Manila)

> Read this file before resuming. Update it after every phase. A phase is only
> "DONE" when its gate is green and the evidence is listed here.

## Safety rules in force

- Do **not** push to `main`, do **not** merge, do **not** push the branch until the owner reviews.
- Do **not** edit `.env`, the Prisma schema, or existing migrations.
- Do **not** run the backend suite against `smart_db`; use `smart_db_test` with the existing `require-test-db` guard.
- One phase = one commit. If a gate fails, stop and record it here instead of patching forward.
- Verify before claiming: code read + test + live evidence. No guesses.

## Phase status

| Phase | Scope | Status | Local commit | Gate evidence |
|---|---|---|---|---|
| G0 | Baseline/evidence | **PARTIAL** | — | Before/after dashboard screenshots; no `pg_dump` available (see Known issues) |
| G1 | "Logind" + `?? []` guard | **DONE** | `b4fb147` (pushed before freeze) | typecheck 0, build 0, server build 0, changed lint 0 errors; before/after screenshots |
| G2 | Audit query validation + date boundaries | **DONE** | `7255f5d` | 22/22 tests; live 400/200 probes; invalid → 400 |
| G3 | Actor identity + failed-login attribution | **DONE** | `2d44aed` | 46 passed / 4 skipped across 10 files; live audit row = Jose Rizal/Admin, 0 new role-name rows; screenshots |
| G4 | Facets dedupe | **DONE** | `d5f6360` | 1/1 facets test; live API 8 actors / 0 duplicates; Jose Rizal merged 115 actions; screenshot |
| G5 | Grade KPI | **DONE** | `f6c252a` | live KPI 13 (matches DB); screenshot |
| G6 | Server pagination | **DONE** | `db093f8` | page 1/2/last verified; 50 rows; filter resets page; SSE does not shift page 2; e2e spec passed; screenshots |
| G7 | Audit coverage | NOT STARTED | — | — |
| G8 | Sync truth/noise | NOT STARTED | — | — |
| G9 | Security subset | NOT STARTED | — | — |
| G10 | Migration | **DEFERRED** | — | No `pg_dump`; feed is inert. Do not apply without a backup. |

## G1 — What changed

- `src/pages/admin/Dashboard.tsx`
  - Replaced `{log.action}d` with explicit labels (`Created`, `Updated`, `Deleted`, `Signed in`, `Signed out`, `Configured`).
  - Auth rows strip the redundant `Login:` prefix.
  - `Failed sign-in` when `outcome === "failure"`.
  - Removed `capitalize` (it was uppercasing email domains).
- `server/src/routes/admin-sub/dashboard.ts`
  - Added `outcome` to `recentLogs`.
- `src/hooks/useNotifications.ts`
  - `requests ?? []` guard.

**Evidence**
- Before: `artifacts/audit-fix/before/07-dashboard-recent-before.png` — shows "Logind".
- After: `artifacts/audit-fix/after/07-dashboard-recent-after.png` — shows "Signed in"/"Failed sign-in".
- DOM check: `Logind` = 0.
- `pnpm run typecheck` 0; `pnpm run build` 0; `server build` 0; changed-files ESLint 0 errors.

## G2 — What changed

- New `server/src/lib/auditQuery.ts`:
  - `parseAuditDayBoundary` — date-only = local day; ISO = exact instant.
  - `buildAuditLogWhere` moved here (pure, testable).
  - `GRADE_MUTATION_WHERE` narrowed to `targetType: "Grades"`.
  - Added the missing `other` category matcher (negation of the known categories).
- New `server/src/schemas/audit.ts` — Zod query contract for `/admin/logs` and `/admin/logs/export`.
- `server/src/routes/admin-sub/audit.ts`:
  - Applied `validate(auditLogQuerySchema)` to both routes.
  - `limit` clamped 1–200; `offset` ≥ 0.
  - Invalid action/severity/category/date → **400**, never 500.
  - `activeStaff` counts only `outcome: "success"`.
- Tests:
  - `audit-query.test.ts` (pure).
  - `audit-routes.test.ts` (Express + supertest + test DB).

**Live probes (admin token)**
- `limit=abc` → 400
- `action=bogus` → 400
- `offset=-5` → 400
- `limit=9999` → 200, 200 rows max
- `category=other` → filtered (5 rows at the time, not 1,000+)
- `from=2026-12-04&to=2026-12-04` → 200, count matches the local-day query

**Notes**
- The date fix cannot be observed on today's live data (no rows in the first 8 hours of Dec 4); the fixture-based route test proves it.
- `AuditSummary` counts are still global (not filter-scoped) by design.

## G3 — What changed

- `server/src/lib/audit.ts`
  - Actor type accepts `name`.
  - Display name = `firstName + lastName` → supplied `name` → role.
- `server/src/middleware/auth.ts`
  - `AuthRequest.user` now carries `firstName`/`lastName`.
  - `authenticateToken` selects them in the existing status query and attaches them.
- Call sites fixed (~25):
  - `lib/gradingProfilesAdmin.ts`, `lib/subjectClassificationReview.ts`
  - `routes/admin-sub/{classAssignments,departure,grading,gradingProfiles,subjectClassification,system}.ts`
  - `routes/advisory-sub/observedValues.ts`
  - `routes/grades-sub/editRequests.ts`, `routes/registrar/{editRequests,eosy,main,remedial,termFinalization}.ts`
  - `routes/templates.ts`
- `routes/auth.ts`
  - Failed/deferred logins pass `localUser` identity when known; response stays neutral.
- `routes/admin-sub/audit.ts`
  - `activeStaff` counts only successful activity.
- Tests:
  - `audit-actor-identity.test.ts`
  - `audit-conventions.test.ts` (static scan: no `firstName: *.username`)
  - Existing `audit-enrichment`, auth/departure, grading-profile, subject-classification tests.

**Live evidence**
- Failed admin login → newest audit row: `userName = Jose Rizal`, `userRole = ADMIN`, `userId` set, `outcome = failure`; client got 503 `ENROLLPRO_UNAVAILABLE` (no account info).
- New rows in the last 30 minutes with role names: **0**.
- New action rows with numeric names: **0**.
- Historical rows unchanged (17 ADMIN + 19 REGISTRAR — expected; do not rewrite).
- Screenshots:
  - `artifacts/audit-fix/after/g3-dashboard-actor-attribution.png`
  - `artifacts/audit-fix/after/g3-audit-login-attribution.png` (dialog: Name Jose Rizal, Role Administrator, Employee ID 1234501, Failed).

## G4 — What changed

- `server/src/routes/admin-sub/audit.ts`
  - Facet `groupBy` changed from `["userId","userName","userRole"]` to `["userId"]`.
  - Names/roles resolve from `User`; deleted users fall back to their latest stored identity.
  - Totals are now the true sum (admin 95+17+1+new = 115).
- `server/src/__tests__/audit-facets.test.ts` added.
- UI keys were already `userId`, so the duplicate React key disappears once the API is unique.

**Evidence**
- Live API: 8 actors, 0 duplicate userIds; admin total 115.
- Browser: one Jose Rizal row, 0 duplicate-key console errors.
- Screenshot: `artifacts/audit-fix/after/g4-staff-dedupe.png`.

## G5 — What changed

- `src/pages/admin/AuditLogs.tsx`
  - SSE `isGradeMutation` now uses `["Grades"]` only, mirroring the server.
- The server mutation set was already narrowed in G2 (`GRADE_MUTATION_WHERE`).
- Term finalization, EOSY and Grade Completeness no longer count as grade changes.

**Evidence**
- Live API `counts.gradeChanges` = 13.
- Audit page card = 13 (was 29).
- Screenshot: `artifacts/audit-fix/after/g5-grade-kpi.png`.

## G6 — What changed

- `src/pages/admin/AuditLogs.tsx`
  - `buildFilterQuery` (filters only) vs `buildLogQuery` (filters + `limit`/`offset`).
  - `usePagination` now receives the server total; the table gets an identity `slice` because the server returns the current page.
  - `fetchLogs` depends on `filters`, `page`, `rowsPerPage`.
  - Filter/reset/actor selection reset to page 1 synchronously.
  - SSE only prepends on page 1; otherwise it increments `total`/live count without shifting the offset window.
  - Export uses filters only (no pagination).
  - Removed the "showing the most recent N" copy.
- `e2e/audit-logs.spec.ts` added (read-only): default page, page 2, 50 rows, failure filter, reset, staff uniqueness, no "Logind", known-external 502 allowlist, screenshots.

**Evidence**
- Page 1: "Showing 1 to 10 of 1,061".
- Page 2: "Showing 11 to 20 of 1,061" (later 51–100 at 50 rows).
- Last page: "Showing 1051 to 1061 of 1061", 11 rows.
- 50 rows/page: "Showing 1 to 50 of 1,061", 50 rows, page reset.
- Failure filter: 34 matching, 34 rows, page reset, all Failed.
- SSE test on page 2: first row unchanged after a new audit event; header "1 new live".
- E2E: `pnpm run test:e2e -- e2e/audit-logs.spec.ts` → **1 passed**.
- Screenshots: `artifacts/audit-fix/after/g6-pagination-page1.png`, `g6-pagination-page2.png`, `g6-pagination-footer.png`, `g6-pagination-full.png`, plus `artifacts/audit-fix/e2e/*.png`.

## Corrections to the planning document (verified during implementation)

- **F09 "transmutation reset unaudited" is wrong.** `POST /transmutation-table/reset` **is** audited (`server/src/routes/admin-sub/grading.ts` around line 756). Do not add a duplicate. The confirmed gaps are: per-row add/update/delete, subject-weight update/delete/bulk, class-assignment create/archive, enrollment status, logout-all, SF1/SF5 exports.
- **F01 "19 REGISTRAR with no userId"** is 18 seed rows + 1 real EOSY row with a userId. The 18 seed rows are expected to remain role-named in history.
- The live audit query contract now includes `category=other` (the server previously ignored it).

## Known issues / environment notes

- **No `pg_dump` installed.** No full DB backup was taken. No destructive dev-DB change has been made. Do not run G10 (migration) without a restorable backup.
- `smart_db_test` was stale (missing newer `User` columns). It was synced with `prisma db push --accept-data-loss` **against the test DB only**. This is a test-environment change, not the dev DB.
- Repo-wide `pnpm run lint` still fails on a **pre-existing** error: `server/scripts/tmp-probe-cover-date-live.ts:15` (`require()` import). Changed-files ESLint is clean. Do not weaken the lint rule; fix/remove that temp script separately.
- Teacher portal is untestable while EnrollPro is offline.
- Every page logs one `media/photo-urls` 502 while EnrollPro is down; known, not caused by these changes.
- The audit page still shows the 100-row cap until G6.

## Next

G4 (facets dedupe) → G5 (KPI) → G6 (pagination) → G7 (coverage) → G8 (sync/noise) → G9 (safe security subset, if time) → final gate. Update this file after each phase.
