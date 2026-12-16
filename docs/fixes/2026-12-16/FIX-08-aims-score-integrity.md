# FIX-08 — AIMS score integrity (restore WIP, fix the 5 tests, verify re-import)

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-16 by the orchestrator session |
| Base | `9138517` (main after FIX-07a + audit) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Source | `docs/AIMS/AIMS_SCORE_INTEGRITY_AUDIT.md` (restored below) |

> The Dec-12 AIMS work was never finished: 26 files were uncommitted and 5 tests failed. It was
> backed up, cleaned of a temporary auth bypass, and removed from the tree. This session restores
> **only the clean part**, fixes the failing tests, proves the reported bug is fixed, and commits.
>
> **Never restore `server/src/routes/auth.ts` or `ecosystem.config.cjs` from any backup, and never add
> `DEV_LOGIN_BYPASS_*` back.** Those contained a hardcoded demo login bypass and were deliberately
> removed (see `docs/fixes/2026-12-12/FIX-07a-AUDIT.md`).

## 0. Priority order

1. **ANTI-REGRESSION** — final grades, ledger columns, and manual scores must be unchanged by the import fix.
2. **Playwright** — AIMS/ledger/SF9 specs (list in §7).
3. **Gates** — full server suite **0 failed** (currently 5 failed from this WIP).
4. **PM2** — restart, health, logs.
5. **NO GUESSING** — the restore is exact; every diagnosis cites the failing test or code.

## 1. Restore the clean WIP (exact)

```powershell
$b = 'C:\Users\Sean\AppData\Local\Temp\opencode\wip-backup-2026-12-16'
git apply "$b\parallel-no-bypass.patch"
git apply "$b\atlasSync-adviser.patch"

# 5 untracked files:
New-Item -ItemType Directory -Force docs/AIMS | Out-Null
Copy-Item "$b\untracked\docs\AIMS\AIMS_SCORE_INTEGRITY_AUDIT.md" docs/AIMS/ -Force
Copy-Item "$b\untracked\server\src\lib\aimsLedgerState.ts" server/src/lib/ -Force
Copy-Item "$b\untracked\server\src\__tests__\aims-ledger-state.test.ts" server/src/__tests__/ -Force
Copy-Item "$b\untracked\server\src\__tests__\enrollpro-adviser-resolve.test.ts" server/src/__tests__/ -Force
Copy-Item "$b\untracked\server\src\__tests__\sf9-general-remarks.test.ts" server/src/__tests__/ -Force
```

Do **not** copy `retired-reason.test.ts`, `teacher-departures-retired.spec.ts`, `2026-12-12\fix-07a\*`
— those are already committed in `e686e1c`.

Verify after restore:

```powershell
git status --short   # 23 modified + 6 untracked (5 above + this docs folder)
git grep -n "DEV_LOGIN_BYPASS" ; # must be empty
```

## 2. What the WIP contains (23 files)

| Group | Files | What it does |
|---|---|---|
| **AIMS score integrity** (the main fix) | `aimsImport.ts`, `aimsLedgerState.ts` (new), `routes/grades-sub/aims.ts`, `classes.ts`, `dashboard.ts`, AIMS UI components, `classRecordActions.ts`, tests | Re-import after removal; column padding/caps; QA/TA handling; staging state |
| **SF9 general remarks** | `sf9Composer.ts`, `SF9Form.tsx`, `sf9-general-remarks.test.ts` | General remarks on SF9 |
| **Adviser ownership** | `atlasSync.ts` (adviser hunk), `enrollproSync.ts`, `useHasAdvisory.ts`, teacher pages, `api.ts`, `enrollpro-adviser-resolve.test.ts` | ATLAS only fills an advisory gap; disagreements keep EnrollPro's adviser and log |
| **Sync guard** | `syncGuard.ts`, `sync-outage-guard.test.ts` | Skip orphan-section cleanup when candidates exceed one third of the year |

## 3. The reported bug (must be proven fixed)

`docs/AIMS/AIMS_SCORE_INTEGRITY_AUDIT.md` §1:

> Imported AIMS scores, removed them, then re-fetching/importing does not bring them back.

Three removal paths leave `AimsScore.importedAt` stamped while the ledger item is gone:

