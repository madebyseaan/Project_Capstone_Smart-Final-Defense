# FIX-03b — Term write gate notes

Date: 2026-12-10 (session), executed 2026-12-10 11:00–11:20 +08:00
Base: `c754e23` (FIX-03a audit + FIX-03b guardrail)

## What landed

- `server/src/lib/termWriteGuard.ts` — **new** guard (`assertTermWriteAction`,
  `assertTermStarted`, `assertAttendanceDateWritable`, `sendTermWriteDenial`).
- `server/src/routes/grades-sub/classes.ts` — gate on all four write handlers:
  `POST /grade`, `POST /grade/batch`, `DELETE /grade/:gradeId`, `POST /clear-scores`.
- `server/src/routes/grades-sub/aims.ts` — gate inside `resolveAimsWriteContext`
  (covers `/aims-import` and `/aims-resync`) and in `POST /aims-sync`; link/unlink
  stay ungated per invariant 7.
- `server/src/routes/grades-sub/ecr.ts` — gate on non-dry-run `/ecr-import`.
- `server/src/routes/attendance.ts` — date gate on `/bulk` and `/clear`.
- `server/src/routes/registrar/termFinalization.ts` — `assertTermStarted` on
  finalize and unfinalize; the overview GET is unchanged.
- `server/src/__tests__/term-write-guard.test.ts` — **new**, 20 cases.

No grade math, lock precedence, finalization internals, scheduler, EOSY,
`termContext.ts`, schema, `.env`, or UI changed.

## Denial matrix (all covered by `term-write-guard.test.ts`)

| Context | Request | Result |
|---|---|---|
| ACTIVE T1 | T1 | allowed |
| ACTIVE T1 | T2 | 423 `TERM_NOT_ACTIVE` / `FUTURE_TERM` |
| ACTIVE T1, `stale: true` | T1 | `UNVERIFIED` |
| UPCOMING (T1 starts 2026-06-03) | T1 | `NO_ACTIVE_TERM`, message names 2026-06-03 |
| BETWEEN_TERMS | T1 | `NO_ACTIVE_TERM` |
| ENDED | T3 | `NO_ACTIVE_TERM` |
| UNSCHEDULED | T1 | `UNVERIFIED` |
| UNKNOWN | T1 | `UNVERIFIED` |
| ACTIVE, `termFormat: QUARTERS` | T1 | `UNSUPPORTED_FORMAT` |
| ACTIVE T1, SMART active year 2027-2028 | T1 | `YEAR_MISMATCH` |
| finalize ACTIVE T2 | T1 | allowed |
| finalize ACTIVE T2 | T3 | 423 `TERM_NOT_STARTED` |
| finalize ENDED | T3 | allowed |
| finalize UPCOMING | T1 | 423 `TERM_NOT_STARTED` |
| attendance ACTIVE T1, upcoming T2 start 2026-09-16 | 2026-09-15 | allowed |
| attendance same | 2026-09-16 | `FUTURE_TERM` |
| attendance ENDED | past date | allowed |

Route-level proofs (same file):
- `POST /api/grades/grade` → **423** while the context is UPCOMING;
- `POST /api/attendance/bulk` → **423** for 2026-09-16 (upcoming T2);
- `POST /api/registrar/term-finalization/finalize` → **423** for T3 while ACTIVE T1.

Order inside the guard: unverified/stale → format → state (UPCOMING /
BETWEEN_TERMS / ENDED) → school-year label → `activeTerm` null → future term.
Everything runs before the downstream `resolveCurrentTerm()` comparison, so an
approved `GradeEditRequest` cannot bypass it. Past terms still flow into the
existing comparison and edit-request bypass unchanged.

## Existing tests updated (only fixtures for the new gate)

Each got the same hermetic `ACTIVE T1` `getTermContext` mock whose
`schoolYearLabel` reads the fixture's active year:

1. `server/src/__tests__/term-finalization-guard.test.ts`
2. `server/src/__tests__/term-finalization.test.ts`
3. `server/src/__tests__/aims-cover-import.test.ts`

No other existing test needed a change.

## Demo mode (documented exception)

`termContext` builds DEMO contexts with `source: "db"` and `termFormat: null`
(SMART-owned schedule). The guard treats `source === "db"` as 3-term and skips
only the format check, so DEMO_TERM_MODE writes keep working. The state/order
and year checks still apply. `DEMO_TERM_MODE=false` in `ecosystem.config.cjs`,
so production behavior is unchanged.

## Live verification (read-only except the allowed proofs)

Live `/active-term` (`active-term.json`): schoolYearId 5, 2026-2027, TRIMESTER,
`termState: ACTIVE`, `activeTerm: T1`, `currentDate: 2026-06-11`,
`timeSource: MOCKED` (Time Machine).

Allowed proofs against the restarted server (no rows written):
1. `POST /api/registrar/term-finalization/finalize` with a nonexistent section →
   **404 `SECTION_NOT_FOUND`** — the gate passed and the request reached the lib.
   (A gate denial would have been 423.)
2. `POST /api/grades/ecr-import/<real class assignment>` with a dummy workbook and
   `dryRun=false` → **400** `Could not find sheet for T1...` — the grade gate
   passed before parsing; no grade was written.

Denied proof: route tests above return 423; the live term is ACTIVE, so the live
server was not faked into an UPCOMING state.

## Playwright

`pnpm exec playwright test e2e/grades-alignment.spec.ts e2e/term-finalization-guard.spec.ts`
→ 2 passed, 2 skipped, **1 failed**. Raw output: `playwright.txt`.

- `finalized class shows a read-only banner...` fails at `stub should mark grade
  rows` (`marked === 0`). Direct API check of the same class record
  (`cmxcwf3e5000lsove0tkjolcq?term=T1`) returns **11 students and 0 grade rows**,
  so the stub has nothing to mark. `GET /api/grades/class-record/...` is not
  touched by this fix (no write gate on a read), so this is a **pre-existing
  fixture/data gap**, not a gate regression.
- `draft class remains editable` skips for the same reason (its own
  `marked === 0` skip).
- `grades-alignment` skips: "Teacher has no advisory learners" in this
  environment.
- The two registrar correction-window tests pass.

## PM2

`pm2 restart server` → online, restart counter `↺ 1` (+1 for this restart),
`GET /api/health` → 200
`{"status":"ok"}`. Last 200 log lines contain only the pre-existing ATLAS 502 /
"ATLAS unreachable" errors (timestamped 18:46 on 2026-12-09 and 03:04 before the
restart); no new FIX-03b error lines. Raw log: `pm2-server.log`.

## Unknowns

- Playwright's finalized-class test cannot pass without grade rows in the live
  dev fixture; not fixable inside this fix's allowed files.
- ATLAS is unreachable (HTTP 502); unrelated to this change.
