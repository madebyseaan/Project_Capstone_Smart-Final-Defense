# FIX-02b — Green the suite, hide the placeholder label

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-09 by the orchestrator session |
| Base | current `HEAD` (FIX-02 `24d3b97` + audit docs) |
| Owner | workhorse session |
| Checker | orchestrator session — commits, does not self-approve |
| Purpose | Close the two items the FIX-02 audit left open |

> This is a small follow-up. Do not expand scope.

## 0. Priority order

1. **ANTI-REGRESSION** — the auth test must keep every existing assertion; the label change must
   touch only `lastSection`.
2. **Playwright** — `e2e/alumni-records.spec.ts` (Former Students UI).
3. **Gates** — the full server suite must reach **0 failed**.
4. **PM2** — restart, health, log scan.
5. **NO GUESSING** — cite `file:line`, test output, or DB rows. `UNKNOWN` is allowed.

## 1. Objective

Two items from [FIX-02-AUDIT.md](FIX-02-AUDIT.md):

1. `auth-enrollpro-restricted.test.ts` has a test-isolation bug: tests 1 and 2 both call
   `createTeacher(EXISTING_ID)`, and the second `prisma.user.create` hits the unique username
   constraint. This is why the full suite is 1 failed / 1184 passed.
2. `registrar/main.ts:1282` returns `enr.section.name` as `lastSection`; for the hidden
   `UNASSIGNED` section Former Students shows the storage label. It should render `—`.

## 2. Acceptance criteria

1. `auth-enrollpro-restricted.test.ts` passes **4/4**, and no assertion is removed, skipped, or
   loosened.
2. The test file is independent of run order and of leftovers from a previous run.
3. Former Students returns `lastSection = "—"` for a learner whose latest enrollment is in the
   placeholder section; real sections return their name unchanged.
4. Full server suite: **0 failed**.
5. No production behavior changes other than the `lastSection` display.

## 3. Non-goals

- Do not change the login route, auth logic, or EnrollPro client.
- Do not change `isStudentAlumni` or any alumni filter.
- Do not touch the placeholder section, prune, sync, or the schema.
- Do not fix the migration history drift.
- Do not push.

## 4. Allowed files (exact)

| File | Change |
|---|---|
| `server/src/__tests__/auth-enrollpro-restricted.test.ts` | make `createTeacher` idempotent |
| `server/src/routes/registrar/main.ts` | `lastSection` uses `sectionDisplayName`; add the import |
| `server/src/__tests__/alumni-dropped-api.test.ts` | add one placeholder case |
| `docs/regression/2026-12-09/fix-02b/*` | evidence |

Any other file = **STOP** and report.

## 5. Invariants

1. Keep every existing assertion in the auth test (restricted 200 + `authMode`, no
   `ENROLLPRO_UNAVAILABLE`, suspended/deactivated path, unlinked 403).
2. Do not delete users or rows to "clean up" outside the test's own `afterAll`.
3. `createTeacher` must return a usable user every call, in any order, on a dirty test DB.
4. Only `lastSection` changes in the alumni payload.
5. No schema change, no sync change, no `.env` edit, no push.

## 6. Steps

### 6.1 Make the auth test idempotent

In `auth-enrollpro-restricted.test.ts`, change `createTeacher` to an upsert on `username`
(update `status` and `password`; create the rest). Keep the bcrypt hash fresh per call.
Do not weaken `afterAll` cleanup.

Verify by running the file twice in a row against `smart_test_db` — both runs must be 4/4.

### 6.2 Hide the placeholder label

In `registrar/main.ts`, import `sectionDisplayName` from `../lib/sectionVisibility` and set:

```ts
lastSection: sectionDisplayName(enr.section),
```

Confirm the enrollment query selects the full `section` relation (it already reads
`enr.section.gradeLevel` / `.program`).

### 6.3 Regression test for the label

In `alumni-dropped-api.test.ts`, follow its existing setup:
create a unique school year + placeholder section (`isPlaceholder: true`) + student +
`TRANSFERRED` enrollment, call the alumni endpoint, assert the row for that LRN has
`lastSection === "—"`. Clean up with its existing pattern.

If the route harness in that file cannot reach the placeholder case, say so and add the smallest
equivalent test; do not skip silently.

## 7. Gates

```powershell
pnpm run typecheck
pnpm -C server run build
pnpm run lint
```

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$testUrl = $u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1'
$env:DATABASE_URL = $testUrl
pnpm -C server test
```

Pass: **0 failed**, 77 skipped or fewer, typecheck 0, lint 0 errors.

```powershell
pnpm exec playwright test e2e/alumni-records.spec.ts
```

## 8. PM2

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 200 --nostream
```

Pass: online, health 200, restarts +1, no new `ERROR` / `Unhandled` / `PrismaClient` lines.

## 9. Evidence

`docs/regression/2026-12-09/fix-02b/`:

- `server-suite.txt` (the 0-failed tail)
- `auth-test.txt` (the file run twice)
- `alumni-test.txt`
- `playwright.txt`
- `pm2-server.log`

## 10. Rollback

`git revert <head_sha>` — test-only plus one display line.

## 11. Output to paste back

```
FIX-02b REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
auth_test: run1 x/4 · run2 x/4
alumni_test: result
full_suite: passed / failed / skipped
typecheck / server_build / lint:
playwright:
pm2: status / health / restarts / new error lines
assertions_removed: none  (or list)
unknowns:
notes:
```

## 12. Stop conditions

- Any existing auth assertion removed or skipped.
- The full suite still has a failure for a different reason.
- A file outside §4 needs changes.
- The alumni payload changes anything except `lastSection`.
