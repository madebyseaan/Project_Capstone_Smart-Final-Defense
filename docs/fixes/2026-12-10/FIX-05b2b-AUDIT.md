# FIX-05b2b audit — ExcelJS buffer type

| Field | Value |
|---|---|
| Commit | `856e80b` (base `3a323ec`) |
| Audited | 2026-12-10 by the orchestrator session |
| Verdict | **GREEN — FIX-05b2 is now pushable** |
| Files | the export test only + evidence |

## Verified

| Check | Method | Result |
|---|---|---|
| Fix is exact | `Parameters<typeof workbook.xlsx.load>[0]` instead of a global `Buffer` cast | **PASS** |
| No `any` | Code read | **PASS** |
| Server build (checker) | `pnpm -C server run build` | **0** |
| Typecheck (checker) | `pnpm run typecheck` | **0** |
| Targeted test (checker) | `sf1-exit-inclusion.test.ts` | **2/2** |
| Lint | 0 errors / 1414 warnings | **PASS** |
| Runtime change | none — type-only | **N/A** |
| Full suite | not re-run: type-only change; 1236/0/77 at `0fba80e` | **N/A with reason** |
| Playwright / PM2 | N/A — no runtime change | **N/A with reason** |

## Context

ExcelJS declares a local `interface Buffer extends ArrayBuffer`, so neither `as Buffer` nor
`as unknown as Buffer` satisfies it. Targeting the method's own parameter type is the correct,
narrow fix.

## Still open — the SF1 template

The query and row mapping are correct, but the Excel download still returns `503` (after FIX-06) or
`500` (today) without `server/School Form 1 (SF 1) School Register.xlsx`. That is a deployment asset,
not code. The on-screen SF1 is correct.

## Pushed with FIX-05b2

`0fba80e` (05b2) + the audits + FIX-06 guardrail + `856e80b` + this audit.
