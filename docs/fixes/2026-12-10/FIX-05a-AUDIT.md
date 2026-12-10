# FIX-05a audit — Record a death (reason, not status)

| Field | Value |
|---|---|
| Commit | `da1a2bd` (base `bf44d3a`) |
| Audited | 2026-12-10 by the orchestrator session |
| Verdict | **GREEN — pushed** |
| Files | schema + migration + route + schema + API + drawer + overview + types + 2 tests |

## Verified

| Check | Method | Result |
|---|---|---|
| Enum unchanged | `EnrollmentStatus` still `ENROLLED / DROPPED / TRANSFERRED` | **PASS** |
| Migration | `exitReason TEXT`, `exitEffectiveDate DATE`; applied to both DBs (`information_schema`) | **PASS** |
| Row counts | smart_db 429 before → 429 after; 0 exit rows | **PASS** |
| Validation | both fields together; `DECEASED` only; real calendar date (Feb 30 rejected) | **PASS** |
| Coupling | reason only with `DROPPED` → else `400 EXIT_REASON_REQUIRES_DROPPED` | **PASS** |
| No reopen | existing exit + ENROLLED/TRANSFERRED → `409 EXIT_RECORDED` | **PASS** |
| Normal drop/transfer | unchanged when no exit fields | **PASS** |
| Audit | exit reason + effective date in details | **PASS** |
| Payloads | records list + alumni include both fields | **PASS** |
| UI | dialog, Manila-today default, date-only formatting, drawer refresh | **PASS** |
| Route tests | 9 cases | **PASS** |
| Playwright (checker re-run) | 1 passed; PUT body intercepted, no real write | **PASS** |
| Full suite (checker re-run) | **1232 passed / 0 failed / 77 skipped** | **PASS** |
| Typecheck / builds / lint | 0 / 0 / 0 errors | **PASS** |
| PM2 | online, health 200, +1 restart, no new error lines | **PASS** |

## Notes

- `docs/regression/2026-12-09/fix-05a/pm2-server.log` exists locally but is gitignored by `*.log`;
  `pm2-status.txt` is committed. Evidence is usable, but the log is not in the repo.
- The drawer patches its own view after the write; the parent student list refreshes on the next
  fetch, not immediately. Acceptable for this fix.
- A recorded exit is intentionally not reversible through this route. A correction path is a later
  decision.

## Pushed

`da1a2bd` + this audit.
