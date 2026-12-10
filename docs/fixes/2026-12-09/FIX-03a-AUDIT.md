# FIX-03a audit — Term context read model

| Field | Value |
|---|---|
| Commit | `2a7d5cf` (base `751820b`) |
| Audited | 2026-12-10 by the orchestrator session |
| Verdict | **GREEN — pushed** |
| Files | 6 code files + 1 test + evidence; all inside §4 |

## Verified

| Check | Method | Result |
|---|---|---|
| Full `active-term` type | Diff: `activeTerm: string \| null`, `termState`, `currentDate`, `currentDateTime`, `timeSource`, `upcomingTerm`, `previousTerm` | **PASS** |
| No T1 fabrication | `termContext.ts` has no `"T1"` default; `unknownContext()` returns null | **PASS** |
| Cache key + TTL | One entry tagged with `schoolYearId`, 60 s; mismatch bypasses | **PASS** |
| Failure path | Returns same-year cache as `stale: true`, else `UNKNOWN`; never throws | **PASS** |
| `resolveCurrentTerm` unchanged | Code read: live T1–T3, DB fallback, demo unchanged; full suite green | **PASS** |
| Additive response fields | Dashboard + admin settings add `termState`, `currentDate`, `timeSource`, `upcomingTerm`; `currentTerm` kept | **PASS** |
| Tests | 10 new cases; full suite re-run by checker | **1196 passed / 0 failed / 77 skipped** |
| Live payload | `ACTIVE` / `T1` / `2026-06-10` / `MOCKED` (host date 2026-12-10) | **PASS** |
| PM2 | online, restarts +1, health 200, no new error lines | **PASS** |
| Playwright | N/A with reason (no UI file changed; fields additive and unconsumed) | **PASS** |

## Notes for FIX-03b

1. A fresh 60 s cache hit is labelled `source: "cached"` with `stale: false`. The write gate must
   key on `stale`, not on `source === "live"`.
2. On failure with no expected year id, the module may return the last cached year as stale.
   Writes must verify the context's school year against SMART's active year.
3. `normalizeTermState` does not uppercase; EnrollPro sends uppercase. Harmless today, but do not
   depend on lenient input in the gate.
4. `resolveCurrentTerm()` still falls back to the DB (and `T1`), so it must not be used as the
   authority for a write. The gate uses `getTermContext()` directly.

## Pushed

`2a7d5cf` + this audit.
