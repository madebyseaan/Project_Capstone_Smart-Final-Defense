# FIX-04 — On-leave personnel details (live, no schema)

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | `c77d595` (or current `main` HEAD) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Contract | `docs/handoffs/2026-12-08/ATLAS-SMART-PERSONNEL-ON-LEAVE-FIELDS.md` |

> Decision: read the leave window **live** from the EnrollPro faculty feed, do not persist it.
> The contract says "do not cache a leave window for an entire school year" — leave dates change.
> No migration, no new columns.

## 0. Priority order

1. **ANTI-REGRESSION** — ON_LEAVE must still keep login enabled; no departure is recorded; no class
   is archived by this change.
2. **Playwright** — new read-only admin spec with an intercepted `/api/admin/users` payload.
3. **Gates** — full server suite 0 failed.
4. **PM2** — server restart, health, logs.
5. **NO GUESSING** — verify the live feed fields before wiring them.

## 1. Objective

The admin user list already matches each SMART teacher to an EnrollPro personnel row. It drops the
service fields. Show, for an `ON_LEAVE` teacher:

- leave start (`serviceEffectiveDate`), end (`serviceUntilDate`, or "open-ended"),
- reason (`serviceRemarks`),
- attached document names (`serviceEvidencePaths`, basename only).

## 2. Acceptance criteria

1. `EnrollProTeacher` and `IntegrationV1Faculty` carry `serviceRemarks`, `serviceEvidencePaths`,
   `serviceStatusChangedAt` (additive, optional).
2. The faculty→teacher normalizer and the `includeInactive` merge copy all three fields.
3. `GET /admin/users` includes for each matched teacher:
   `serviceStatus`, `serviceEffectiveDate`, `serviceUntilDate`, `serviceRemarks`,
   `serviceEvidencePaths`, `serviceStatusChangedAt` in the `enrollpro` object.
4. The admin users page shows an "On leave" line for `ON_LEAVE` only:
   `On leave · 2026-12-07 → 2027-03-31 · Maternity leave · 1 document`
   (`→ open-ended` when the end is null; omit the reason and the document count when absent).
5. Non-ON_LEAVE statuses render nothing extra.
6. No schema change, no persisted leave columns, no cache.
7. `ON_LEAVE` remains a non-separation for login/departure (regression test).

## 3. Non-goals

- Do not add Teacher columns or a migration.
- Do not change the login, suspension, or departure logic.
- Do not change ATLAS cover handling or class assignments.
- Do not show evidence binary files; file names only.
- Do not add a new page.

## 4. Allowed files

| File | Change |
|---|---|
| `server/src/lib/enrollproClient.ts` | faculty/teacher types, map, merge |
| `server/src/routes/admin-sub/users.ts` | `includeInactive: true` + service fields in `enrollpro` |
| `src/lib/api.ts` | `AdminUser.enrollpro` additions |
| `src/pages/admin/UserManagement.tsx` | on-leave line in the User cell |
| `server/src/__tests__/enrollpro-faculty-leave.test.ts` | **new** |
| `server/src/__tests__/enrollpro-service-status.test.ts` | extend if present |
| `e2e/admin-on-leave.spec.ts` | **new**, read-only |
| `docs/regression/2026-12-09/fix-04/*` | evidence |

Any other file = **STOP**.

## 5. Invariants

1. `isPermanentSeparationStatus("ON_LEAVE")` stays `false`; `shouldReactivateRehire` still accepts
   `ON_LEAVE`.
2. `serviceUntilDate` is only a leave end; never a separation date.
3. Dates are displayed as the date-only strings from the feed (`YYYY-MM-DD`). Do not run them
   through `new Date()` in the UI.
4. Evidence paths are shown by basename only; never request or link `/uploads/*`.
5. The admin users response shape stays additive; existing fields unchanged.
6. `getEnrollProTeachers` failure still yields the page (existing try/catch).

## 6. Steps

### 6.1 Types and normalizer

- `IntegrationV1Faculty`: add `serviceEvidencePaths?: string[] | null`,
  `serviceStatusChangedAt?: string | null`.
- `EnrollProTeacher`: add `serviceRemarks`, `serviceEvidencePaths`, `serviceStatusChangedAt`.
- `mapFacultyToTeacher`: copy all three.
- `getEnrollProTeachers` merge (the `includeInactive` branch): copy all three with
  `row.x ?? existing.x ?? null` (arrays: `row.serviceEvidencePaths ?? existing.serviceEvidencePaths ?? []`).

