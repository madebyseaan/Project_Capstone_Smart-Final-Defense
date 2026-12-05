# Audit Remediation — Live Progress Log

**Status:** READY FOR OWNER REVIEW — G1–G9 complete (G9 safe subset); G10 deferred. **Nothing merged. Nothing pushed after G1.**
**Branch:** `fix/audit-remediation` (13 local commits ahead of the pushed G1)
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
| G7 | Audit coverage | **DONE** | `7b00064` | 5/5 coverage tests; route build; manual-only: transmutation add/delete + SF1/SF5 |
| G8 | Sync truth/noise | **DONE** | `bd36542` | 32 sync tests; 2/2 intercepted dashboard e2e; screenshots |
| G9 | Security subset | **DONE (subset)** | `83a0269` + `7723101` + `1ce69a2` + `443b770` | CSV 4/4; no token in stream URLs; live SSE by cookie; 0 pre-auth 401s; retention purge log manual |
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

## G7 — What changed

- `server/src/routes/admin-sub/classAssignments.ts` — audit CREATE on assignment, DELETE (archive) with teacher/subject/section details.
- `server/src/routes/admin-sub/grading.ts` — audit transmutation row CREATE/UPDATE/DELETE with before/after + recompute summary; subject weight UPDATE (before/after), clear, bulk (CRITICAL) with recompute summary.
- `server/src/routes/registrar/main.ts` — audit enrollment status change with previous → new status and school year.
- `server/src/routes/auth.ts` — audit `logout-all` with the revoked token count.
- `server/src/routes/registrar/exports.ts` — audit SF1 and SF5 exports.
- **Correction:** the transmutation **reset** was already audited; it was NOT added again.
- Test: `server/src/__tests__/audit-coverage.test.ts` (5/5) against the test DB for class assignment, transmutation update, weights update/clear/bulk, enrollment status, logout-all.
- Manual-only gate (no automated test): transmutation add/delete (full-table coverage makes the fixture multi-step) and SF1/SF5 workbook generation.

## G8 — What changed

- `server/src/lib/syncCoordinator.ts`
  - `partial`/`partialReason` added to the result, `SYNC_COMPLETE` payload and `SyncHistory.metadata`.
  - `syncPartialReason()` pure helper.
  - **`SyncHistory.status` and `getSyncFreshness` are unchanged.**
- `server/src/routes/admin-sub/dashboard.ts` and `routes/registrar/main.ts` expose `partial`/`partialReason`.
- Admin and registrar dashboards show "Partial — EnrollPro offline" instead of a false fresh time.
- `server/src/lib/auditThrottle.ts` + `enrollproSync.ts`/`atlasSync.ts`: the two per-cycle sync audit warnings now write at most once per condition per hour; the per-cycle `logger.warn` remains.
- Tests: `sync-partial.test.ts` (4), `sync-audit-dedupe.test.ts` (5); existing `sync-outage-guard`/`syncVerification` green.
- E2E: `e2e/sync-partial.spec.ts` (2/2, intercepted dashboard payloads).
- Screenshots: `artifacts/audit-fix/e2e/07-admin-partial.png`, `08-registrar-partial.png`.

## G9 — What changed (safe subset only)

- `src/hooks/useSyncStream.ts`, `src/contexts/ThemeContext.tsx`, `src/pages/admin/AuditLogs.tsx`, `src/pages/admin/SystemSettings.tsx`: SSE URLs no longer contain `?token=`; same-origin httpOnly cookies authenticate the stream. Server query-token support is kept for now (backward compatibility).
- `server/src/lib/auditCsv.ts`: newline flattening, formula-injection guard, quote doubling; the export reports `X-Audit-Export-Count` and `X-Audit-Export-Truncated`.
- `server/src/index.ts`: retention purge writes a CRITICAL audit row after deleting old rows (the new row survives).
- Test: `audit-csv.test.ts` (4/4).
- Live check: after a failed login, the audit page received "1 new live" with no token in the stream URL.
- **Deferred by decision:** X-Forwarded-For trust (needs topology matrix), audit-of-audit enum (one-way migration), minimum retention guard, wipe post-commit log. See the planning doc §10.

## Final gate (2026-12-04, after all phases)

