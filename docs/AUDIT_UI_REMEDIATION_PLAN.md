# SMART — Audit Trail & Audit UI Remediation Plan

**Status:** PLANNING ONLY — no code changes made. Implementation starts only after owner approval.
**Baseline commit:** `2b828e7` (main, pushed 2026-12-04).
**Author:** review session, 2026-12-04.
**Target:** next week's presentation. **Prime directive: zero regression.**

---

## 0. How to read this document

- **P0** = must ship before the presentation. User-visible or correctness-critical.
- **P1** = should ship if its gate passes. Audit-integrity or demo-quality.
- **P2** = defer unless the owner resolves the decision and time remains.
- **P3** = hygiene, no user-visible impact.
- Evidence tags:
  - `[C]` code read (file:line verified in this session)
  - `[D]` live database query (read-only; PostgreSQL `smart_db`)
  - `[L]` pm2 log evidence
  - `[B]` live browser / Playwright MCP evidence
- Every finding has: symptom → root cause → connected files → fix → regression risks → tests → gate.
- A phase is **not done** until its gate section is fully green and the screenshots are attached.

**Hard rules for implementation**

1. No code change without a failing test first (red → green), except pure copy fixes (F05) which get a screenshot gate.
2. One phase = one branch commit (or a test commit + fix commit). Never stack unverified phases.
3. Never edit `.env`, `.env.*`, `server/prisma/schema.prisma`, or existing migrations for P0/P1 work.
4. Never commit directly to `main`. Use `fix/audit-remediation` and merge only after the final gate.
5. Do not weaken, skip, or delete an existing test to make a gate pass. If an existing test encodes the bug, update it **in the same commit** with a comment explaining the behavior change.
6. Do not run the backend test suite against `smart_db`. `require-test-db.js` and `vitest.config.ts` enforce a `*_test` database; keep that guard.
7. Read-only verification only until the owner approves a phase.

---

## 1. Executive summary

### 1.1 What the presentation will show today (confirmed)

1. **Staff activity duplicates one person** — one admin appears **3 times** (95 + 17 + 1 actions) and React logs duplicate-key errors. `[B][D]`
2. **Actor names are wrong** — 36 rows are named `ADMIN`/`REGISTRAR` instead of a person; 2 real action rows are named by employee ID. `[D][C]`
3. **The audit viewer cannot show more than the newest 100 events** — header says "1,054 matching events — showing the most recent 100"; the table footer says "Showing 1 to 10 of **100** results". `[B][C]`
4. **"Grade Changes" is 29 but only 13 are grade writes** — 16 are system/finalization events counted as grade changes. `[D][C]`
5. **Admin dashboard says "Logind"** in Recent Activity (`{log.action}d`). `[B][C]`

### 1.2 Backend gaps confirmed (not visible until reviewed)

6. Failed logins (27 rows) are stored as an employee ID + `UNKNOWN` role + no `userId`, even when the account exists.
7. The audit API returns **500** for `limit=abc`, `action=bogus`, `offset=-5`, and accepts unbounded `limit`.
8. The `to` date filter drops the first 8 hours of a local day (UTC+8): 11 rows returned vs 19 actual.
9. High-value actions are not audited: class-assignment create/archive, transmutation row CRUD/reset, subject weights, enrollment status, logout-all, SF1/SF5 exports.
10. Partial syncs (EnrollPro offline) are persisted as `SUCCESS`; dashboards show "Fresh" / "Last sync 1m ago" while 0 records move.
11. **605 of 1,054 audit rows (57%)** are two repeated sync warnings: 428 EnrollPro skip rows (written every 5 minutes) + 177 Atlas stale-check rows (Nov 27–28).
12. Audit access, audit export, retention deletion, and the database wipe itself are not recorded.
13. IP attribution is client-spoofable via `X-Forwarded-For`.
14. JWTs are placed in SSE URLs (`?token=`) and the server accepts `?token=` on every route.
15. CSV export has no formula-injection guard, no newline escaping, and silently caps at 5,000 rows.
16. The new ATLAS feed cursor migration is **not applied**; the table does not exist (feed is inert because the secret is unset).

### 1.3 Fix order (recommended)

| Order | Phase | Findings | Risk | Why now |
|---|---|---|---|---|
| 0 | G0 Baseline | — | none | Freeze evidence, backup, screenshots |
| 1 | G1 Copy & defensive | F05, F16a | none | Visible, 1-file fixes |
| 2 | G2 Audit API hardening | F07, F08 | low | Server-only; unblocks G6 |
| 3 | G3 Actor identity | F02, F06 | medium | Fixes the most misleading data |
| 4 | G4 Facets dedupe | F01 | low | Visible + removes React error |
| 5 | G5 KPI correctness | F04 | low | Visible stat correctness |
| 6 | G6 Pagination | F03 | **high (UI state)** | Last visible P0 |
| 7 | G7 Audit coverage | F09 | low-medium | Reviewer questions |
| 8 | G8 Sync truth + noise | F10, F11 | medium | Demo cleanliness |
| 9 | G9 Security/integrity | F12–F15 | medium-high | Only after decisions |
| 10 | G10 Migration + final | F16c | low | Deploy hygiene |

---

## 2. Verification protocol used (and limits)

### 2.1 What was actually checked

**Server code read end-to-end:** `server/src/lib/audit.ts`, `routes/admin-sub/audit.ts`, `middleware/auth.ts`, `middleware/auditContext.ts`, `lib/requestContext.ts`, `lib/wipe.ts`, `lib/prune.ts`, `lib/syncCoordinator.ts`, `lib/systemHealth.ts`, `routes/admin-sub/{classAssignments,grading,system,dashboard,departure,users}.ts`, `routes/grades-sub/{classes,editRequests,aims}.ts`, `routes/registrar/{main,eosy,termFinalization,remedial,editRequests,exports,sf10Profile}.ts`, `routes/auth.ts`, `routes/templates.ts`, `routes/advisory.ts`, `routes/integration.ts`, `lib/remedial.ts`, `lib/departure.ts`, `lib/promotion.ts`, `lib/enrollproSync.ts`, `lib/atlasSync.ts`, `prisma/schema.prisma`, the pending migration SQL, `vitest.config.ts`, `playwright.config.ts`, `e2e/fixtures.ts`, `server/scripts/{require-test-db,seed-test-base}.js/ts`.

**Frontend code read:** `src/pages/admin/AuditLogs.tsx` (all 534 lines), `components/{AuditFilterBar,AuditStaffActivity,AuditLogDetailDialog,auditHelpers}`, `Dashboard.tsx` relevant blocks, `src/components/data-table/{DataTable,TablePagination,usePagination}.tsx`, `src/lib/api.ts` audit types/endpoints, `useNotifications.ts`, `EntityAvatar.tsx`, `photoUrls.ts`, `useSyncStream.ts`, the three EventSource call sites.

**Live database (read-only):** `smart_db` (PostgreSQL). Queries used are listed in Appendix A. Observed baseline in §3.

**pm2 logs:** `server-error.log`, `server-out.log`, `client-error.log`, `client-out.log`; counts and last-seen by message (Appendix B).

**Browser (Playwright MCP):** logged in as admin and registrar against the running pm2 stack (`http://localhost:5173`, API `:5003`). Visited every admin page and every registrar page; captured console errors and `/api/` responses. Reproduced the 100-row cap, duplicate staff, duplicate-key errors, "Logind", and the 502 photo requests; verified the KPI count against the DB. Teacher portal could not be exercised because teacher login requires EnrollPro, which was offline.

### 2.2 Limits / not verified

- The dev database is seeded demo data. Absolute counts are not production counts; every gate must assert **deltas/relationships**, not the literal 1,054.
- Teacher portal (`/teacher/*`) was not tested. Any teacher-facing gate must wait until EnrollPro is reachable.
- No production deployment, reverse proxy, or TLS termination was inspected. The XFF decision (F13) depends on this.
- No screenshots were saved during the investigation; G0 captures the baseline set.
- The Playwright MCP tool can be unavailable in some sessions. The **authoritative** gates use the repository's own Playwright CLI (`e2e/`), not the MCP.

### 2.3 Skills applied

- **verification-loop:** build → typecheck → lint → tests → security scan → diff review at every gate.
- **click-path-audit:** G6 traces the audit page's state flow (filters → page → fetch → SSE) before editing.
- **security-review:** F12–F15 use the input-validation, token-handling, sensitive-data, and export checklists.
- **e2e-testing:** the new spec uses role-based login fixtures, network/console collection, explicit screenshots, and deterministic assertions.

### 2.4 Findings deliberately dropped (not bugs / not reproducible)

| Observation | Why dropped |
|---|---|
| `React does not recognize the avoidCollisions prop` (178× in the 3-day client log) | Not present anywhere in current `src/`; not reproduced in the live session. Cause not established. Do not chase without a reproduction. |
| `Query data cannot be undefined` on `["notifications","admin-edit-requests",...]` | `GET /api/grades/admin/edit-requests?status=PENDING` returns `{requests: []}` today. Observed once; not reproducible. Keep a **defensive `?? []`** only (F16a), not a "fix". |
| `registrar dashboard 403` in the client log | Not reproduced in the registrar session (all registrar pages loaded). Cause not established. |
| `[AimsSync] Fatal error` / `Error fetching dashboard` schema errors | Historical column drift; the columns now exist and the errors stopped (last Nov 30). No action beyond the G0 `migrate status` check. |
| `startGradeCompletenessScheduler is not defined` fatal | One-off during a ts-node-dev hot reload; the function is hoisted and the current server starts cleanly. No action. |
| Teacher login blocked | Correct behavior when EnrollPro is down. Not a bug. |

---

## 3. Baseline snapshot (2026-12-04, ~08:30 Asia/Manila)

### 3.1 Audit table

| Metric | Value | Query |
|---|---:|---|
| Rows | **1,054** | Appendix A.1 |
| Oldest / newest | 2026-11-26 06:59Z / 2026-12-04 00:30Z | A.1 |
| `SYNC` rows | 653 (62%) | A.2 |
| Rows with `userId = NULL` | 745 (71%) | A.3 |
| `userName` = `ADMIN`/`REGISTRAR`/`TEACHER`/`SYSTEM` | **36** | A.4 |
| `userName` = numeric employee ID | 29 (27 failed logins + **2 real actions**) | A.5 |
| "Grade Changes" KPI (`GRADE_MUTATION_WHERE`) | **29** | A.6 |
| Actual `targetType='Grades'` mutations | **13** | A.7 |
| Facet groups vs distinct users | **12 groups / 8 users** | A.8 |
| Repeated sync warnings | **605** (428 + 177) | A.9 |
| `outcome='failure'` | 33 | A.10 |
| Audit access/export rows | **0** | A.11 |

### 3.2 pm2 (server)

| Metric | Value |
|---|---:|
| `error`-level lines in `server-error.log` | 983 |
| Log size | 2.1 MB |
| Last real system error | 2026-12-03 15:15Z (`[AtlasYear] … could not be verified`) |
| Last errors at review time | 3× `Error fetching audit logs` (my malformed probes) + 2× `Failed to fetch EnrollPro teachers for user management mapping` (my Users-page visit while EnrollPro was down) |
| Restarts / unstable | 5 / 0 |

Top historical groups (all dead or external):