| Path | Action | Code |
|---|---|---|
| A | remove the last WW/PT column | `classRecordActions.ts` `executeRemoveTask` |
| B | delete a learner's grade row | `DELETE /grade/:gradeId` (`routes/grades-sub/classes.ts`) |
| C | clear a single cell to blank/0 | `POST /grade/batch` |
| — | clear-scores bulk | resets the stamp (already worked) |

Fix direction (already in the WIP, verify it): the import decision must be based on the **ledger**,
not only the `importedAt` stamp; removing a ledger item must allow re-import; padding must keep
rows class-wide so column removal is not positional-different per learner.

**Required new regression test** (in `aims-sync.test.ts` or a new file): import an AIMS score, then
for **each** of path A, B, C (and the bulk clear) re-fetch/re-import and assert the score returns
once (no duplicate), with the ledger item carrying `isAims` + `assessmentId`.

## 4. The 5 failing tests — diagnose, do not paper over

Reproduced on the restored tree:

```
aims-sync.test.ts — P4-5, P7-1, P7-2, P7-3, P7-4
Unique constraint failed on (studentId, classAssignmentId, term)
at aims-sync.test.ts:575, :602, :619, :635, :653
```

Read those tests and the `Grade` creation they do. Determine whether:
- the test fixture creates a grade that already exists (from a prior test or the import itself), or
- the import writes a duplicate grade.

Fix the **root cause**. Never delete/skip a test to pass, and never weaken an assertion.
If a test needs isolation, use a unique student/class/term or clean up in `beforeEach`/`afterAll`.
If the product writes duplicates, fix `aimsImport.ts`.

## 5. Review the bundle before commit

The 23 files are more than one feature. Check each group behaves and has evidence:

- **AIMS** — run the import tests; verify column caps, QA handling, over-capacity behavior.
- **SF9 remarks** — `sf9-general-remarks.test.ts`; confirm the SF9 payload/output does not change
  for an empty remark.
- **Adviser** — `enrollpro-adviser-resolve.test.ts`; confirm ATLAS only fills `adviserId === null`,
  logs disagreements, does not overwrite EnrollPro's adviser.
- **Sync guard** — `sync-outage-guard.test.ts`; confirm 0 sections / >1/3 candidates refuse cleanup.

Commit strategy: split into **separate commits by group** only if each intermediate commit builds and
passes targeted tests; otherwise one commit is acceptable, but say why in the report.

## 6. Allowed files

- The 23 restored files + the 5 untracked files listed in §1.
- `server/src/__tests__/*` for the test fixes/regression test; `e2e/*` only if a spec is needed.
- `docs/regression/2026-12-16/fix-08/*` evidence.
- **Forbidden:** `server/src/routes/auth.ts`, `ecosystem.config.cjs`, anything with
  `DEV_LOGIN_BYPASS`, any schema/migration change unless proven necessary (stop and ask first).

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
pnpm -C server test        # must be 0 failed (baseline 1256 passed / 77 skipped)
```

Playwright (pick the relevant ones; run all that touch AIMS/ledger/SF9):

```powershell
pnpm exec playwright test e2e/grades-alignment.spec.ts e2e/sf9-exit-remark.spec.ts
# plus any AIMS/ledger spec that exists in e2e/
```

## 8. PM2

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 200 --nostream
```

Pass: online, health 200, no restart loop, no new error lines (external AIMS/ATLAS timeouts are
warnings, say so explicitly). Confirm `pm2 env` still has **no** `DEV_LOGIN_BYPASS`.

## 9. Evidence

`docs/regression/2026-12-16/fix-08/`: `gates.txt`, `server-suite.txt`, `playwright.txt`,
`pm2-status.txt`, `notes.md` (diagnosis of the 5 tests, the re-import regression result, commit
split).

## 10. Rollback

`git revert <sha>` per commit — no schema change expected.

## 11. Output to paste back

```
FIX-08 REPORT
base_sha:
head_sha(s):
commits: (split or one + why)
restore: applied cleanly / bypass refs absent
five failed tests: root cause / fix / result
re-import regression: path A / B / C / bulk clear results
sf9 / adviser / sync guard: checks
gates: typecheck / server_build / root_build / lint / server_suite
playwright: specs / result
pm2: status / health / new error lines / no bypass
unknowns:
notes:
pushed: yes/no
```

## 12. Stop conditions

- Any `DEV_LOGIN_BYPASS` code or env returns.
- A failing test is skipped/deleted/weakened instead of fixed.
- The re-import symptom is not reproduced as fixed by a test.
- A schema change is needed → stop and report.
- Any gate red.
