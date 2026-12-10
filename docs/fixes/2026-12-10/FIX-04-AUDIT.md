# FIX-04 audit — On-leave personnel details

| Field | Value |
|---|---|
| Commit | `bfcae1c` (base `1fb6995`) |
| Audited | 2026-12-10 by the orchestrator session |
| Verdict | **GREEN — pushed** |
| Files | 3 server/client + 1 UI + 2 tests + evidence |

## Verified

| Check | Method | Result |
|---|---|---|
| Types + normalizer | `serviceRemarks`, `serviceEvidencePaths`, `serviceStatusChangedAt` added and copied | **PASS** |
| Merge precedence | `applyFacultyServiceFields` keeps existing when the row omits; evidence defaults to `[]` | **PASS** |
| Admin route | `includeInactive: true`; 6 service fields in `enrollpro` | **PASS** |
| API type | additive nullable fields | **PASS** |
| UI | only `ON_LEAVE`; date prefix (no `new Date`), basenames only, semantic tokens | **PASS** |
| Unit tests | 7 cases incl. open-ended, empty evidence, no departure | **PASS** |
| Playwright (checker re-run) | 1 passed | **PASS** |
| Full suite (checker re-run) | **1223 passed / 0 failed / 77 skipped** | **PASS** |
| Typecheck / builds / lint | 0 / 0 / 0 errors (1414 warnings, +1 test-only) | **PASS** |
| Live feed | 2 `ON_LEAVE` rows: one dated window, one open-ended; evidence `[]`; `isActive: true` | **PASS** |
| PM2 | online, health ok, no new error lines | **PASS** |

## Notes

- The live feed sends ISO midnight (`2026-12-10T00:00:00.000Z`), not the contract's `YYYY-MM-DD`.
  The UI takes the date prefix, so the Manila calendar date is preserved. Correct.
- Two `ON_LEAVE` rows exist now (ATLAS created a second leave today). The UI handles both shapes
  (dated and open-ended).
- Evidence arrays are empty live; the document count is exercised by the Playwright fixture only.
- `includeInactive: true` also merges separated personnel. The route only enriches users that match;
  it does not add accounts. Pre-existing matching rules are unchanged.

## Pushed

`bfcae1c` + this audit.