| Group | Count | Last seen |
|---|---:|---|
| `[TeacherSync] Atlas error: HTTP 403 …/faculty` | 416 | Nov 18 |
| `[AimsSync] Fatal error` (missing columns) | 154 | Nov 30 |
| `[TeacherSync] EnrollPro error: marked unreachable` | 218 | Nov 26 |
| `Error fetching dashboard/stats/mastery` (missing columns) | 105 | Nov 29 |
| `[AtlasYear] active year could not be verified` | 16 | **Dec 3** |

### 3.3 Browser

| Observation | Value |
|---|---|
| Audit page header | "1,054 matching events — showing the most recent **100**" |
| Table footer | "Showing 1 to 10 of **100** results" |
| Staff tab | one admin at **95 / 17 / 1** actions (3 rows) |
| Console | `Encountered two children with the same key` (admin `userId`) |
| Admin dashboard | "Logind Login: …" |
| Every page | `POST /api/integration/media/photo-urls` → 502 (EnrollPro offline) |

---

## 4. Finding register

| ID | Pri | Area | One-line | Evidence | Status |
|---|---|---|---|---|---|
| F01 | **P0** | Audit UI | Staff facets split one user into 3; duplicate keys; duplicate filter options | `[D][B][C]` | Confirmed |
| F02 | **P0** | Audit write | Actor name lost: 36 role-named + 2 employee-ID action rows | `[D][C]` | Confirmed |
| F03 | **P0** | Audit UI | Viewer hard-capped at newest 100 | `[B][C]` | Confirmed |
| F04 | **P0** | Audit KPI | Grade Changes = 29, only 13 are grade writes | `[D][C]` | Confirmed |
| F05 | **P0** | Admin UI | "Logind" in Recent Activity | `[B][C]` | Confirmed |
| F06 | P1 | Audit write | 27 failed logins unattributed; `UNKNOWN` role | `[D][C]` | Confirmed |
| F07 | P1 | Audit API | 500 on `limit=abc`/`action=bogus`/`offset=-5`; no cap | `[B][C]` | Confirmed |
| F08 | P1 | Audit API | `to` day filter drops 8 hours (UTC+8) | `[B][C]` | Confirmed (API-only) |
| F09 | P1 | Audit coverage | Class assignment, transmutation, weights, enrollment, logout-all, SF1/SF5 unaudited | `[C]` | Confirmed |
| F10 | P1 | Sync truth | Partial/offline cycle persisted `SUCCESS`; dashboards "Fresh" | `[L][D][C]` | Confirmed |
| F11 | P1 | Audit noise | 605 identical sync rows (57%) | `[D][C]` | Confirmed |
| F12 | P2 | Audit integrity | Access/export/retention/wipe not audited; trail is mutable | `[D][C]` | Confirmed |
| F13 | P2 | Audit integrity | XFF first hop trusted; spoofable | `[C]` + tests | Confirmed code; topology open |
| F14 | P2 | Security | JWT in SSE URLs; `?token=` accepted globally | `[B][C]` | Confirmed |
| F15 | P2 | Export | CSV formula/newline/5,000-cap gaps; no school-year field | `[C]` | Confirmed |
| F16 | P3 | UI noise | Notification `undefined` guard; photo 502 console noise | `[C]` | Confirmed (noise) |

---

## 5. Findings in detail

> Line numbers are from baseline commit `2b828e7`. Re-confirm with `git diff` before editing.

### F01 — Staff facets split one person; duplicate React keys; duplicate filter options

**Symptom**
- Staff activity shows one admin three times: 95 + 17 + 1 actions.
- The "Staff member" filter contains the same person three times.
- React console: `Encountered two children with the same key … <userId>`.
- Clicking the 95 row labels the view "All recorded events for …", but that actor total is 95 while the person's real total is 113; the list itself is also capped at the newest 100.

**Root cause**
- `server/src/routes/admin-sub/audit.ts:290` groups facets by `["userId","userName","userRole"]`. F02 makes the same `userId` appear with different `userName` values (`Jose Rizal`, `ADMIN`, …), producing multiple groups.
- `src/pages/admin/components/AuditStaffActivity.tsx:156` uses `rowKey={(actor) => actor.userId}`.
- `src/pages/admin/components/AuditFilterBar.tsx:138-144` builds `staffOptions` with `value: actor.userId`; `:199` keys by `option.value`. Duplicate values are unsafe for Radix Select (wrong item can be selected); the duplicate-key warning is confirmed in the console.

**Connected files**
`server/src/routes/admin-sub/audit.ts` (facets query + actor mapping), `src/pages/admin/components/AuditStaffActivity.tsx`, `src/pages/admin/components/AuditFilterBar.tsx`, `src/pages/admin/AuditLogs.tsx` (passes facets), `src/lib/api.ts` (`AuditActorSummary`).

**Fix (API-level, no schema change)**
1. `groupBy({ by: ["userId"], where: { userId: { not: null } }, _count, _max: { createdAt } })`.
2. Keep the existing grade/critical groupBys by `userId`.
3. Resolve the actor's current name/role/employeeId from `User` (already queried).
4. For `userId`s missing from `User` (deleted/pruned), fetch the latest audit row per id (`findMany({ where: { userId: { in: missing } }, orderBy: { createdAt: "desc" }, distinct: ["userId"] })`) and use its `userName`/`userRole` as a fallback.
5. Totals become the sum of all rows for that user (113, not 95).
6. UI keys stay `userId` — now unique. No UI key change needed, but the e2e spec asserts uniqueness.

**Regression risks**
- Actor totals increase (correctly) — screenshots and tests must expect the sum.
- `lastActiveAt` must remain the max across all groups.
- Deleted users must not disappear if they have history (fallback step).
- `roleOrder` sorting must still work with canonical roles.

**Tests / gate**
- New `server/src/__tests__/audit-facets.test.ts`: insert 3 rows for one user (`userName` variants) + 1 row for another; call the extracted facet builder; expect 2 actors, first total 3.
- New `e2e/audit-logs.spec.ts`: Staff tab has unique names; filter dropdown has unique options; no duplicate-key console error.
- Screenshot: `artifacts/audit-fix/02-staff-tab.png`.
- Gate: G4.

---

### F02 — Actor identity lost on write (36 role-named rows + 2 employee-ID action rows)

**Symptom (DB)**
- 36 rows with `userName IN ('ADMIN','REGISTRAR','TEACHER','SYSTEM')`:
  - 17 `ADMIN` rows, **all with a real `userId`** (dev seed, term/year locks, settings sync).
  - 18 `REGISTRAR` rows with `userId = NULL` — the seed script's `actor: { id: "seed", name: "Teacher Score Seed", role: "REGISTRAR" }` (targets: `Remedial Complete: …`).
  - 1 `REGISTRAR` row **with a real `userId`** — a real registrar EOSY unfinalize (`/api/registrar/eosy/unfinalize`). This one is easy to miss because it looks like the seed rows.
- 2 real action rows named by employee ID:
  - `Term unfinalize: MAKABANSA T1` → `userName = 1234502`.
  - `Teacher departure recorded: 1000014` → `userName = 1234501`.
- 27 failed-login rows are also employee IDs, but that is F06, not this finding.

**Root cause**
1. `server/src/lib/audit.ts:37` builds the name only from `firstName`/`lastName`, then falls back to `role`. It ignores a supplied `name`.
2. `server/src/middleware/auth.ts:6-13` types `req.user` with `{id, username, role, email, status}` — **no names**. `:40-43` selects only `{id, status}`. Every route that passes `req.user`/`user` to `createAuditLog` therefore stores the role as the name.
3. ~25 call sites pass an employee ID as `firstName` or `name`:
   - `server/src/lib/gradingProfilesAdmin.ts:186,392`
   - `server/src/lib/subjectClassificationReview.ts:299`
   - `server/src/routes/admin-sub/classAssignments.ts:586`
   - `server/src/routes/admin-sub/departure.ts:64,90`
   - `server/src/routes/admin-sub/grading.ts:314-315,486,510,590,756`
   - `server/src/routes/admin-sub/system.ts:941,1008,1039`
   - `server/src/routes/advisory-sub/observedValues.ts:255`
   - `server/src/routes/grades-sub/editRequests.ts:120,208`
   - `server/src/routes/registrar/editRequests.ts:43,46`
   - `server/src/routes/registrar/eosy.ts:177,272,345`
   - `server/src/routes/registrar/main.ts:1400,1475`
   - `server/src/routes/registrar/remedial.ts:234,258,334`
   - `server/src/routes/registrar/termFinalization.ts:152,214`
   - `server/src/routes/templates.ts:248`
   - Callers of `lib/departure.ts` / `lib/rollover.ts` / `lib/schoolYearResolver.ts` that pass `name: username`.

**Connected files**
`server/src/lib/audit.ts`, `server/src/middleware/auth.ts`, all routes/libs above, `server/prisma/schema.prisma` (AuditLog model, read-only), `src/pages/admin/AuditLogs.tsx` (display only).

**Fix (three layers, no migration)**
1. **`createAuditLog` name fallback:** accept `name?: string | null`; display = `firstName + lastName` → `name` → `role`. This fixes every lib that passes `{id, name, role}` (seed, remedial, EOSY, rollover, departure).
2. **Enrich `req.user`:** in `authenticateToken`, select `firstName`/`lastName` in the existing status query and attach them to `req.user`; add them to `AuthRequest["user"]`. This fixes every route that passes `req.user`/`user` directly, with **zero extra queries**.
3. **Fix the username-as-name sites:** replace `firstName: <user>.username` with `firstName: <user>.firstName, lastName: <user>.lastName`; replace `name: <user>.username` with the composed full name (or pass `req.user`).
4. **Convention:** humans → `{id, username, firstName, lastName, role}`; systems → `{id: null, role: "SYSTEM", firstName, lastName}`; libs may pass `{id, name, role}`.

**Explicitly do NOT**
- Do not rewrite historical rows. They are evidence. The UI fix (F01) makes the historical split display correctly by `userId`; the 18 seed rows stay `REGISTRAR` in history (they never had a real user).
- Do not add a per-write DB lookup in `createAuditLog` (adds latency/risk). The middleware enrichment is enough.

**Regression risks**
- Auth middleware touches every request. Gate: full login/refresh/SSO tests + admin/registrar browser sweep.
- `req.user` shape change could break code that relies on exact keys — none found (only one assignment site, `middleware/auth.ts:50`).
- Name changes do not affect authorization.

**Tests / gate**
- Update/extend `server/src/__tests__/audit-enrichment.test.ts`: assert `firstName`+`lastName` → "Jane Doe"; `name`-only → the supplied name; missing names → role (documented fallback).
- New `server/src/__tests__/audit-actor-identity.test.ts`: middleware test with a real test-DB user and token → `req.user.firstName`; a route-level write uses the name.
- New **static convention test** (`audit-conventions.test.ts`): parse `server/src/**/*.ts` (excluding `__tests__/`), extract each `createAuditLog(...)` argument block, and fail if the actor argument contains `firstName:` set from `.username` (catches `req.user?.username`, `user.username`, `actor.username`). This blocks regressions at every call site (144 `createAuditLog(` occurrences were scanned, including the definition and comments) without false-matching prose.
- Gate: G3. Screenshot: `artifacts/audit-fix/03-failure-filter.png` (post-fix failed login shows name) and a SQL check that **new** rows after `fixStart` have 0 role names.

---

### F03 — Audit viewer hard-capped at the newest 100

