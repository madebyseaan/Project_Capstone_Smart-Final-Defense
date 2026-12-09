# FIX-02 audit — Unassigned learners

| Field | Value |
|---|---|
| Commit under review | `24d3b97` (base `0536d51`) |
| Audited | 2026-12-09 by the orchestrator session |
| Verdict | **ACCEPTED — merge blocked until FIX-02b** (red suite, pre-existing test bug) |
| Checker method | Re-ran gates, re-queried `smart_db` and `smart_test_db`, read the diff, replayed the failing test |

## Acceptance criteria

| # | Criterion | Check | Result |
|---|---|---|---|
| 1 | Learner `202500000011` has a 2026-2027 `TRANSFERRED` enrollment in `UNASSIGNED`/`GRADE_8` | DB query | **PASS** |
| 2 | No blank-name sections | DB: 0 (all years) | **PASS** |
| 3 | Placeholder flags | `isPlaceholder=true`, `adviserId=null`, `enrollproSectionId=null`, 0 class assignments, 0 schedule entries | **PASS** |
| 4 | Hidden from pickers/lists | 8 route sites carry `isPlaceholder: false`; code read | **PASS** |
| 5 | Survives prune | 5 live cycles (same id) + `prune-placeholder.test.ts` | **PASS** |
| 6 | Idempotent | 0 duplicate students; repeated log lines reuse the same section | **PASS** |
| 7 | Sectioned learners unchanged | per-section counts identical to baseline (11/10/11/10/11/10/11/9/10/9/9/11) | **PASS** |
| 8 | SF9/SF10 render `—` | `sectionDisplayName` used at SF10:241,295 and SF9:539,731; U+2014 confirmed by code point | **PASS** |

## Gates (re-run by the checker)

| Gate | Result |
|---|---|
| `typecheck` | 0 errors |
| `server build` | 0 |
| root build | 0 |
| `lint` | 0 errors / 1411 warnings (= baseline) |
| FIX-02 focused tests | 28/28 passed |
| Playwright `alumni-records` | 1 passed (23.9s) |
| **Full server suite** | **1 failed / 1184 passed / 77 skipped — RED** |
| `data:check` | OK (workhorse) |
| PM2 | online, restarts 0→1, health 200, no new error lines |
| Live DB | 1 placeholder, 123 enrollments (122 + 1), 0 blanks, 0 duplicates |

### The red gate

Reproduced independently:

```
FAIL auth-enrollpro-restricted.test.ts:115
Unique constraint failed on the fields: (`username`)
```

Cause: tests 1 and 2 both call `createTeacher(EXISTING_ID)` with the same fixed username
(`EPR-EXISTING-<Date.now()>`). The second `prisma.user.create` collides. Introduced by commit
`2d4405e` (auth test), **not** by FIX-02. The test has never passed as written.

Because the gate rule is "no merge with a red gate", `24d3b97` is **not pushed** yet.

## Deviations from the MD (accepted)

1. **`enrollpro-sectionless-hold.test.ts` updated** (outside §5). Required because the helper
   signature changed. Test-only, assertions preserved. Accepted.
2. **`enrollproSync.ts` step-9 orphan cleanup** now selects `isPlaceholder: false`. Necessary:
   otherwise the same cycle deletes the placeholder and cascades the enrollment. Accepted as
   within-file hardening.
3. **Hand-written migration + `migrate deploy`** instead of `migrate dev --create-only`. `migrate dev`
   was blocked by pre-existing history drift and offered a schema reset; refusing was correct.
   The SQL is one additive column, applied to both DBs. Accepted; drift note kept.

## Known limitations (no action in FIX-02)

- `GRADUATED` sectionless rows route to the placeholder but keep the existing
  `GRADUATED → ENROLLED` mapping, so they would not appear as alumni unless a promotion status is
  set. No such row exists in the live feed today.
- The EOSY section picker and year-backup export fallback were not exercised live (EnrollPro was
  reachable); both are code-verified.
- Browser-level picker check was not run; exclusion is API-verified.

## What FIX-02b must close

1. The auth test isolation bug (gate blocker).
2. `lastSection` in Former Students still prints `UNASSIGNED` (`registrar/main.ts:1282`); hidden
   storage should read `—`, like SF9/SF10.

After FIX-02b is green, `24d3b97` + the FIX-02b commit are pushed together.
