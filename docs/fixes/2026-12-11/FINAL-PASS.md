# FINAL PASS — verification and evidence freeze

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | current `main` HEAD (must include `db4e925`) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | **verification only** — no product changes |

> This is the last session before Monday. Its job is to prove the system is green and freeze the
> evidence. If anything fails, **stop and report**; do not fix it here.

## 0. Priority order

1. **ANTI-REGRESSION** — a red gate stops the freeze; no exceptions.
2. **Playwright** — full suite, not targeted.
3. **Gates** — `pnpm run verify` is the single command.
4. **PM2** — server + client logs, health, restart count.
5. **NO GUESSING** — every number in the summary comes from a command in this document.

## 1. Preconditions

- Working tree clean; `git rev-parse HEAD` recorded.
- Dev stack running (`pm2 status` shows `server` and `client` online).
- Test DB URL derived inline (never edit `.env`).

## 2. Step 1 — full verify

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm run verify 2>&1 | Tee-Object -FilePath docs/regression/2026-12-09/final/verify.txt
```

`verify` = typecheck · root build · PWA check · server build · lint · full server suite.
Pass: every step exit 0; server suite **0 failed**.

## 3. Step 2 — full Playwright

```powershell
pnpm exec playwright test 2>&1 | Tee-Object -FilePath docs/regression/2026-12-09/final/playwright.txt
```

Pass: **0 failed**. Skips are allowed only with a data reason (e.g. no grade rows in the dev class).
Record the pass/skip/fail counts and every skip reason.

Known data-dependent specs: `term-finalization-guard` (0 grade rows → honest skips). A new failure is
a stop condition.

After the run, confirm no test fixture was left behind:

```powershell
Test-Path "server\School Form 1 (SF 1) School Register.xlsx"   # must be False (unless the real template is supplied)
```

## 4. Step 3 — PM2 + health

```powershell
pm2 status | Tee-Object -FilePath docs/regression/2026-12-09/final/pm2-status.txt
pm2 logs server --lines 300 --nostream | Tee-Object -Append -FilePath docs/regression/2026-12-09/final/pm2-status.txt
pm2 logs client --lines 100 --nostream | Tee-Object -Append -FilePath docs/regression/2026-12-09/final/pm2-status.txt
Invoke-RestMethod http://localhost:5003/api/health | ConvertTo-Json | Tee-Object -FilePath docs/regression/2026-12-09/final/health.json
```

Pass: both processes online, health `ok`, no restart loop, no new `ERROR` / `Unhandled` /
`PrismaClient` lines. Stale proxy errors from earlier restarts are allowed only if timestamped before
the start of this pass — say so.

## 5. Step 4 — data checks

```powershell
pnpm -C server run data:check 2>&1 | Tee-Object -FilePath docs/regression/2026-12-09/final/data-check.txt
```

Read-only DB spot checks (script or Prisma query; write the output to `counts.md`):

| Check | Expected |
|---|---|
| Sections with a blank name | 0 |
| Placeholder sections in 2026-2027 | 1 (`UNASSIGNED` / GRADE_8), 1 enrollment |
| Enrollments 2026-2027 | 123 = 122 ENROLLED + 1 TRANSFERRED |
| `Enrollment.exitReason` not null | 0 (no real death recorded in dev) |
| Duplicate 2026-2027 enrollments per student | 0 |
| Active-school-year label | 2026-2027 |

## 6. Step 5 — acceptance spot checks (tests, not live writes)

Run the fix-specific files once and record the counts:

```powershell
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm -C server exec vitest run `
  src/__tests__/enrollpro-placeholder-section.test.ts `
  src/__tests__/term-write-guard.test.ts `
  src/__tests__/enrollpro-faculty-leave.test.ts `
  src/__tests__/enrollment-exit-reason.test.ts `
  src/__tests__/sf1-exit-inclusion.test.ts `
  src/__tests__/sf10-exit-record.test.ts
```

Pass: 0 failed.

## 7. Step 6 — summary

Write `docs/regression/2026-12-09/final/summary.md`:

- HEAD commit + date.
- Verify result (each step).
- Playwright counts + skip reasons.
- PM2/health result.
- The data table from Step 4.
- Known limitations (copy, do not soften):
  1. SF1 **Excel** download needs the DepEd template at
     `server/School Form 1 (SF 1) School Register.xlsx`; returns 503 until it is placed.
     The on-screen SF1 is correct.
  2. Between terms, grade writes are denied (contract-correct; no grace window).
  3. `sf4` is template-only; SMART generates no SF4.
  4. `skippedFutureTerm` is not surfaced in the SSE summary or the single-course AIMS response.
  5. The migration history has pre-existing drift; new migrations use hand-written SQL + `deploy`.

Also write `docs/FINAL_STATUS_2026-12-11.md`: a one-page status for the defense — what changed,
which contracts are implemented, the commit list, the gates, and the limitations above.

## 8. Step 7 — commit + push

```powershell
git add docs/regression/2026-12-09/final docs/FINAL_STATUS_2026-12-11.md
git commit -m "docs: final verification evidence and status"
git push origin main
```

## 9. Allowed files

Only `docs/regression/2026-12-09/final/*` and `docs/FINAL_STATUS_2026-12-11.md`.

Any product/source/test change = **STOP** and report.

## 10. Stop conditions

- Any verify step fails.
- Any Playwright failure.
- PM2 restart loop or health not 200.
- A data check differs from the table.
- A test fixture is left behind.
- A source file would need a change.

## 11. Output to paste back

```
FINAL PASS REPORT
head_sha:
verify: typecheck / build / pwa / server_build / lint / server_suite
playwright: passed / skipped / failed (reasons)
pm2: server / client / health / restarts / new error lines
data: blank_sections / placeholder / enrollments / exit_rows / duplicates / active_year
spot_tests: passed / failed
fixture_left_behind: yes/no
summary_written: yes/no
status_doc_written: yes/no
pushed: yes/no (sha)
unknowns:
notes:
```