**Symptom**
- Header: "1,054 matching events — showing the most recent **100**."
- Footer: "Showing 1 to 10 of **100** results" and 10 pages max, while the total is 1,054.
- Search does reach older rows (server-side), but browsing does not.

**Root cause**
- `src/pages/admin/AuditLogs.tsx:74` sends `limit: 100` and never sends `offset`.
- `:294` paginates client-side over that 100-row array.
- `:214` even truncates live SSE inserts to 100.
- The server already supports `offset` (`audit.ts:194-195`); no server change is needed for the happy path.

**Connected files**
`src/pages/admin/AuditLogs.tsx`, `src/components/data-table/{DataTable,TablePagination,usePagination}.ts(x)`, `src/lib/api.ts` (`AuditLogQuery` has `offset`), `server/src/routes/admin-sub/audit.ts` (already returns `total`).

**Fix — recommended: server-side pagination**
1. Move `usePagination` above `fetchLogs`; create:
   ```
   const pagination = usePagination({ totalRows: total });
   const serverPagination = { ...pagination, slice: <T,>(rows: T[]) => rows };
   ```
   Pass `serverPagination` to `DataTable` (its `totalRows`/page math is already correct).
2. `buildLogQuery` accepts `page`/`perPage`, adds `limit: perPage`, `offset: (page-1)*perPage` (no hardcoded 100).
3. `useEffect` fetches when `filters` (debounced) or `page`/`perPage` change. Keep one fetch per change.
4. Reset to page 1 in `handleFiltersChange`, `handleResetFilters`, `handleSelectActor` (synchronously, before the next fetch).
5. SSE:
   - Only prepend when `page === 1`; truncate to `rowsPerPage`.
   - Otherwise increment `liveCount` and show a "N new — Refresh" chip that calls `fetchLogs` and resets to page 1.
   - `total` increments when the event matches the active filters.
6. `handleExport` uses a separate query without `limit`/`offset` (the export endpoint ignores them anyway).
7. Update `tableDescription` to stop saying "showing the most recent N".

**Fallback if time is short (lower risk, not a full fix):** keep `limit:100` and add a "Load older" button that raises the request to the **200 cap from G2** (and adjusts the G2 schema if a higher window is chosen). This avoids the shared pagination state change but still caps. Only use if G6 cannot be fully gated.

**Regression risks (highest in this plan)**
- Filters/search + page changes can double-fetch or fetch with a stale page.
- SSE prepend on page > 1 shifts offsets.
- `rowsPerPage` changes must reset page.
- The detail dialog and export must keep working.
- `usePagination` is shared by many tables — **do not modify the shared hook**; use the local identity `slice` override.

**Tests / gate**
- `e2e/audit-logs.spec.ts`:
  - Page 1: 10 rows; footer "1 to 10 of N".
  - Page 2: different first row; footer "11 to 20 of N".
  - Rows-per-page 50: 50 rows; page resets to 1.
  - Apply Failure filter: page resets to 1; every visible row shows "Failed".
  - Search resets page; results still > 0.
  - Export response has > 100 CSV lines while the table shows 10 (proves the viewer cap is gone, not the data).
  - Screenshots: `04-page-2.png`, `05-last-page.png`.
- Gate: G6.

---

### F04 — "Grade Changes" KPI overcounts (29 vs 13)

**Symptom**
- Stat card and actor `gradeChanges` include rows that are not grade edits.
- Live DB: 29 under `GRADE_MUTATION_WHERE`; only 13 are `targetType='Grades'` writes.
- 15 of the 29 are `Grade Completeness` system reports (`targetType='Grade'`, target "3 grade gap(s)…"); 1 is "Term unfinalize…".

**Root cause**
- `server/src/routes/admin-sub/audit.ts:9` includes `"Grade"` in `GRADE_TARGET_TYPES`.
- `server/src/routes/admin-sub/audit.ts:21-32` counts that set minus only ECR/AIMS prefixes.
- The frontend mirrors the same broad set in `src/pages/admin/AuditLogs.tsx:51-61` for SSE increments.
- **Do not confuse this with the category filter** (`CATEGORY_FILTERS.grades`, `audit.ts:33`), which *should* still include `"Grade"` so term finalization appears under "Grades & corrections".

**Fix**
- Define **mutation** target types as `["Grades"]` (all write paths use `"Grades"`: `classes.ts:740,1008,1145,1307`, `aimsImport`, `aimsResync`, `ecrImport`; `ecrExport` is excluded by target prefix).
- Keep `GRADE_TARGET_TYPES` (with `"Grade"`) only for the **category filter** and rename the constant to make the distinction explicit (`GRADE_CATEGORY_TARGET_TYPES` vs `GRADE_MUTATION_TARGET_TYPES`).
- Mirror the mutation set in `isGradeMutation` in `AuditLogs.tsx`.
- Add a fixture-based server test: 1 `Grades` write + 1 `Grade` completeness + 1 `Grade` term unfinalize → count = 1.

**Regression risks**
- The stat drops from 29 to 13 (expected). The actor "Grade changes" for the registrar drops to 0 (correct; they did not edit grades).
- Category filtering must remain unchanged.
- SSE `gradeChanges` must use the same predicate.

**Tests / gate**
- New `server/src/__tests__/audit-kpi.test.ts` using the extracted `GRADE_MUTATION_WHERE`.
- E2E screenshot of the stat card; assert it equals the server `counts.gradeChanges` (already the source).
- Gate: G5.

---

### F05 — Admin dashboard says "Logind"

**Symptom / root cause**
- `src/pages/admin/Dashboard.tsx:506`: `<span …>{log.action}d {log.target}</span>`. `login` → `logind`, `logout` → `logoutd`, `config` → `configd`.

**Connected files**
`src/pages/admin/Dashboard.tsx`, `server/src/routes/admin-sub/dashboard.ts:251-271` (action is lowercase), `src/pages/admin/components/auditHelpers.tsx` (`actionLabels` already has the correct labels).

**Fix**
- Use a past-tense label map: create → "Created", update → "Updated", delete → "Deleted", login → "Signed in", logout → "Signed out", config → "Configured".
- Do not concatenate `d`.
- The dashboard's `log.target` for logins already starts with "Login: …"; prefer the label + target only when target adds information, or show `actionLabels` alone for auth events. Decide with a screenshot review.

**Regression risks**
- Copy only; no data/API change.
- The same labels are used in the audit table; keep them consistent.

**Tests / gate**
- E2E screenshot `artifacts/audit-fix/07-dashboard-recent.png`; assert no text matches `/Logind|Configd|Logoutd/`.
- Gate: G1.

---

### F06 — Failed logins unattributed

**Symptom**
- 27 failed-login rows store `userName` = employee ID, `userRole = UNKNOWN`, `userId = NULL`.
- All of them resolve to real users (DB join on `User.username` shows names/roles).
- UI shows "1000001 · Unknown user"; Staff activity excludes them.

**Root cause**
- `server/src/routes/auth.ts:324-336` (EnrollPro unavailable) and `:359-372` (invalid credentials) pass `{ firstName: email, lastName: null, role: "UNKNOWN" }`.
- `localUser` is already resolved at `:71-83`; the failure branches ignore it.

**Fix**
- When `localUser` exists, pass `{ id, username, firstName, lastName, role }` and keep `outcome: "failure"`.
- When it does not, keep the submitted identifier as the display name (do not invent a user).
- **Do not change** `INVALID_CREDENTIALS_MESSAGE` or the 401/503 responses. Attribution is server-side only.
- Update `activeStaff` in `audit.ts:220-223` to count only `outcome: "success"`; otherwise failed logins start counting as "active staff today". Add a test.

**Connected files**
`server/src/routes/auth.ts`, `server/src/routes/admin-sub/audit.ts` (`activeStaff`), `src/pages/admin/components/auditHelpers.tsx` (`UNKNOWN` label), `server/src/__tests__/auth*.test.ts`.

**Regression risks**
- No change to auth outcomes. The auth tests must prove 401 + neutral message for a known user with a wrong password.
- Facets will gain actors that only failed; that is intentional. `activeStaff` must not.

**Tests / gate**
- New `server/src/__tests__/audit-login-attribution.test.ts`: known user + wrong password → audit row has `userId`, name, role, `outcome=failure`; response 401 neutral. Unknown identifier → row has no `userId`. `activeStaff` query excludes failures.
- Gate: G3.

---

### F07 — Audit API 500s and missing limit cap

**Symptom (live, reproduced)**
- `GET /api/admin/logs?limit=abc` → **500**.
- `GET /api/admin/logs?action=bogus` → **500**.
- `GET /api/admin/logs?offset=-5` → **500**.
- `GET /api/admin/logs?limit=2000` → 200 with everything.

**Root cause**
- `server/src/routes/admin-sub/audit.ts:188-195` parses with `parseInt` and passes NaN/negative values to Prisma; `:103,108` casts arbitrary strings to `AuditAction`/`AuditSeverity`.
- No Zod schema on the route query. The repo already has the pattern in `server/src/schemas/admin.ts:114-122` (`z.coerce.number().int().min().max()`).

**Fix**
1. New `auditLogQuerySchema` (in `schemas/admin.ts` or a new `schemas/audit.ts`):
   - `limit: z.coerce.number().int().min(1).transform((n) => Math.min(n, 200)).optional()` (clamp, do not reject a large value)
   - `offset: z.coerce.number().int().min(0).optional()`
   - `action`: accept case-insensitive `create|update|delete|login|logout|config|all`, transform to uppercase; reject others.
   - `severity`: `info|warning|critical|all`.
   - `outcome`: `success|failure|all`.
   - `category`: one of the `CATEGORY_FILTERS` keys + `all`.
   - `from`/`to`: validated date/ISO strings (see F08).
   - `search`: max length 200.
2. Apply `validate(auditLogQuerySchema)` to both `/logs` and `/logs/export`.
3. Keep the existing `limit` default (50) and cap 200 (the UI max page size is 100).
4. Invalid input → **400** with the standard validation body (never 500).