### 6.2 Admin users route

- Change `getEnrollProTeachers()` to `getEnrollProTeachers({ includeInactive: true })` so the
  faculty feed is merged for every row (the contract says ON_LEAVE keeps `isActive: true`; the
  merge is what supplies the leave fields).
- Add to the `enrollpro` object:

```ts
serviceStatus: matchedTeacher.serviceStatus ?? null,
serviceEffectiveDate: matchedTeacher.serviceEffectiveDate ?? null,
serviceUntilDate: matchedTeacher.serviceUntilDate ?? null,
serviceRemarks: matchedTeacher.serviceRemarks ?? null,
serviceEvidencePaths: matchedTeacher.serviceEvidencePaths ?? [],
serviceStatusChangedAt: matchedTeacher.serviceStatusChangedAt ?? null,
```

### 6.3 API type

Add the same fields to `AdminUser["enrollpro"]` in `src/lib/api.ts` (optional/nullable).

### 6.4 UI

In `src/pages/admin/UserManagement.tsx`, in the User cell (under the name), when
`user.enrollpro?.serviceStatus === "ON_LEAVE"`:

- badge text `On leave`;
- `from → until` (or `open-ended`);
- reason when present;
- `${n} document(s)` when `serviceEvidencePaths.length > 0`, with the file names in the `title`.

Use semantic tokens (`text-muted-foreground`, `border-border`, `bg-muted`) — no raw palette.

### 6.5 Tests

Unit (`enrollpro-faculty-leave.test.ts`, mock the fetch or call the exported mapper):

- map copies remarks, evidence, changedAt;
- merge keeps an existing remark when the row omits it and replaces it when present;
- `isPermanentSeparationStatus("ON_LEAVE") === false`;
- `shouldReactivateRehire({ serviceStatus: "ON_LEAVE" }) === true`;
- evidence defaults to `[]`.

Playwright (`admin-on-leave.spec.ts`, read-only):

- login as admin;
- intercept `**/api/admin/users`, set one user's `enrollpro` to
  `{ serviceStatus: "ON_LEAVE", serviceEffectiveDate: "2026-12-07", serviceUntilDate: "2027-03-31", serviceRemarks: "Maternity leave", serviceEvidencePaths: ["/uploads/leave.pdf"] }`;
- assert the row shows "On leave", the dates, the reason, and "1 document";
- no console/API problems.

## 7. Live verification (read-only)

The live feed has one `ON_LEAVE` row (2026-12-09 probe: 47 rows, 44 ACTIVE, 2 RETIRED_RESIGNED,
1 ON_LEAVE). Run a script that calls `getEnrollProTeachers({ includeInactive: true })` and prints
only the `ON_LEAVE` row's service fields (no names, no key). Confirm `serviceUntilDate` is null
(open-ended) or a date, and that `serviceEvidencePaths` is an array.

## 8. Gates

```powershell
pnpm run typecheck
pnpm -C server run build
pnpm run build
pnpm run lint
```

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm -C server test
```

Pass: full suite 0 failed (baseline 1216 passed / 77 skipped), lint 0 errors.

```powershell
pnpm exec playwright test e2e/admin-on-leave.spec.ts
```

## 9. PM2

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 200 --nostream
```

Pass: online, health 200, restarts +1, no new error lines.

## 10. Evidence

`docs/regression/2026-12-09/fix-04/`: `live-leave-row.json` (sanitized), `gates.txt`,
`server-suite.txt`, `playwright.txt`, `pm2-server.log`, `notes.md`.

## 11. Rollback

`git revert <head_sha>` — no schema.

## 12. Output to paste back

```
FIX-04 REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
live_leave_row: status / start / until / remarks / evidenceCount
gates: typecheck / server_build / root_build / lint / server_suite
playwright: spec / result
pm2: status / health / restarts / new error lines
regression: ON_LEAVE login enabled (test) / no departure (test) / no assignment change
unknowns:
notes:
```

## 13. Stop conditions

- A migration or persisted leave column is added.
- `ON_LEAVE` starts recording a departure or disabling login.
- The admin response shape changes for non-ON_LEAVE users.
- A raw palette class or inline color is used.
- Any gate red.
