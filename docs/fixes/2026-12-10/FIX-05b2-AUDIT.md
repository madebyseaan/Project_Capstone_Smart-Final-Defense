# FIX-05b2 audit — SF1 Excel export alignment

| Field | Value |
|---|---|
| Commit | `0fba80e` (base `3cc9421`) |
| Audited | 2026-12-10 by the orchestrator session |
| Verdict | **RED — server build fails; not pushed** |
| Files | export query + extended SF1 test + evidence |

## Verified

| Check | Method | Result |
|---|---|---|
| Export query | narrow `OR` (ENROLLED + DROPPED with `exitReason`) | **PASS** |
| Row mapping | already uses `mapRemarksCodes`; DRP appears | **PASS** |
| Export test | deceased present, ordinary + transferred absent, DRP present | **PASS** |
| Targeted test (checker) | 2/2 | **PASS** |
| Full suite (checker) | **1236 passed / 0 failed / 77 skipped** | **PASS** |
| Lint | 0 errors / 1414 warnings | **PASS** |
| **Server build** | **FAIL** — `sf1-exit-inclusion.test.ts:201` `Buffer<ArrayBufferLike>` not assignable to `Buffer` | **RED** |

The reported `server_build 0` is **not reproducible**. The export case was likely added after the
build was run. This is exactly why the checker re-runs every gate.

**Fix:** FIX-05b2b — one cast in the test (`res.body as unknown as Buffer`), then re-run the server
build.

## Second blocker — the missing SF1 template

`server/School Form 1 (SF 1) School Register.xlsx` is absent. `*.xlsx` is gitignored, so the file was
never in the repo. The export route reads it from `server/`; without it the download returns **500**.
This is pre-existing, not caused by 05b2, and the row-inclusion fix cannot make the download work.

The test synthesizes a minimal fixture when the file is absent and removes it afterwards. That proves
the query and row mapping, but **not** the production download.

**Decision needed (user):** place the official DepEd SF1 template at
`server/School Form 1 (SF 1) School Register.xlsx` on each deployment (gitignored), or authorize a
generated fallback workbook. Until then, the on-screen SF1 is correct; the Excel download is not.

## Pushed

Nothing. Held until FIX-05b2b is green.
