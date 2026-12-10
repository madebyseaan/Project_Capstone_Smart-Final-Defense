# FIX-05a — Record a death (data, API, registrar UI)

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | `47bf4f9` (or current `main` HEAD) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Decision | D1: death is a **reason**, never a status. Registrar-only, with an effective date. |
| Forms | **out of scope** — FIX-05b adds the SF1/SF2/SF4/SF10 output |

## 0. Priority order

1. **ANTI-REGRESSION** — normal drop/transfer status changes keep working; no new status enum value.
2. **Playwright** — read-only UI spec for the dialog (intercepted API), and the route tests.
3. **Gates** — full server suite 0 failed.
4. **PM2** — restart, health, logs.
5. **NO GUESSING** — the migration path is hand-written + `deploy` (history drift); no `migrate reset`.

## 1. Objective

A registrar can record a learner's death on the current enrollment: reason `DECEASED` plus an
effective date. The enrollment status becomes `DROPPED` (the reason is not a status), the date is
stored, and the record stays visible. Forms output follows in FIX-05b.

## 2. Acceptance criteria

1. `Enrollment.exitReason String?` and `Enrollment.exitEffectiveDate DateTime? @db.Date` (additive).
2. `PUT /registrar/enrollment/:enrollmentId/status` accepts:
   `{ status: "DROPPED", exitReason: "DECEASED", exitEffectiveDate: "YYYY-MM-DD" }`.
3. Both exit fields are required together and only with `status = "DROPPED"`.
4. On success: status `DROPPED`, `dropOutDate = exitEffectiveDate`, `exitReason`, `exitEffectiveDate`,
   audit entry with both values.
5. A normal status change (no exit fields) behaves exactly as today.
6. Once `exitReason` is set, the route refuses to move the enrollment back to `ENROLLED` or
   `TRANSFERRED` (`409 EXIT_RECORDED`). A correction path is a later decision.
7. Registrar UI: an enrolled learner's record drawer offers **Record exit**, with a reason
   (Deceased), a date, and a confirmation.
8. The overview shows `Exit reason` and `Exit date` when present.
9. Student record and alumni payloads include `exitReason` and `exitEffectiveDate`.

## 3. Non-goals

- No form/template change (FIX-05b).
- No `DECEASED` value in `EnrollmentStatus`.
- No bulk action, no automatic inference from EnrollPro `dropOutReason`.
- No edit/undo of a recorded exit.
- No change to promo/EOSY logic.

## 4. Allowed files

| File | Change |
|---|---|
| `server/prisma/schema.prisma` | two nullable Enrollment fields |
| `server/prisma/migrations/<ts>_enrollment_exit_reason/migration.sql` | **new**, additive |
| `server/src/schemas/registrar.ts` | extend `enrollmentStatusSchema` |
| `server/src/routes/registrar/main.ts` | status route + record/alumni payload fields |
| `src/lib/api.ts` | `updateEnrollmentStatus` payload + `VaultStudent`/alumni types |
| `src/pages/registrar/components/records/OverviewTab.tsx` | exit rows + action |
| `src/pages/registrar/components/StudentRecordsDrawer.tsx` | dialog trigger/plumbing (if needed) |
| `server/src/__tests__/enrollment-exit-reason.test.ts` | **new** |
| `e2e/registrar-record-exit.spec.ts` | **new**, read-only |
| `docs/regression/2026-12-09/fix-05a/*` | evidence |

Any other file = **STOP**.

## 5. Invariants

1. `EnrollmentStatus` enum unchanged (`ENROLLED | DROPPED | TRANSFERRED`).
2. `exitReason` without a date, or a date without a reason, is `400`.
3. `exitReason` with a status other than `DROPPED` is `400`.
4. A recorded exit cannot be reverted through this route (`409`).
5. The migration is additive; no backfill; row counts before/after recorded.
6. Dates are `@db.Date`; the request string is `YYYY-MM-DD` (Manila calendar date).
7. Registrar-only; teachers and admins get `403`.
8. No `.env` edit, no `migrate reset`, no push.

## 6. Steps

### 6.1 Schema + migration

```prisma
exitReason        String?
exitEffectiveDate DateTime? @db.Date
```

Hand-write `migration.sql` (do **not** run `migrate dev`; history drift would offer a reset):