**Regression risks**
- The UI sends lowercase action/severity and may send `undefined` fields; the schema must accept that.
- The export sends `limit` too; it is allowed but ignored.
- `req.query` is replaced by the validator (the middleware handles Express 5's getter).

**Tests / gate**
- New `server/src/__tests__/audit-routes.test.ts` (supertest, test DB, admin router mounted + minted token):
  - `limit=abc` → 400; `action=bogus` → 400; `offset=-5` → 400; `limit=9999` → 200, `logs.length ≤ 200`.
  - `action=update&severity=warning&limit=5` → 200.
  - `export` still returns 200 + `text/csv`.
- Gate: G2.

---

### F08 — `to` date filter drops 8 hours (UTC+8)

**Symptom / root cause**
- `new Date("2026-12-03")` is UTC midnight; `toDate.setHours(23,59,59,999)` then applies local time (`server/src/routes/admin-sub/audit.ts:149-155`).
- In Asia/Manila, `from=2026-12-03&to=2026-12-03` returned **11** rows; the true local day contains **19** (verified with an explicit `+08:00` range).

**Fix**
- Add a pure `parseAuditDateRange(from, to)` helper:
  - `YYYY-MM-DD` → local day start / local day end.
  - Full ISO datetime (with `Z`/offset) → exact instant.
  - Invalid → validation error (400).
- Remove the mutating `setHours` on a UTC-parsed date.
- The UI currently sends only `from` as an ISO instant (`AuditFilterBar.tsx:57-66`), so this is API-only; do not change the UI period presets.

**Regression risks**
- The "Today" preset must still include all of today's local events.
- The `from` only path must keep working.
- The server timezone is the operator's; document that date-only values mean the server's local day.

**Tests / gate**
- New `server/src/__tests__/audit-query.test.ts`: date-only start/end equal `new Date(y, m-1, d, 0/23,59,59,999)` (TZ-independent assertions); ISO passthrough; invalid input.
- Gate: G2.

---

### F09 — Missing audits on high-value mutations

**Confirmed unaudited routes**

| Route | File:line | Impact |
|---|---|---|
| `POST /admin/class-assignments` | `classAssignments.ts:335-387` | Who assigned a teacher to a class is untraceable |
| `DELETE /admin/class-assignments/:id` | `classAssignments.ts:388-413` | Who archived a class is untraceable (restore *is* audited at `:486`) |
| `POST /admin/transmutation-table/rows` | `grading.ts:606-633` | Rows change every computed grade; no audit; `realignStoredGrades` runs after |
| `PUT /admin/transmutation-table/:id` | `grading.ts:634-672` | Same |
| `DELETE /admin/transmutation-table/:id` | `grading.ts:673-697` | Same |
| `POST /admin/transmutation-table/reset` | `grading.ts:698-…` | Replaces the whole table + realigns grades; no audit |
| `PUT /admin/subject-weights/:subjectId` | `grading.ts:831-861` | Weights change every grade; no audit |
| `DELETE /admin/subject-weights/:subjectId` | `grading.ts:863-887` | Same |
| `POST /admin/subject-weights/bulk` | `grading.ts:889-921` | Same |
| `PUT /registrar/enrollment/:enrollmentId/status` | `registrar/main.ts:1304-1344` | DROPPED/TRANSFERRED with no trace |
| `POST /auth/logout-all` | `auth.ts:699-722` | Revokes every session; no trace |
| `GET /registrar/export/sf1/:sectionId` | `registrar/exports.ts:387` | PII export; no trace (SF10 profile edits are audited; year-backup export is audited at `:627`) |
| `GET /registrar/export/sf5/:sectionId` | `registrar/exports.ts:20` | PII export; no trace |

**Already audited (do not duplicate)**
- Class assignment restore (`classAssignments.ts:486`), school-year create/update (`:543`, `:609`), transmutation **bulk replace** (`grading.ts:588`), grading config reset/recompute (`grading.ts:258`, `:309`), EOSY finalize (`registrar/eosy.ts:193`), EOSY unfinalize (`lib/promotion.ts:744`), remedial completion (`lib/remedial.ts:142`).

**Fix**
- Add one audit call after each successful mutation, before the response:
  - Human actor object per F02.
  - `targetType`: reuse the page category (`"ClassAssignment"`, `"Config"`, `"Enrollment"`, `"Export"`).
  - `details`: include the before/after values (for transmutation rows: `min/max/transmuted`; weights: three numbers; enrollment: old → new status; class assignment: teacher + subject + section + school year).
  - Severity: `INFO` for assignment, `WARNING` for enrollment status/weights, `CRITICAL` for transmutation table reset and bulk weight changes.
  - For `realignStoredGrades`-triggering changes, include the recompute summary count in `metadata` (the function returns it).
- Do **not** put the audit call inside the Prisma transaction; call it after commit (best-effort, like the rest).
- For SF1/SF5 exports, log after the buffer is generated, before `res.send`.

**Regression risks**
- Extra `await` after a successful write; `createAuditLog` never throws (best-effort), so route behavior is unchanged.
- For transmutation, `realignStoredGrades` can be slow; do not move it.
- Mass changes (reset/bulk) must log the count, not one row per entry.

**Tests / gate**
- New `server/src/__tests__/audit-coverage.test.ts` (supertest + test DB):
  - Create teacher/subject/section → POST class assignment → assert `AuditLog` row with the actor name; DELETE → assert archive row.
  - Add/update/delete a transmutation row → 3 audit rows (keep the fixture tiny; `testTimeout` may need raising for this file).
  - Update/clear/bulk subject weights → 3 rows.
  - Change an enrollment status → row with old→new.
  - `logout-all` → row.
- SF1/SF5: manual checklist (Excel generation is heavy) — create a section with 1 learner, call the route, assert the audit row; mark as a manual gate if automation is too slow.
- Gate: G7.

---

### F10 — Partial/offline sync persisted as `SUCCESS`; dashboards show "Fresh"

**Symptom**
- pm2: every 5-minute cycle while EnrollPro is offline logs "✔ Sync cycle complete in 2–12ms | EnrollPro: 0 learners".
- `SyncHistory` rows are `SUCCESS` with 0 learners.
- Admin dashboard: "Last sync 1m ago"; registrar: "Fresh (3m)"; both while EnrollPro is down.

**Root cause**
- `server/src/lib/syncCoordinator.ts:240-249`: one dependency offline → "partial sync", but no `error`.
- `:488-507`: `lastFullSyncAt` and `SYNC_COMPLETE` are unconditional.
- `:541-553`: `persistSyncHistory({ status: error ? 'FAILED' : 'SUCCESS' })`.
- `server/src/routes/admin-sub/dashboard.ts:180-186` and `registrar/main.ts:47-50,476-479` derive freshness from `lastSyncAt`.

**Fix (low-risk, no status change)**
1. Add `partial: boolean` and `partialReason` to `UnifiedSyncResult` and the `SYNC_COMPLETE` payload.
2. Persist `metadata.partial = true` and `metadata.partialReason` in `SyncHistory` (the column is `Json?`; no migration).
3. Keep `status = 'SUCCESS'` and keep `lastFullSyncAt` semantics **unchanged** in this phase. Do not change `getSyncFreshness`.
4. UI:
   - Admin dashboard: if `systemStatus.partial` (new field from the dashboard endpoint) or `lastResult.partial`, show "Partial — EnrollPro offline" instead of "Fresh".
   - Registrar dashboard: the `/registrar/dashboard` `sync` object must include `partial`/`partialReason` (currently it only spreads `getSyncFreshness`); add it.
   - System Health: `recentHistory` already shows `metadata`; render a "Partial" badge when `metadata.partial`.
5. `useSyncStream` toast: if `payload.partial`, say "Partial sync — a system is offline" instead of "Sync complete".

**Do not (yet)**: change `SyncHistory.status` to `PARTIAL` or change `lastFullSyncAt`. Those are broader and can wait until after the presentation.

**Regression risks**
- Dashboard/health components; SSE toast; channel payload types.
- Do not let the UI show "offline" when the dependency is actually online (test both).

**Tests / gate**
- Pure function `classifySyncCycle(...)` (extracted) → `{partial:true, reason:'EnrollPro'}` for one offline, `{partial:true}` for both, `{partial:false}` for both online/full.
- Playwright with `page.route("**/api/admin/dashboard", …)` returning a partial payload → badge shows "Partial"; online payload → "All online"/"Fresh".
- Gate: G8a (can ship independently of F11).

---

### F11 — Audit noise: 605 repeated sync rows (57%)

**Symptom**
- 428 identical "Stale-enrollment drop skipped (fail-closed)…" rows.
- 177 identical "Atlas stale-check skipped (fail-closed)…" rows.
- Written every cycle (5 minutes) with no dedupe; the audit page's top 100 is dominated by them.

**Root cause**
- `server/src/lib/enrollproSync.ts:1022-1032`: unconditional `createAuditLog(...).catch(() => {})` whenever the feed is empty.
- `server/src/lib/atlasSync.ts:1007-1015`: unconditional `createAuditLog` whenever the stale-check confidence is low. (The EMPTY-load log at `:1033-1041` is already state-gated by `atlasEmptyLoadSeenAt`; do **not** wrap it.)
- No dedupe key or throttle.

**Fix**
1. New `server/src/lib/auditThrottle.ts`:
   ```
   const seen = new Map<string, number>();
   export function shouldLogCondition(key: string, ttlMs: number, now = Date.now()): boolean
   ```
   - Returns true once per key per TTL; false otherwise.
   - Optional `resetLogCondition(key)` for tests.
2. In `enrollproSync` / `atlasSync`, wrap only the **audit write** (not the `logger.warn`) with `shouldLogCondition("enrollpro:stale-drop-skip", 60*60_000)`.
3. On recovery, optionally log one "recovered" row (ATLAS already has a recovery log; do not duplicate).
4. Keep the per-cycle `logger.warn` so pm2 still shows the condition every cycle.

**Regression risks**
- Losing visibility of a persistent failure. Mitigate: TTL 1 hour + pm2 warns every cycle + first occurrence always logs.
- Process restart resets the map → one row per restart (acceptable).
- Only these two call sites; do not apply globally.

**Tests / gate**
- `server/src/__tests__/sync-audit-dedupe.test.ts`: injected clock → first true, second false, after TTL true, different key true.
- SQL gate on the live dev instance: after 10 minutes with the condition active, the identical row count grows by ≤1 per hour (not 12).
- Gate: G8b.

---

### F12 — Audit access/export/retention/wipe not audited; trail is mutable

**Symptom / evidence**
- `GET /admin/logs`, `/facets`, `/logs/export` make no audit call; DB has 0 rows for audit access/export.
- The retention job deletes rows with only a `console.log` line (`server/src/index.ts:609-613`), no audit row.
- The CLI wipe deletes `AuditLog` unless `--keep-users` is passed (`server/src/lib/wipe.ts:43`, `:116-119`) with no post-wipe record; the current log starts after the last wipe.
- `AuditLog` rows can be updated (`server/src/lib/prune.ts:317-320` nulls `userId` on user deletion) and deleted (retention/wipe); no append-only constraint/hash chain.
- No `schoolYear` column, so audit cannot be scoped to a school year.

**Decision required** (see §10). Options:
- **A (recommended, defer):** add `AuditAction.VIEW`/`EXPORT` enum values + a migration; log view/export; log retention deletions; log a post-wipe system row. This is the correct design but needs a one-way enum migration and UI label/category updates.
- **B (no migration):** use `AuditAction.CONFIG`, `targetType: "AuditLog"`, `severity: WARNING` for view/export; log retention deletions. Less semantic but zero schema risk.
- **C (decision only):** accept that the audit trail is not tamper-evident for the capstone; document the limitation.

**Low-risk subset that can ship without a decision**
- Log retention purges with a system actor (CRITICAL) **after** the `deleteMany`; the new row is newer than the cutoff and therefore survives. Include the deleted count (from `deleteMany.count`).
- Log the wipe **after** the transaction commits in `scripts/wipe.ts` (system actor) — the wipe verification still sees an empty `AuditLog` inside the tx.
- Add a `MIN_AUDIT_RETENTION_DAYS` guard (e.g., 30) so a single settings change cannot erase the trail in 1 day.

**Regression risks**
- Enum migration is one-way; do not roll it back casually.
- A post-wipe log needs `createAuditLog` to tolerate a deleted `User` (it already handles P2003).
- Do not break `wipe.spec.ts` (it asserts all tables empty **inside** the tx).

**Tests / gate**
- Test DB: insert an old audit row, call the extracted cleanup function with `auditLogRetentionDays=1` → old row deleted, deletion row present.
- Wipe: run the CLI on the test DB, assert exactly one post-wipe audit row; re-run the wipe verification.
- Gate: G9a (subset) / deferred (full).

---

### F13 — `X-Forwarded-For` is trusted from any peer; audit IP/network spoofable

**Symptom / root cause**
- `server/src/lib/requestContext.ts:135-141` prefers the **first** `X-Forwarded-For` hop over `req.ip`.
- `server/src/index.ts:59` sets `trust proxy 1`, so `req.ip` is proxy-aware under a single-proxy assumption; confirm the topology in D1.
- Any direct client can send `X-Forwarded-For: 1.2.3.4` and write a false IP/network into the audit row.
- **Existing tests encode the current behavior:** `server/src/__tests__/audit-enrichment.test.ts:40-68` expects the first XFF hop; `requestContext.test.ts:17-19` tests `normalizeIp` (not the trust decision).

**Do not guess:** the right fix depends on the topology. Current evidence:
- Local admin/registrar rows are `::1`/`127.0.0.1` → local.
- Other rows are Tailscale `100.x` and public IPs → those requests reached the server with XFF (direct API/PWA/SSO or a reverse proxy). The installed Vite/http-proxy code shows no `xfwd: true`, so the Vite proxy alone does not explain those IPs; confirm the path in D1.
- The server listens on `PORT` (5003) with no explicit host binding in `server/src/index.ts`; whether the port is reachable externally must be confirmed in D1.

**Decision gate (required before code)**
1. In a temporary diagnostic build (or a single debug log line, removed before merge), record for 10 requests from each path: `req.socket.remoteAddress`, `req.ip`, raw `x-forwarded-for`.
2. Paths: localhost browser, Tailscale browser, public/tunnel, direct `:5003`, through Vite `:5173`.
3. Document which peer is the trusted proxy.

**Recommended fix (once confirmed)**
- New `resolveAuditIp({ peer, xff, trustedProxyIps })`:
  - If the direct peer is loopback or in `TRUSTED_PROXY_IPS` → take the first XFF hop (preserves real client IPs behind Vite/Tailscale).
  - Otherwise → use the peer/`req.ip`; ignore XFF.
- Keep `normalizeIp` behavior.
- Update `audit-enrichment.test.ts`: the XFF case must use a loopback peer; add a public-peer forgery case that asserts the XFF is ignored.
- Add `TRUSTED_PROXY_IPS` to `.env.example` (not `.env`).

**Regression risks**
- If the production proxy is not in the allowlist, audit IPs become the proxy IP. Gate with the matrix above.
- Do not break the "School LAN"/"Tailscale"/"Public" classification (it is derived from the resolved IP).

**Tests / gate**
- Unit matrix (loopback proxy, trusted proxy, untrusted public peer, no XFF, IPv6).
- Manual: send a forged XFF from a non-proxy machine; SQL check the audit IP is the real peer.
- Gate: G9b (defer if the topology cannot be confirmed before the presentation).

---

### F14 — JWT in SSE URLs; `?token=` accepted on every route

**Symptom / evidence**
- `server/src/middleware/auth.ts:22-26` accepts `?token=` on **every** authenticated route.
- Client URLs: `src/hooks/useSyncStream.ts:130`, `src/contexts/ThemeContext.tsx:322`, `src/pages/admin/AuditLogs.tsx:207`, `src/pages/admin/SystemSettings.tsx:102`.
- Playwright network capture showed full JWTs in `/api/admin/logs/stream?token=…`, `/api/admin/settings/stream?token=…`, `/api/integration/sync/stream?token=…`.
- The access token is already set as an httpOnly, SameSite=Lax cookie (`server/src/lib/tokens.ts:80-86`; `auth.ts:490,609`), and the frontend uses same-origin `/api` (Vite proxy), so EventSource/fetch can authenticate with cookies.

**Fix (two safe steps)**
1. **Stop sending:** remove the `?token=` suffix from the 4 client URLs; rely on the cookie (`credentials: "include"` already set in `useSyncStream`; EventSource sends same-origin cookies automatically). Keep the server's `?token=` support for backward compatibility in this release.
2. **Observe:** after one release with no regressions, restrict `?token=` to the `/stream` routes only, or remove it entirely.
- Do not change token lifetime, cookies, or CSRF in this phase.

**Regression risks**
- SSE live updates on the audit page, settings/theme, and sync toasts.
- Cross-origin deployments (if the API is ever on a different origin) would lose cookie auth; the current app is same-origin. Gate by checking the network for `token=` and by observing a live row.
- The access cookie expires in 15 minutes; an already-open SSE stays connected; a reconnect after expiry may 403 (same as an expired query token today). The hooks already retry; do not add a refresh loop.

**Tests / gate**
- E2E: open the audit page in tab A; perform an admin login in tab B; assert a new row appears live in A without a `token=` URL.
- Static grep gate: `rg "stream\?token=" src` returns nothing.
- Network gate: no `/stream?token=` rows in the Playwright request log.
- Gate: G9c (P2; ship if time).

---

### F15 — CSV export hardening; no school-year field

**Symptom / root cause**
- `server/src/routes/admin-sub/audit.ts:393` escapes only `"`; does not neutralize `=`, `+`, `-`, `@` (formula injection) or embedded newlines (row split).
- `:389` silently caps at 5,000 rows; the UI does not say so.
- `AuditLog` has no `schoolYear` (`server/prisma/schema.prisma:518-547`), so exports cannot be scoped per year.

**Fix**
- Extract `toAuditCsv(logs)` into `lib/auditCsv.ts`; unit-test it.
- Sanitize cells: if the first char is `= + - @ \t \r`, prefix `'`; normalize CRLF; quote all values; double quotes.
- Add `X-Audit-Export-Truncated: true` and `X-Audit-Export-Count` headers when the 5,000 cap is hit; show a toast in the UI.
- Leave the `schoolYear` column out (P2 schema change; document).

**Regression risks**
- Excel opens the CSV correctly (BOM preserved).
- No change to the data or the filters.

**Tests / gate**
- Unit: formula-prefixed values, quotes, commas, newlines, BOM.
- E2E export: 200, `text/csv`, header row, >100 lines, no malformed line count.
- Gate: G9d (P2).

---

### F16 — P3 hygiene

- **F16a:** `src/hooks/useNotifications.ts:89` → `(await gradesApi.getAdminEditRequests("PENDING")).data.requests ?? []`. The endpoint returns `{requests: []}` today; this is a defensive guard, not a confirmed bug.
- **F16b:** `POST /api/integration/media/photo-urls` returns **502** on page loads that resolve avatars while EnrollPro is down (`server/src/routes/integration.ts:127-142`), which browsers log as a console error. Low-risk fix: when the integration is known-unavailable, return `200` with `signedUrl: null` for each item, or skip the request client-side while the external state says offline. Gate: no 502 console errors on the audit/dashboard pages during an outage.
- **F16c:** Migration `20261203090000_add_atlas_schedule_feed_cursor` is **not applied**; `AtlasScheduleFeedCursor` does not exist. The poller is inert only because `SMART_SCHEDULE_FEED_SECRET` is unset. Apply the migration before enabling the feed (G10). Do not run `migrate reset`; the DB has older applied migrations not present in the repo (see §9).

---

## 6. Phases and gates

> Each gate is **blocking**. A phase does not start until the previous gate is green. If a gate fails, revert the phase commit; do not patch forward across phases.

### G0 — Baseline, safety, and evidence freeze

**Goal:** prove the bugs exist, capture before-state, and make rollback trivial.

**Steps**
1. `git status` clean; record `git rev-parse HEAD` = `2b828e7`.
2. Create branch `fix/audit-remediation` from `main`. Never work on `main`.
3. Back up the dev DB (do not print the URL/credentials):
   ```
   pg_dump "<DATABASE_URL>" -Fc -f server/backups/audit-fix-2026-12-04.dump
   ```
   `server/backups/` is gitignored. If `pg_dump` is not installed, use an equivalent PostgreSQL backup and record the method; **do not proceed without a restorable backup**.
4. Snapshot pm2:
   ```
   pm2 logs server --nostream --lines 1000 --err  > artifacts/audit-fix/pm2-before-err.log
   pm2 logs server --nostream --lines 1000       > artifacts/audit-fix/pm2-before-out.log
   pm2 status > artifacts/audit-fix/pm2-before-status.txt
   ```
5. Run the baseline SQL in Appendix A; save the output to `artifacts/audit-fix/db-before.txt`.
6. Add `e2e/audit-logs.spec.ts` with **desired** assertions (they fail now) and a screenshot helper. Run it; save the failure output and screenshots to `artifacts/audit-fix/before/`.
7. Capture baseline screenshots (even though the spec fails):
   - Admin `/admin/logs` default, Staff tab, Failure filter, page 1.
   - Admin dashboard Recent Activity.
   - Registrar dashboard.
8. Record `pnpm run typecheck`, `pnpm run build`, `cd server && pnpm run build`, `pnpm run lint` results.

**G0 exit criteria**
- Backup exists and its size is > 0.
- Baseline SQL + pm2 + screenshots exist under `artifacts/audit-fix/`.
- The new e2e spec fails for the expected reasons (cap 100, duplicate staff, "Logind").
- No production code changed.

**Rollback:** delete the branch; nothing to revert.

---

### G1 — Copy & defensive fixes (F05, F16a)

**Allowed files:** `src/pages/admin/Dashboard.tsx`, `src/hooks/useNotifications.ts`.
**Do not touch:** server, schema, auth.

**Steps**
1. Red: add the dashboard assertion to `e2e/audit-logs.spec.ts` (or a small `e2e/admin-dashboard.spec.ts`): no `/Logind|Configd|Logoutd/`; Recent Activity still lists rows.
2. Fix the label map. Use the existing `actionLabels` or a local past-tense map.
3. Fix the notification query with `?? []`.
4. `pnpm run typecheck && pnpm run build && pnpm run lint`.
5. Run the spec; screenshot `07-dashboard-recent.png`.
6. pm2 err delta: no new signatures.

**G1 exit criteria**
- Dashboard screenshot shows "Signed in"/"Updated", no "Logind".
- No console error for the notifications query across a 10-minute page session.
- No server change in `git diff --stat`.

**Rollback:** `git revert <sha>`.

---

### G2 — Audit API hardening (F07, F08)

**Allowed files:** `server/src/routes/admin-sub/audit.ts`, `server/src/schemas/admin.ts` (or new `schemas/audit.ts`), a new `server/src/lib/auditQuery.ts` (pure), `server/src/__tests__/audit-query.test.ts`, `server/src/__tests__/audit-routes.test.ts`.
**Do not touch:** the frontend, the AuditLog schema, the UI pagination.

**Steps**
1. Red: write the pure date/query tests and the supertest 400/limit tests. Run them; they fail.
2. Extract `parseAuditDateRange`, `buildAuditLogWhere`, and the mutation/category constants into `lib/auditQuery.ts` (pure, no Express). The route imports them.
3. Add the Zod schema and `validate(...)` to `/logs` and `/logs/export`.
4. Clamp `limit` (1–200) and `offset` (≥0). Keep the default 50.
5. Return 400 for invalid action/severity/category/date; never 500.
6. Re-run the unit + route tests; then the live probes (admin token):
   - `limit=abc` → 400, `action=bogus` → 400, `offset=-5` → 400, `limit=9999` → 200 with ≤200.
   - `from=YYYY-MM-DD&to=YYYY-MM-DD` → matches the true local-day count.
7. `pnpm run typecheck`, builds, lint, `pm2 logs --err` delta.

**G2 exit criteria**
- All new tests green; old audit behavior for valid queries unchanged (`limit=50` default, same rows).
- The 4 live probes return the expected 400/200.
- No 500 in pm2 for the audit route.

**Rollback:** `git revert <sha>` (no DB changes).

---

### G3 — Actor identity (F02, F06)

**Allowed files:** `server/src/lib/audit.ts`, `server/src/middleware/auth.ts`, the 25 call-site files listed in F02, `server/src/__tests__/audit-enrichment.test.ts`, `server/src/__tests__/audit-actor-identity.test.ts`, `server/src/__tests__/audit-conventions.test.ts`, `server/src/__tests__/audit-login-attribution.test.ts`.
**Do not touch:** the AuditLog schema, historical rows, response messages.

**Steps**
1. Red: unit tests for `createAuditLog` name fallback; middleware `req.user` names; static convention test; login attribution test.
2. `createAuditLog`: add `name?: string | null`; display resolution = composed names → `name` → `role`.
3. `authenticateToken`: add `firstName`/`lastName` to the existing DB select and to `req.user`; update the `AuthRequest` type.
4. Replace `firstName: <x>.username` / `name: <x>.username` at every F02 site with the real names. For libs that take `{id, name}`, pass the composed full name.
5. Login failures: pass `localUser` when available; keep the neutral response.
6. `activeStaff` query: count only `outcome = "success"`.
7. Run the tests; then a live action matrix:
   - Admin dev seed or class-assignment restore → new row has "First Last", not "ADMIN".
   - Registrar term unfinalize → new row has the registrar's name, not `1234502`.
   - Failed login for a known teacher → row has the name + `outcome=failure`; response still 401 neutral.
8. Existing auth/SSO tests must remain green (login, refresh, reverse SSO, faculty feed).

**G3 exit criteria**
- No new row with `userName IN ('ADMIN','REGISTRAR','TEACHER','SYSTEM')` after the fix timestamp.
- No new action row with a numeric `userName`.
- All auth tests green; login flows unaffected.
- Static convention test green.

**Rollback:** `git revert <sha>`. Historical rows remain unchanged (no data migration).

---

### G4 — Facets dedupe (F01)

**Allowed files:** `server/src/routes/admin-sub/audit.ts`, a new `server/src/lib/auditFacets.ts` (if extracted), `server/src/__tests__/audit-facets.test.ts`, `src/pages/admin/components/AuditStaffActivity.tsx` / `AuditFilterBar.tsx` only if a defensive key change is needed.
**Do not touch:** `usePagination`, the audit list query.

**Steps**
1. Red: facet test with 3 rows for one user + 1 for another → 2 actors, totals 3 and 1.
2. Change the groupBy to `userId` only; resolve current user names; fallback to the latest row for deleted users.
3. Keep `_max.createdAt`, grade/critical counts per userId.
4. Run the API and verify the three duplicate groups collapse to one row whose total equals the SQL sum for that `userId` (113 at baseline; the gate must compute the sum, not hardcode it).
5. Browser: Staff tab and filter dropdown; no duplicate-key console errors.

**G4 exit criteria**
- One row per person; totals are the sum of all their rows.
- No duplicate-key console error on `/admin/logs`.
- The staff filter has unique options.
- Screenshot `02-staff-tab.png`.

**Rollback:** `git revert <sha>`.

---

### G5 — Grade KPI (F04)

**Allowed files:** `server/src/lib/auditQuery.ts` / `routes/admin-sub/audit.ts`, `src/pages/admin/AuditLogs.tsx` (the `isGradeMutation` set), `server/src/__tests__/audit-kpi.test.ts`.
**Do not touch:** the category filter or `resolveAuditCategory`.

**Steps**
1. Red: fixture test → 1 write + 1 completeness + 1 unfinalize ⇒ count 1.
2. Split the mutation set (`Grades`) from the category set (`Grade` + `Grades`).
3. Mirror in `isGradeMutation`.
4. Browser: the KPI equals the number of `targetType='Grades'` mutation rows (13 at baseline; compute, do not hardcode); the category filter still finds term finalization under "Grades & corrections".

**G5 exit criteria**
- KPI equals the number of `targetType='Grades'` rows minus the excluded prefixes.
- No change to the list/filter results for the "Grades & corrections" category.
- Screenshot of the stat cards.

**Rollback:** `git revert <sha>`.

---

### G6 — Server pagination (F03) — **highest risk**

**Allowed files:** `src/pages/admin/AuditLogs.tsx`, `e2e/audit-logs.spec.ts`.
**Do not touch:** `src/components/data-table/*` (shared), the server route (already supports `offset`).
**Precondition:** G2 is green (validated `limit`/`offset`).

**Steps (click-path trace, per the click-path-audit skill)**
1. Red: write the pagination/filter/search/reset assertions in the spec; they fail on the 100 cap.
2. State map:
   - `page`, `rowsPerPage` come from `usePagination`; `total` comes from the server.
   - `filters` object changes on every keystroke.
   - `fetchLogs` must depend on `page`, `rowsPerPage`, and the debounced filters.
3. Implement the local identity `slice` override; do not modify the shared hook.
4. Reset page **synchronously** in `handleFiltersChange`, `handleResetFilters`, `handleSelectActor`; `setRowsPerPage` already resets.
5. SSE: only prepend on page 1; otherwise increment `liveCount`; add the "N new — Refresh" chip; `total` increments only when the event matches the filters.
6. Export: separate query (no `limit`/`offset`).
7. Verify the trace:
   - Type search → one fetch, page 1, no duplicate.
   - Change filter → one fetch, page 1.
   - Page 2 → one fetch, rows 11–20.
   - Rows-per-page 50 → one fetch, page 1, 50 rows.
   - Reset → one fetch, page 1, filters cleared.
   - New SSE row on page 2 → list does not shift; chip appears; refresh returns to page 1.
8. Run the spec; screenshots `04-page-2.png`, `05-last-page.png`.

**G6 exit criteria**
- Browse to page 2 and the last page; header/footer totals match the server `total`.
- No double-fetch on filter/search (network log: one `/logs` request per change after the debounce).
- SSE does not corrupt page 2.
- All existing audit page behavior (detail dialog, export, staff tab) unchanged.

**Rollback:** `git revert <sha>`. No DB changes.

---

### G7 — Audit coverage (F09)

**Allowed files:** `server/src/routes/admin-sub/{classAssignments,grading}.ts`, `server/src/routes/registrar/{main,exports}.ts`, `server/src/routes/auth.ts`, `server/src/__tests__/audit-coverage.test.ts`.
**Do not touch:** the grade write path, `realignStoredGrades`, the routes' validation/behavior.

**Steps**
1. Red: supertest coverage tests for class assignment create/delete, transmutation add/update/delete, weights update/delete/bulk, enrollment status, logout-all.
2. Add the audit calls after the successful mutation (before the response). Use the F02 actor convention.
3. For transmutation/weights, include the before/after values and the recompute summary in `metadata`.
4. For SF1/SF5, add the audit call after the workbook buffer is built (manual test).
5. Run the tests on the test DB; keep the fixtures tiny to stay under the 15s timeout (raise it for this file if needed).
6. Live smoke: one action per route on the dev DB is **not** required for the gate; use the test DB.

**G7 exit criteria**
- Every route in the F09 table writes exactly one audit row on success.
- No audit row on validation failure/403 (do not log rejected attempts unless the route already does).
- Route behavior (status/body) unchanged; all existing route tests green.

**Rollback:** `git revert <sha>`. No DB changes.

---

### G8 — Sync truth (F10) and noise (F11)

Split into two independently reversible commits.

#### G8a — Partial flag (F10)
**Allowed files:** `server/src/lib/syncCoordinator.ts`, `server/src/routes/{admin-sub/dashboard,registrar/main}.ts`, `src/pages/admin/Dashboard.tsx`, `src/pages/registrar/Dashboard.tsx`, `src/pages/admin/SystemHealth.tsx`, `src/hooks/useSyncStream.ts`, `server/src/__tests__/sync-partial.test.ts`, an e2e spec with intercepted dashboard responses.
**Do not touch:** `SyncHistory.status`, `getSyncFreshness`, `lastFullSyncAt`.

**Steps**
1. Red: pure `classifySyncCycle` tests; intercepted dashboard e2e.
2. Add `partial`/`partialReason` to the result/payload/metadata.
3. Add `partial` to the admin and registrar dashboard responses.
4. Render the badge; keep "Fresh" for full cycles.
5. Run the existing sync tests (`sync-outage-guard`, `syncVerification`, `atlas-*`) — they must stay green.

**G8a exit criteria**
- A partial payload shows "Partial — EnrollPro offline"; online shows "All online"/"Fresh".
- `SyncHistory.status` values are unchanged (no `PARTIAL`).
- No sync behavior change (record counts/durations unchanged in pm2).

#### G8b — Dedupe (F11)
**Allowed files:** new `server/src/lib/auditThrottle.ts`, `server/src/lib/{enrollproSync,atlasSync}.ts` (only the two audit calls), `server/src/__tests__/sync-audit-dedupe.test.ts`.
**Do not touch:** the sync logic, the `logger.warn` calls.

**Steps**
1. Red: throttle unit test with an injected clock.
2. Wrap only the two audit writes; keep the warns.
3. Live check: with the condition active, the identical row count grows ≤1/hour.
4. Re-run the sync tests.

**G8b exit criteria**
- 10 minutes of an active condition adds ≤1 identical audit row (vs ~2 before).
- pm2 still shows the warn every cycle.
- No change to sync outcomes.

**Rollback:** `git revert <sha>` per sub-phase.

---

### G9 — Security/integrity (F12–F15) — only after decisions

Do **not** start G9 until §10 decisions D1 (XFF), D2 (audit-of-audit), D3 (retention) are answered. Each sub-phase has its own revert.

- **G9a (F12 subset):** retention deletion log + minimum retention guard + post-wipe log. Allowed: `server/src/index.ts` (extract the cleanup function), `server/src/lib/wipe.ts`/`scripts/wipe.ts`, a test. Do not add enum values.
- **G9b (F13):** XFF trusted-peer fix after the topology matrix. Update `audit-enrichment.test.ts` + `requestContext.test.ts`. Gate: manual forged-header test.
- **G9c (F14):** stop sending `?token=`; cookie SSE. Gate: no token in URLs, live row appears.
- **G9d (F15):** CSV extraction/sanitization/headers; unit test.

**G9 exit criteria:** per sub-phase; full audit suite + auth suite + browser SSE.

---

### G10 — Migration and final gate

**Steps**
1. On the test DB: `pnpm exec prisma migrate deploy`; verify `AtlasScheduleFeedCursor` exists.
2. On the dev DB: backup (G0), `pnpm exec prisma migrate deploy`.
   - If Prisma refuses due to the history mismatch, **do not reset**. Apply the SQL manually, verify the table/index, then `pnpm exec prisma migrate resolve --applied 20261203090000_add_atlas_schedule_feed_cursor`.
3. `pnpm exec prisma migrate status` — the pending migration is gone. Document the remaining "DB migrations not found locally" warning (pre-existing).
4. The feed stays disabled (`SMART_SCHEDULE_FEED_SECRET` unset). Do not enable it for the presentation.

**G10 exit criteria**
- Table + unique index exist.
- The server starts; no new error in pm2.
- `migrate status` shows no pending migration.

---

## 7. Test plan

### 7.1 New/updated automated tests

| File | Type | Covers |
|---|---|---|
| `server/src/__tests__/audit-query.test.ts` | unit | F07, F08 (schema, dates, where builder) |
| `server/src/__tests__/audit-routes.test.ts` | supertest + test DB | F07 (400/cap), F08 (day range), export content type |
| `server/src/__tests__/audit-actor-identity.test.ts` | unit + middleware | F02 |
| `server/src/__tests__/audit-conventions.test.ts` | static scan | F02 regression guard |
| `server/src/__tests__/audit-login-attribution.test.ts` | unit/route | F06, `activeStaff` |
| `server/src/__tests__/audit-facets.test.ts` | test DB | F01 |
| `server/src/__tests__/audit-kpi.test.ts` | test DB | F04 |
| `server/src/__tests__/audit-coverage.test.ts` | supertest + test DB | F09 |
| `server/src/__tests__/sync-partial.test.ts` | unit | F10 |
| `server/src/__tests__/sync-audit-dedupe.test.ts` | unit | F11 |
| `server/src/__tests__/audit-csv.test.ts` | unit | F15 |
| `e2e/audit-logs.spec.ts` | Playwright | F01, F03, F05, F07 (UI), export, screenshots |
| `e2e/audit-dashboard.spec.ts` (optional) | Playwright | F05, F10 (intercepted payloads) |

**Do not** modify `e2e/fixtures.ts` login behavior. Use the existing accounts file; never commit credentials.

### 7.2 Test DB safety

- The backend suite refuses to run unless `DATABASE_URL` targets a `*_test` DB (`scripts/require-test-db.js`, `vitest.config.ts`). Keep it.
- Use `smart_db_test` (exists) or `smart_test_db` (also exists); do not run `runWipe`/rollover tests against `smart_db`.
- Route tests create and delete their own fixtures with unique prefixes; clean up in `afterAll`, audit rows first (FK), then users.
- Serial execution is configured (`fileParallelism: false`); do not change it.

### 7.2b Route-test harness (no app refactor)

`server/src/index.ts` builds the app inline and does not export it. Do **not** refactor it for tests. Instead, in the test file:

1. `const app = express(); app.use(express.json()); app.use("/admin", adminRouter);`
2. Import `adminRouter` from `../routes/admin` (the barrel already mounts every admin sub-router).
3. Create/upsert an ADMIN user in the test DB (`beforeAll`) and mint a token with `signAccessToken`.
4. Call `request(app).get("/admin/logs?...").set("Authorization", \`Bearer ${token}\`)`.
5. Clean up audit rows first, then the user (FK); use unique target prefixes.

This tests the real route, validation middleware, `requireAdmin`, and Prisma queries without changing production bootstrapping.

### 7.3 Playwright gate commands

```
# pm2 server + client must be running
pnpm run test:e2e -- e2e/audit-logs.spec.ts
# full read-only suite (teacher specs require EnrollPro up)
pnpm run test:e2e
```

Screenshots are written by the spec to `artifacts/audit-fix/` (gitignored):
`01-logs-default.png`, `02-staff-tab.png`, `03-failure-filter.png`, `04-page-2.png`, `05-last-page.png`, `06-detail-dialog.png`, `07-dashboard-recent.png`, `08-registrar-dashboard.png`.

### 7.4 pm2 gate

```
pm2 logs server --nostream --lines 500 --err > artifacts/audit-fix/pm2-<phase>-err.log
```
Pass criteria:
- No new error signature that was not in the G0 baseline (ignore the known external EnrollPro/ATLAS 502 warnings).
- No `Error fetching audit logs` (except deliberate malformed-probe tests, which should return 400, not log a 500).
- No unhandled rejection / restart during the phase.

### 7.5 SQL acceptance (run after each phase)

See Appendix A. The key ones:
- New audit rows after `fixStart` have no role-name `userName` and no numeric action names (F02).
- `counts.gradeChanges` equals the `Grades` mutation count (F04).
- The facet endpoint returns one actor per `userId` (F01).
- A retention run deletes old rows and writes exactly one purge row (G9a).
- The pending migration table exists (G10).

---

## 8. Anti-regression matrix

| Change | What can break | Must-pass gate |
|---|---|---|
| `authenticateToken` adds names | Login, refresh, SSO, every route (req.user shape) | `auth*.test.ts`, `*sso*.test.ts`, G3 browser matrix |
| `createAuditLog` name/fallback | Every real call site (144 `createAuditLog(` occurrences scanned), audit payload | `pnpm run typecheck`, name tests, static scan |
| Facets groupBy | Staff tab, filter dropdown, actor totals, deleted users | Facet test, G4 screenshots |
| Audit KPI set | Stat card, actor grade changes, SSE counter | KPI test, G5 screenshot |
| Server pagination | Filters, search, SSE, detail dialog, export | G6 spec (all states), network log |
| New audit calls | Route latency/behavior, audit noise | Coverage tests, pm2 delta |
| Partial sync flag | Dashboards, health, SSE toast, sync tests | G8a tests, existing sync tests |
| Throttle | Audit visibility, sync tests | G8b test, SQL growth check |
| Retention log | Cleanup job, wipe test | G9a test, `wipe.test.ts` |
| XFF trust | Every audit row's IP/network | G9b matrix, `audit-enrichment.test.ts` |
| SSE cookie auth | Live updates on 3 pages | G9c live-row test + network grep |
| Migration | DB schema/server start | G10 status + table check |

---

## 9. Current deployment risk: migration history mismatch

`pnpm exec prisma migrate status` (server) currently reports:

- 7 migrations in `server/prisma/migrations` (`0_init` + 6 recent).
- Last common migration: `20261202030000_add_section_adviser_inheritance`.
- **Pending:** `20261203090000_add_atlas_schedule_feed_cursor`.
- **DB has several applied migrations not present in the repo** (the status output lists older names such as `20260511091431_init_consolidated`, `20260818000000_make_subject_weights_nullable`, `20260829120000_t2_t3_year_term_locks_promotion`, …).
- `AtlasScheduleFeedCursor` does **not** exist in `public` (verified via `information_schema`).

Consequences:
- Never run `prisma migrate reset` (would drop the dev DB and the demo data).
- `migrate deploy` should apply only the pending additive migration; if it refuses due to the unknown history, apply the SQL manually and `migrate resolve --applied` after verifying the table/index.
- The ATLAS poller is inert because `SMART_SCHEDULE_FEED_SECRET` is unset; do not enable it before G10.

---

## 10. Open decisions (owner must answer before G9 / some P1s)

| ID | Decision | Needed for | Recommended |
|---|---|---|---|
| D1 | How do clients reach the server: Vite proxy only, Tailscale, reverse proxy, direct `:5003`? Which peer IPs are trusted proxies? | F13 | Run the 5-path diagnostic; trust XFF only from loopback/known proxies |
| D2 | Is audit-of-audit (view/export) required for the capstone? | F12 full | Defer; log retention/wipe only (no enum) for now |
| D3 | Is a 365-day default retention acceptable? Enforce a minimum (e.g., 30 days)? | F12 | Enforce a minimum + log purges |
| D4 | Historical rows: leave the 36 role-named rows as-is, or add a read-time display fallback? | F01/F02 | Leave as-is; the trail is evidence. The facet dedupe fixes the staff view |
| D5 | Pagination: server-side (recommended) vs "Load older" fallback? | F03 | Server-side; G6 has the full gate |
| D6 | Should `SyncHistory.status` become `PARTIAL`? | F10 | No, for now; add the flag/metadata only |
| D7 | Is the 5,000-row CSV cap acceptable? | F15 | Keep, add headers + a UI notice |
| D8 | Who provides EnrollPro access for teacher-portal testing? | Teacher gates | Owner/EnrollPro admin |

---

## 11. Deferred / explicitly out of scope

- **Refactoring `createAuditLog` to resolve names with a DB lookup per write.** No; middleware enrichment is enough.
- **Rewriting/backfilling historical audit rows.** No; evidence integrity.
- **Changing the `AuditAction` enum** (VIEW/EXPORT) until D2. One-way migration; schedule after the presentation.
- **Append-only/hash-chain audit storage.** Out of scope for the capstone.
- **Splitting the audit list and summary endpoints** (7 aggregates per page load). Performance only; 1k rows is fine. Revisit after the presentation.
- **Full e2e coverage of teacher pages.** Blocked by EnrollPro; run the existing suite when it is up.
- **Fixing the `media/photo-urls` 502 at the source** (EnrollPro). F16b only softens the client console noise; schedule it after G8 if time remains.
- **The 3-day-old client log errors** (avoidCollisions, one-off query undefined, 403s). Not reproducible; not in current source. Do not chase.

---

## 12. Execution checklist (copy/paste for the owner)

```
# 0. Branch + backup
git checkout main && git pull
git checkout -b fix/audit-remediation
pg_dump "<DATABASE_URL>" -Fc -f server/backups/audit-fix-2026-12-04.dump

# 1. Baseline
pnpm run typecheck && pnpm run build
cd server && pnpm run build && cd ..
pnpm run lint
pnpm run test:e2e -- e2e/audit-logs.spec.ts   # expected to fail before fixes

# 2. Per phase (example G2)
$env:DATABASE_URL = "<test-db-url>"
cd server
pnpm vitest run src/__tests__/audit-query.test.ts src/__tests__/audit-routes.test.ts
cd ..
pnpm run typecheck && pnpm run build
pm2 logs server --nostream --lines 300 --err

# 3. Final
$env:DATABASE_URL = "<test-db-url>"
pnpm run verify
pnpm run test:e2e
pm2 logs server --nostream --lines 1000 --err > artifacts/audit-fix/pm2-final-err.log
```

- [ ] G0 baseline captured
- [ ] G1 copy fixes
- [ ] G2 API hardening
- [ ] G3 actor identity
- [ ] G4 facets
- [ ] G5 KPI
- [ ] G6 pagination
- [ ] G7 coverage
- [ ] G8a partial flag
- [ ] G8b dedupe
- [ ] G9 (only after D1–D3)
- [ ] G10 migration
- [ ] Final screenshots reviewed
- [ ] No new pm2 errors
- [ ] `pnpm run verify` green
- [ ] Presentation dry run

---

## 13. Definition of Done

A phase is Done only when all of the following are true:

- [ ] Its gate section is fully green, with the commands and outputs attached under `artifacts/audit-fix/`.
- [ ] The new tests fail before the fix and pass after (red → green), except the pure copy fix (F05), which uses a screenshot assertion.
- [ ] `pnpm run typecheck`, `pnpm run build`, `cd server && pnpm run build`, and `pnpm run lint` are green.
- [ ] The targeted Vitest files are green against `*_test`; the full backend suite is green before the final merge.
- [ ] The targeted Playwright spec is green; screenshots are saved and reviewed.
- [ ] The pm2 error log delta contains no new signature (external EnrollPro/ATLAS 502 warnings excepted).
- [ ] `git diff --stat` contains only the phase's allowlisted files.
- [ ] The rollback command is written in the phase commit message.
- [ ] No `.env`, schema, or existing migration was modified (except G10's additive migration application).

**Final merge to `main` requires owner sign-off after G0–G8 (and any approved G9) are green and the presentation dry run passes.**

---

## Appendix A — Baseline / acceptance SQL (read-only)

Replace `:fixStart` with the UTC timestamp of the first fix commit.

```sql
-- A.1 total / span
SELECT COUNT(*) AS total, MIN("createdAt") AS oldest, MAX("createdAt") AS newest FROM "AuditLog";

-- A.2 sync share
SELECT "targetType", COUNT(*) FROM "AuditLog" GROUP BY 1 ORDER BY 2 DESC;

-- A.3 unattributed
SELECT COUNT(*) FROM "AuditLog" WHERE "userId" IS NULL;

-- A.4 role-as-name (historical baseline = 36; NEW rows after :fixStart must be 0)
SELECT COUNT(*) FROM "AuditLog"
WHERE "userName" IN ('ADMIN','REGISTRAR','TEACHER','SYSTEM');
SELECT COUNT(*) FROM "AuditLog"
WHERE "createdAt" > :fixStart AND "userName" IN ('ADMIN','REGISTRAR','TEACHER','SYSTEM');

-- A.5 numeric names (27 failed logins + 2 real actions at baseline)
SELECT action::text, COALESCE(outcome,'<null>'), COUNT(*)
FROM "AuditLog" WHERE "userName" ~ '^[0-9]+$' GROUP BY 1,2;
-- NEW action rows with a numeric name after :fixStart must be 0:
SELECT COUNT(*) FROM "AuditLog"
WHERE "createdAt" > :fixStart AND action <> 'LOGIN' AND "userName" ~ '^[0-9]+$';

-- A.6/A.7 KPI vs writes (baseline 29 vs 13)
SELECT COUNT(*) FROM "AuditLog"
WHERE "targetType" IN ('Grades','Grade','Grade Edit Request','GradeEditRequest')
  AND target NOT LIKE 'E-Class-Record Export%'
  AND target NOT LIKE 'AIMS Course Link%'
  AND target NOT LIKE 'AIMS Course Unlink%';
SELECT COUNT(*) FROM "AuditLog"
WHERE "targetType" = 'Grades'
  AND target NOT LIKE 'E-Class-Record Export%'
  AND target NOT LIKE 'AIMS Course Link%'
  AND target NOT LIKE 'AIMS Course Unlink%';

-- A.8 facet split (baseline 12 groups / 8 users)
SELECT COUNT(*) AS groups, COUNT(DISTINCT "userId") AS users
FROM (SELECT "userId" FROM "AuditLog" WHERE "userId" IS NOT NULL
      GROUP BY "userId","userName","userRole") x;

-- A.9 noise (baseline 605)
SELECT COUNT(*) FROM "AuditLog"
WHERE details LIKE 'Stale-enrollment drop skipped%'
   OR details LIKE 'Atlas stale-check skipped%';

-- A.10 failures
SELECT COUNT(*) FROM "AuditLog" WHERE outcome = 'failure';

-- A.11 audit access (baseline 0)
SELECT COUNT(*) FROM "AuditLog"
WHERE "targetType" ILIKE '%audit%' OR "requestPath" ILIKE '%/logs%';

-- A.12 audit rights unchanged
SELECT COUNT(*) FROM "AuditLog" WHERE "createdAt" > :fixStart AND "requestPath" LIKE '/api/admin/logs%';
```

## Appendix B — pm2 commands

```
pm2 status
pm2 describe server | findstr /C:"error log path" /C:"restarts" /C:"uptime"
pm2 logs server --nostream --lines 500 --err
pm2 logs server --nostream --lines 500
pm2 logs client --nostream --lines 300 --err
```

**Known historical signatures — do not treat as new regressions:**
`[TeacherSync] Atlas error: HTTP 403`, `[AimsSync] Fatal error` (missing columns), `[TeacherSync] EnrollPro error: marked unreachable`, `Error fetching dashboard`, `[AtlasYear] active year could not be verified`.

**New-signature policy:** a phase fails if a signature appears that is not in `artifacts/audit-fix/pm2-before-err.log` and is not a known external outage (EnrollPro/ATLAS 502).

## Appendix C — File:line index (baseline)

| Finding | File:line |
|---|---|
| F01 | `server/src/routes/admin-sub/audit.ts:290`; `src/pages/admin/components/AuditStaffActivity.tsx:156`; `src/pages/admin/components/AuditFilterBar.tsx:138-144,199` |
| F02 | `server/src/lib/audit.ts:37`; `server/src/middleware/auth.ts:6-13,40-50`; call sites in §F02 |
| F03 | `src/pages/admin/AuditLogs.tsx:74,214,294,437`; `src/components/data-table/usePagination.ts:45-51`; `src/components/data-table/DataTable.tsx:63,158-165` |
| F04 | `server/src/routes/admin-sub/audit.ts:9,21-32`; `src/pages/admin/AuditLogs.tsx:51-61` |
| F05 | `src/pages/admin/Dashboard.tsx:506` |
| F06 | `server/src/routes/auth.ts:324-336,359-372`; `server/src/routes/admin-sub/audit.ts:220-223` |
| F07 | `server/src/routes/admin-sub/audit.ts:188-195`; `server/src/schemas/admin.ts:114-122` |
| F08 | `server/src/routes/admin-sub/audit.ts:149-155` |
| F09 | See the F09 table in section 5 |
| F10 | `server/src/lib/syncCoordinator.ts:240-249,488-507,541-553`; `server/src/routes/admin-sub/dashboard.ts:180-186`; `server/src/routes/registrar/main.ts:47-50,476-479` |
| F11 | `server/src/lib/enrollproSync.ts:1022-1032`; `server/src/lib/atlasSync.ts:1007-1015` |
| F12 | `server/src/routes/admin-sub/audit.ts:186-405`; `server/src/index.ts:600-613`; `server/src/lib/wipe.ts:43`; `server/src/lib/prune.ts:317-320`; `server/prisma/schema.prisma:518-547` |
| F13 | `server/src/lib/requestContext.ts:135-141`; `server/src/index.ts:59`; `server/src/__tests__/audit-enrichment.test.ts:40-68` |
| F14 | `server/src/middleware/auth.ts:22-26`; `src/hooks/useSyncStream.ts:130`; `src/contexts/ThemeContext.tsx:322`; `src/pages/admin/AuditLogs.tsx:207`; `src/pages/admin/SystemSettings.tsx:102`; `server/src/lib/tokens.ts:80-86` |
| F15 | `server/src/routes/admin-sub/audit.ts:389,393,405` |
| F16 | `src/hooks/useNotifications.ts:89`; `server/src/routes/integration.ts:127-142`; `server/prisma/migrations/20261203090000_add_atlas_schedule_feed_cursor/migration.sql` |

---

## Appendix D — Connected-file audit (what was read, what must stay untouched)

| Finding | Files read for blast radius | Files the fix may touch | Must stay untouched / verified |
|---|---|---|---|
| F01 | admin audit route, `AuditLogs`, `AuditStaffActivity`, `AuditFilterBar`, `auditHelpers`, `api.ts`, `DataTable`/`usePagination` | audit route (+ optional lib), staff/filter components, facet test | `usePagination`, the list query, `DataTable` |
| F02 | audit lib, auth middleware, all 25 call sites, lib actor types, seed scripts, `AuthRequest`, tests | audit lib, auth middleware, 25 call sites, tests | Historical rows, schema, response bodies, authorization |
| F03 | `AuditLogs` (all), `DataTable`, `TablePagination`, `usePagination`, `api.ts`, audit route, e2e fixtures | `AuditLogs`, new e2e spec | Shared data-table components, server route |
| F04 | audit route, `AuditLogs`, `auditHelpers`, grade write routes, term finalization, grade completeness, AIMS/ECR | audit route/lib, `AuditLogs` predicate, KPI test | Category filter, `resolveAuditCategory`, grade write logic |
| F05 | `Dashboard`, dashboard route, `auditHelpers` | `Dashboard` | Dashboard API, audit table labels |
| F06 | auth route, audit route (`activeStaff`), facets, `auditHelpers`, auth tests | auth route, audit route, tests | Neutral credential message, 401/503 outcomes, token logic |
| F07 | audit route, `validate` middleware, `schemas/admin`, export route, `api.ts` | audit route, schema, tests | List/export response shape, default limit 50 |
| F08 | audit route, client `periodStart`, e2e | audit route/lib, tests | UI period presets, `today` preset |
| F09 | each route + lib + Prisma model + existing audit calls | the listed routes, tests | Grade write path, `realignStoredGrades`, route validation |
| F10 | `syncCoordinator`, enrollpro/atlas sync, admin/registrar dashboards, `systemHealth`, `useSyncStream`, SSE manager | coordinator, dashboard routes, 3 UI files, tests | `SyncHistory.status`, `getSyncFreshness`, `lastFullSyncAt` |
| F11 | enrollpro/atlas sync, audit lib, sync tests | new throttle lib, 2 sync files, test | Sync logic, `logger.warn` cadence |
| F12 | audit route, `index.ts` retention, `wipe.ts`, `scripts/wipe.ts`, `prune.ts`, schema, settings UI | (G9a only) index cleanup, wipe scripts, test | `wipe.test.ts` semantics, enum until D2 |
| F13 | `requestContext`, `index.ts` trust proxy, auth middleware, audit-enrichment/requestContext tests | `requestContext`, tests, `.env.example` | `normalizeIp` semantics, actual IPs recorded |
| F14 | auth middleware, tokens, 4 client SSE URLs, 3 server streams, login/refresh | 4 client files, auth middleware (later) | Cookie options, token lifetime, CSRF |
| F15 | audit route export, schema, UI export | audit route/lib, new CSV lib/test | CSV header order, filters |
| F16 | `useNotifications`, `EntityAvatar`/`photoUrls`, integration media route, migration | notifications hook, media route (optional), migration | Teacher login, photoURL cache semantics |

## Appendix E — Existing tests that must stay green

| Area | Tests |
|---|---|
| Auth / login / SSO | `auth.test.ts`, `auth-departed.test.ts`, `auth-faculty-feed.test.ts`, `auth-prune.test.ts`, `departure-login.test.ts`, `departure-apply.test.ts`, `atlas-sso.test.ts`, `atlas-reverse-sso.test.ts`, `aims-sso.test.ts`, `companion-sso*.test.ts` |
| Audit / wipe / prune | `audit-enrichment.test.ts`, `wipe.test.ts`, `prune.test.ts`, `prune-year-guard.test.ts`, `data-integrity.test.ts` |
| Sync | `sync-outage-guard.test.ts`, `syncVerification.test.ts`, `atlas-year-discovery.test.ts`, `atlas-schedule-contract.test.ts`, `atlas-cover-*.test.ts`, `enrollpro-*.test.ts` |
| Registrar | `term-finalization.test.ts`, `term-finalization-guard.test.ts`, `eosy-finalization-status.test.ts`, `remedial-*.test.ts`, `rollover*.test.ts`, `registrar-finalize-year.test.ts` |
| Grades | `grade-*.test.ts`, `grading-*.test.ts`, `edit-request-flow.test.ts` |
| E2E (read-only) | `e2e/portals.spec.ts`, `e2e/pwa.spec.ts`, `e2e/grades-alignment.spec.ts`, `e2e/term-finalization.spec.ts`, `e2e/term-finalization-guard.spec.ts`, `e2e/teacher-ux-guard.spec.ts` |

> The e2e suite includes teacher specs; they require EnrollPro to be reachable. If it is offline, run the admin/registrar specs and record the blocked teacher specs in the gate notes. Do not mark them green.

---

**End of plan. No code has been modified.**