| Check | Result | Evidence |
|---|---|---|
| `pnpm run typecheck` | PASS | 0 errors |
| `pnpm run build` (client + PWA) | PASS | built |
| `pnpm run check:pwa` | PASS | `check-pwa-build` + `check-pwa-scope` OK |
| `cd server && pnpm run build` | PASS | tsc 0 |
| `pnpm run lint` | PASS | 0 errors (1343 pre-existing warnings) |
| `pnpm --prefix server test` | **1043 passed, 2 failed, 77 skipped** | The 2 failures are `atlas-c3-filters.test.ts`; **the same 2 fail on main** (verified in a main worktree). No branch-specific failures. Log: `artifacts/audit-fix/server-test-final2.log`. |
| `pnpm run test:e2e -- e2e/audit-logs.spec.ts e2e/sync-partial.spec.ts` | **3/3 passed** | audit pagination/filters/staff/dashboard + admin/registrar partial badges |
| pm2 server error log after final restart | **0 new error-level lines** | historical errors only; 0 in the last 10 minutes |
| Live admin audit page | PASS | 1,076 rows, 10/page, 0 401s, 0 duplicate keys, only the known media 502 |
| Live registrar dashboard | PASS | loads, no 401, correct offline state |
| SSE by cookie | PASS | failed login produced "1 new live"; no `token=` in any stream URL |
| Test DB | updated | stale `User` columns fixed with `db push`; Prisma client regenerated; **test DB only** |
| Temp probe | removed | `server/scripts/tmp-probe-cover-date-live.ts` (the only repo-wide lint error) |

**No push, no merge. The branch is local. The owner must review the diff and screenshots.**

## Corrections to the planning document (verified during implementation)

- **F09 "transmutation reset unaudited" is wrong.** `POST /transmutation-table/reset` **is** audited (`server/src/routes/admin-sub/grading.ts` around line 756). Do not add a duplicate. The confirmed gaps are: per-row add/update/delete, subject-weight update/delete/bulk, class-assignment create/archive, enrollment status, logout-all, SF1/SF5 exports.
- **F01 "19 REGISTRAR with no userId"** is 18 seed rows + 1 real EOSY row with a userId. The 18 seed rows are expected to remain role-named in history.
- The live audit query contract now includes `category=other` (the server previously ignored it).

## Accepted gaps at merge (owner-approved, 2026-12-05)

These four items are recorded as known limitations of this merge. They are not regressions from G1–G9.

1. **Audit views/exports are still not logged.** `/admin/logs`, `/admin/logs/facets`, and `/admin/logs/export` write no audit row (0 rows). Follow-up: add `VIEW`/`EXPORT` to `AuditAction` (one-way enum migration) or reuse `CONFIG` with an `AuditLog` target type. Decision deferred.
2. **`X-Forwarded-For` is still trusted from any peer.** `buildAuditContext` prefers the first XFF hop, so a direct client can spoof the recorded IP/network. Fix requires the trusted-proxy topology matrix (planning doc D1).
3. **The ATLAS feed migration is still pending.** `20261203090000_add_atlas_schedule_feed_cursor` is not applied and `AtlasScheduleFeedCursor` does not exist. The feed is inert because `SMART_SCHEDULE_FEED_SECRET` is unset. Do not enable the feed or apply the migration without a restorable DB backup. Correction: `pg_dump` **is** installed at `C:\Program Files\PostgreSQL\18\bin` (not on PATH); `server/scripts/backup.ts` finds it. See the closure plan for the backup/rehearsal steps.
4. **The server still accepts `?token=` on every route.** The client no longer appends the JWT to SSE URLs, but `authenticateToken` keeps the query-token fallback for backward compatibility. Follow-up: restrict it to stream routes, then remove it.

**Closure plan:** `docs/AUDIT_GAP_REMEDIATION_PLAN.md` — verified topology, file-by-file changes, backup/rehearsal procedure, regression gates, and open decisions.

All four gaps above were closed on 2026-12-05 on `fix/audit-gaps-final`. The list remains as the historical merge record; see §“Gap closure” for the implementation and evidence.

## Re-audit after the fixes (2026-12-05)

A fresh read-only audit was run against the live DB and API after all phases.

**Verified good**
- Role-named rows created **after G3**: **0**.
- Numeric action names created after G3: **0**.
- Failed logins after G3 are attributed (`Jose Rizal / ADMIN`, `userId` set, `outcome=failure`).
- Grade KPI: broad 29, narrow **13**; API `counts.gradeChanges` **13**.
- Sync-noise rows created after G8: **0** (the old 605 remain as history).
- Audit API: `limit=abc`, `action=bogus`, `offset=-5` → **400**; `limit=9999` → 200 / 200 rows; `category=other` → 5 rows; facets → **8 actors / 8 unique**.
- Local-day filter Dec 4: DB **31**, API **31**.
- CSV export: 326 rows + header, `X-Audit-Export-Count=326`, no truncation; UI now warns if >5,000.
- SSE: no `token=` in any stream URL; live event received via cookie; e2e 3/3.
- pm2 error log: no new error-level lines after the final restart (last system error remains 2026-12-04 00:28Z).