```sql
ALTER TABLE "Enrollment" ADD COLUMN "exitReason" TEXT;
ALTER TABLE "Enrollment" ADD COLUMN "exitEffectiveDate" DATE;
```

Apply to `smart_db` and `smart_test_db` with `prisma migrate deploy`, then `prisma generate`.
Take the before/after row counts (Enrollment total + per status) for the evidence.

### 6.2 Validation

Extend `enrollmentStatusSchema.body`:

```ts
exitReason: z.enum(["DECEASED"]).optional(),
exitEffectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
```

Refine: both present or both absent.

### 6.3 Route

In `PUT /enrollment/:enrollmentId/status`:

- Parse the date as a calendar date (`new Date(`${value}T00:00:00.000Z`)` for `@db.Date` storage).
- If `exitReason`:
  - reject when `status !== "DROPPED"` (`400 EXIT_REASON_REQUIRES_DROPPED`);
  - reject when the existing `exitReason` is set and `status !== "DROPPED"` (`409 EXIT_RECORDED`);
  - update `status`, `dropOutDate`, `exitReason`, `exitEffectiveDate`.
- Otherwise: existing behavior only.
- Audit details: `{ previousStatus, newStatus, exitReason, exitEffectiveDate, schoolYear }`.

### 6.4 Payloads

Add `exitReason` and `exitEffectiveDate` wherever the registrar returns `dropOutDate` for a student
row (the records list and the alumni list in `main.ts`). Use ISO date strings.

### 6.5 API client + UI

- `updateEnrollmentStatus(enrollmentId, status, exit?)` — additive optional object.
- `VaultStudent` gains `exitReason?: string | null; exitEffectiveDate?: string | null;`.
- In the record drawer's Overview tab, for `enrollmentStatus === "ENROLLED"`:
  - a **Record exit** button (registrar only page);
  - a shadcn dialog: reason fixed to "Deceased", date input (default today), warning text,
    Cancel / Record exit;
  - on success: toast, close, refresh the record.
- Show `Exit reason` and `Exit date` rows when `exitReason` is present; keep the existing
  Dropout rows for normal dropouts.
- Use semantic tokens; no raw palette.

### 6.6 Tests

`enrollment-exit-reason.test.ts` (test DB, unique prefix, cleanup):

| Case | Expected |
|---|---|
| registrar + DROPPED + DECEASED + date | 200; status DROPPED; dropOutDate = date; exit fields set; audit |
| reason without date | 400 |
| date without reason | 400 |
| reason with TRANSFERRED | 400 |
| enrolled learner with an exit → ENROLLED | 409 |
| normal DROPPED without exit fields | 200, exit fields null |
| teacher/admin | 403 |
| unknown enrollment | 404 |

Playwright `registrar-record-exit.spec.ts` (read-only):

- login as registrar, open a student record;
- intercept the PUT and assert the body (no real write);
- open the dialog, pick a date, confirm, assert the toast/refresh;
- no console/API problems.

## 7. Gates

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

Pass: full suite 0 failed (baseline 1223 passed / 77 skipped), lint 0 errors.

```powershell
pnpm exec playwright test e2e/registrar-record-exit.spec.ts
```

## 8. PM2

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 200 --nostream
```

Pass: online, health 200, restarts +1, no new error lines.

## 9. Evidence

`docs/regression/2026-12-09/fix-05a/`: `migration.sql`, `before-counts.md`, `after-counts.md`,
`gates.txt`, `server-suite.txt`, `playwright.txt`, `pm2-server.log`, `notes.md`.

## 10. Rollback

Code: `git revert <head_sha>`.
Schema:

```sql
ALTER TABLE "Enrollment" DROP COLUMN "exitEffectiveDate";
ALTER TABLE "Enrollment" DROP COLUMN "exitReason";
```

## 11. Output to paste back

```
FIX-05a REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
migration: name / SQL / applied_to / before-after counts
route tests: cases passed / failed
gates: typecheck / server_build / root_build / lint / server_suite
playwright: spec / result
live: dialog body intercepted / no real write
pm2: status / health / restarts / new error lines
unknowns:
notes:
```

## 12. Stop conditions

- A `DECEASED` status is added to the enum.
- `migrate dev` offers a reset and the workhorse proceeds.
- A normal status change breaks.
- An exit can be reverted through this route.
- Any gate red.
