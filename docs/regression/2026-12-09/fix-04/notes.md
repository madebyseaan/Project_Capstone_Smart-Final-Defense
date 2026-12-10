# FIX-04 — On-leave personnel details (notes)

Date: 2026-12-10
Base: `1fb6995` (docs guardrail on top of `c77d595`)
Scope: live read of the EnrollPro faculty leave window. No migration, no persisted columns, no cache.

## What changed

| File | Change |
|---|---|
| `server/src/lib/enrollproClient.ts` | `IntegrationV1Faculty` + `EnrollProTeacher` carry `serviceRemarks` / `serviceEvidencePaths` / `serviceStatusChangedAt`; `mapFacultyToTeacher` copies them; new exported `applyFacultyServiceFields` is the `includeInactive` merge |
| `server/src/routes/admin-sub/users.ts` | `getEnrollProTeachers({ includeInactive: true })`; six service fields in `enrollpro` |
| `src/lib/api.ts` | `AdminUser["enrollpro"]` additions |
| `src/pages/admin/UserManagement.tsx` | `OnLeaveLine` under the name: badge + `from → until` + reason + `N document(s)` (file names in `title`) |
| `server/src/__tests__/enrollpro-faculty-leave.test.ts` | new, 7 tests |
| `e2e/admin-on-leave.spec.ts` | new, read-only intercepted `/api/admin/users` |

## Live feed findings

1. **The live dates are ISO timestamps, not `YYYY-MM-DD`.**
   `serviceEffectiveDate` arrived as `2026-12-10T00:00:00.000Z` (also `serviceUntilDate`).
   The UI takes the `YYYY-MM-DD` prefix — no `new Date()`, so an Asia/Manila
   calendar date cannot shift. `2026-12-10T00:00:00.000Z` renders `2026-12-10`.
2. **Two ON_LEAVE rows today, not one.** The 2026-12-09 doc probe saw 1; today the
   ATLAS sync created a second leave (start 2026-12-10, end 2026-12-20). Both keep
   `isActive: true`.
3. **One row is open-ended** (`serviceUntilDate: null`) — rendered `→ open-ended`.
4. **No evidence files** on either live row (`serviceEvidencePaths: []`), so the
   document count is omitted live. The fixture covers the present case.
5. Both live remarks are the ATLAS sync text
   `ATLAS Teacher leaving: on leave. 2 classes affected.` — displayed as-is.

## Notes / trade-offs

- `applyFacultyServiceFields` was extracted so the merge is unit-testable without
  HTTP; it is the same `row.x ?? existing.x ?? null` order (arrays default `[]`).
- `GET /admin/users` now always merges the v1 faculty feed (`includeInactive: true`).
  The existing try/catch still yields the page when `getEnrollProTeachers` fails.
- `serviceReason` (12-05 field) and `serviceRemarks` (12-08 field) both remain on
  `EnrollProTeacher`; only `serviceRemarks` is exposed in `enrollpro`.
- No schema change, no `Teacher` columns, no leave cache.

## Gates

- typecheck / server build / root build / lint: 0 errors (lint 1414 pre-existing warnings)
- server suite: 158 files passed, 14 skipped; 1223 passed, 77 skipped, 0 failed (baseline 1216 + 7 new)
- Playwright `e2e/admin-on-leave.spec.ts`: 1 passed
- PM2: server online, health `{"status":"ok"}`, restarts 2, no error-level lines after restart.
  Four `warn` lines after restart are the known offline externals (ATLAS 502, AIMS timeout).

## Evidence

`gates.txt`, `server-suite.txt`, `playwright.txt`, `pm2-server.log`, `live-leave-row.json`, `on-leave-row.png`.