**Still open / missed (known, not regressions)**
- The four deferred items in this section (audit access/export, XFF trust, G10 migration, global `?token=`) were closed on 2026-12-05; see §“Gap closure”. They are retained in the accepted-gaps list above as the pre-closure record.
- The 36 historical role-named rows and 605 historical noise rows remain by design (audit evidence is not rewritten).
- Teacher portal is still untestable while EnrollPro is offline.
- The two `atlas-c3-filters` full-suite failures are pre-existing and also fail on `main`.
- New G7 audit calls are covered on the test DB; live-only coverage for transmutation add/delete and SF1/SF5 is still manual.

**Re-audit verdict:** the shipped scope has no new audit-data or API regressions. The remaining items are the documented deferred decisions.

## Gap closure (2026-12-05)

All four accepted gaps were implemented and verified on `fix/audit-gaps-final` and merged to `main` via `d3a097d` on 2026-12-05.

### G1 — audit-of-audit (closed)

- `AuditAction` now includes `VIEW` and `EXPORT` (migration `20261205120000_add_audit_view_export_actions`, additive `ALTER TYPE … ADD VALUE`).
- `GET /api/admin/logs` writes one silent `VIEW` row per admin per 5 minutes (`shouldLogCondition`, `broadcast: false`). The row is written after the query succeeds, so it does not race the page’s `fetchLogs`.
- `GET /api/admin/logs/export` writes a `WARNING` `EXPORT` row before the CSV is sent, with `metadata.exported` matching `X-Audit-Export-Count`.
- `/api/admin/logs/facets` is intentionally not logged; the page-open via `/logs` is the canonical view event. This keeps the staff-facet count deterministic.
- UI: `view`/`export` labels and icons, action-filter options, detail dialog labels, and dashboard labels. The dashboard recent feed excludes audit `VIEW` rows but keeps `EXPORT` rows.
- Category: `targetType: "AuditLog"` maps to **System settings** on both server and client; `category=other` excludes it.
- Live evidence at re-audit: 4 `VIEW` + 2 `EXPORT` rows in `smart_db`; a Funnel view row recorded `100.82.71.81` / **Tailscale**; `GET /admin/logs?action=view&category=system` returns the views, `category=other` returns 0; facets show `{ targetType: "AuditLog", count: 6 }`; dashboard recent feed has 0 audit views and 1 export.
- UI evidence: `e2e/audit-logs.spec.ts` now selects the **Viewed** filter and asserts a “Viewed audit logs…” row; screenshot `artifacts/audit-fix/e2e/05b-viewed-filter.png`.
- Regression traps closed: `audit-routes.test.ts` deletes audit rows by `userId` before deleting the test user (the new row would otherwise hit the FK); the test DB enum was applied; the export test compares `metadata.exported` to the response header instead of a hard-coded count.

### G2 — X-Forwarded-For trust (closed)

- `app.set("trust proxy", "loopback")` via `server/src/config/proxy.ts`. Funnel and Vite are the only loopback proxies; direct LAN/Tailscale peers are untrusted.
- `buildAuditContext` now uses `req.ip || req.socket.remoteAddress`; it never reads raw `X-Forwarded-For`.
- `createAuditLog` normalizes the final IP, so direct IPv4 connections no longer store `::ffff:` prefixes.
- Live Funnel gate: login through `https://laptop-pfvh73qk.buru-degree.ts.net` recorded `100.93.66.120` / **Tailscale** (not loopback).
- Live direct-peer gate: `POST http://100.93.66.120:5003/api/auth/login` with `X-Forwarded-For: 203.0.113.99` recorded `100.93.66.120` / **Tailscale**; the forged value was ignored.
- Tests: `requestContext.test.ts` proves `req.ip` wins over raw XFF and that loopback trust chooses the rightmost untrusted hop; `audit-enrichment.test.ts` adds a forged-XFF case.
- The same fix corrects `req.ip`-keyed login/SSO rate limits and every route that passes `req.ip` explicitly to `createAuditLog`.

### G3 — ATLAS schedule-feed migration (closed)

