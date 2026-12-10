# FIX-05b audit — Death on SF1 and SF10

| Field | Value |
|---|---|
| Commit | `893b7da` (base `e122f91`) |
| Audited | 2026-12-10 by the orchestrator session |
| Verdict | **GREEN — pushed, with one follow-up (FIX-05b2: Excel SF1 export)** |
| Files | forms route + sf10 lib + API type + SF10 form + 2 tests + e2e |

## Verified

| Check | Method | Result |
|---|---|---|
| SF1 filter | narrow `OR` (ENROLLED + DROPPED with `exitReason` only) | **PASS** |
| SF1 row | payload sample: `DROPPED`, `remarks: ["DRP"]`, exit fields present | **PASS** |
| Ordinary dropout | excluded (route test) | **PASS** |
| SF10 fields | exit year only; later year null | **PASS** |
| SF10 UI | `Deceased (2026-11-20)` replaces the promotion label only when `exitReason` | **PASS** |
| Route tests | 1 SF1 + 2 SF10 | **PASS** |
| Playwright (checker re-run) | 1 passed (intercepted SF1 payload) | **PASS** |
| Full suite (checker re-run) | **1235 passed / 0 failed / 77 skipped** | **PASS** |
| Typecheck / builds / lint | 0 / 0 / 0 errors | **PASS** |
| PM2 | online, health 200, +1 restart, no new errors | **PASS** |
| SF4 | confirmed template-only (`FormType` enum; no route/lib) | **PASS (documented)** |

## The gap the workhorse flagged

`GET /registrar/export/sf1/:sectionId` (the Excel register) still selects
`enrollments: { where: { status: "ENROLLED" } }`. The on-screen SF1 now keeps the deceased learner,
but the exported workbook would omit them. The row mapping already calls `mapRemarksCodes`, so the
fix is the query only. Follow-up: **FIX-05b2**.

## Pre-existing, unrelated

The SF1 route drops rows with an empty `gender` (the gender split uses `Male`/`Female`). Flagged only;
not introduced here.

## Pushed

`893b7da` + this audit + the FIX-05b2 guardrail.