- Backup: `server/backups/smart_db_2026-12-04T22-27-18.dump` (2.70 MB custom format), verified with `pg_restore --list` (contains `AuditLog` and `_prisma_migrations`).
- Scratch rehearsal: restored into `smart_gap_rehearsal_<timestamp>`, applied both migrations with `prisma migrate deploy`, verified the enum/table/migration rows, then dropped the scratch DB. The same two migrations were then applied to `smart_db`.
- Live result: `AtlasScheduleFeedCursor` exists, `count = 0`; both `_prisma_migrations` rows have `finished_at`; `SMART_SCHEDULE_FEED_SECRET` remains unset; the poller logs “disabled” and the 5-minute sync remains the source of truth.
- `.env.example` now documents `SMART_SCHEDULE_FEED_SECRET` and `SMART_SCHEDULE_FEED_POLL_MS`.
- `prisma migrate status` still exits 1 because of the squashed/legacy history; the migration rows and `to_regclass` are the gates. Do not use `migrate dev` on this DB.

### G4 — query-token scope (closed)

- `authenticateToken` now accepts only the `Authorization` header or the httpOnly `accessToken` cookie.
- `authenticateSseToken` adds the legacy `?token=` fallback and is used on exactly three routes: `/api/admin/logs/stream`, `/api/admin/settings/stream`, `/api/integration/sync/stream`.
- A throttled warning records query-token SSE use without logging the token.
- Live gate: `GET /api/admin/logs?token=<valid>` → **401**; `GET /api/admin/logs/stream?token=<valid>` → **200** `text/event-stream`; header and cookie auth on `/api/admin/logs` → **200** both.
- Tests: `auth-token-source.test.ts` covers header/cookie/query on both middleware variants; `audit-routes.test.ts` proves the real non-stream admin route rejects `?token=`.
- Keep the SSE fallback for one release (stale PWA bundles and direct-HTTP clients where the `secure` cookie is not stored). Remove it only after the query-token warning stays quiet.

### Verification (gap closure)

- `pnpm run typecheck` — pass.
- `pnpm run build` — pass.
- `pnpm run lint` — 0 errors (1,343 pre-existing warnings).
- `cd server && pnpm run build` — pass.
- Backend suite on `smart_test_db`: **1,056 passed, 2 pre-existing `atlas-c3-filters.test.ts` failures, 77 skipped**.
- Playwright: **3/3** (`e2e/audit-logs.spec.ts` with the new Viewed-filter check, `e2e/sync-partial.spec.ts` ×2).
- `/api/health` — 200 after the clean restart.
- No new `[audit] Failed to write` or audit-action errors after the clean restart. One `Argument action is missing` failure occurred during the first restart because the running process still had the pre-migration Prisma client; after `prisma generate` + clean restart it did not recur. **Deployment order: `prisma generate` → restart.**
- Test-environment note: `smart_test_db` needed the canonical 41-row transmutation seed for the pre-existing `audit-coverage.test.ts`; after seeding, the only failures are the two known `atlas-c3-filters` ones. This is test data, not a product regression.

## Known issues / environment notes

- `pg_dump` **is** installed at `C:\Program Files\PostgreSQL\18\bin` (not on PATH). The gap closure took a 2.70 MB custom-format backup and restored it into a scratch DB before applying the migrations.
- **Live-data observation (2026-12-05):** a rollover webhook/run at ~03:09Z activated SY 2025-2026 (0 learners, 0 sections, 0 teaching loads) and wrote two `CONFIG` rows. It is outside the four-gap code path and did not affect the gates. The pre-audit backup `smart_db_2026-12-04T22-27-18.dump` predates it; restoring that backup would also revert the two migrations.
- `smart_db_test` was stale (missing newer `User` columns). It was synced with `prisma db push --accept-data-loss` **against the test DB only**. The Prisma client was also stale (missing `GradingProfile`); `prisma generate` regenerated it. These are test-environment changes, not the dev DB.
- The full backend suite has **2 pre-existing failures** in `atlas-c3-filters.test.ts`. Re-audit reproduced the identical 2 failures on `main` with the same `smart_test_db`. No branch-specific failures.
- Teacher portal is untestable while EnrollPro is offline.
- Every page logs one `media/photo-urls` 502 while EnrollPro is down; known, not caused by these changes.
- The audit page is now server-paged; no 100-row cap.
- The real dashboards show "Not synced" while **both** dependencies are offline (the coordinator returns SKIPPED, not partial). The partial badge is proven deterministically by the intercepted e2e tests.

## Next

G1-G9 and the four accepted gaps are merged to `main` via `d3a097d` (2026-12-05); see §“Gap closure”. The two `atlas-c3-filters` failures are pre-existing and reproduced on `main`; the teacher portal remains untestable while EnrollPro is offline.
