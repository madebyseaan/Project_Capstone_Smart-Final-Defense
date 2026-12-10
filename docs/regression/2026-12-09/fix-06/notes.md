# FIX-06 — term edge hardening + a clear SF1 template failure

| Field | Value |
|---|---|
| Date | 2026-12-10 |
| Base | `1abb72f` (FIX-05b2b docs head) |
| Scope | server guards only — no schema, no UI, no form layout |
| Playwright | N/A — no client-visible path changed |

## 1. What changed

| File | Change |
|---|---|
| `server/src/lib/termWriteGuard.ts` | `assertAttendanceDateWritable` — ENDED now has a ceiling (`previousTerm.endDate`); missing ceiling fails closed as `UNVERIFIED` |
| `server/src/lib/aimsScoreSync.ts` | explicit `termIndex` after the live active term is skipped; `skippedFutureTerm` added to both result types and the cycle totals |
| `server/src/routes/registrar/exports.ts` | SF1 export answers `503 SF1_TEMPLATE_MISSING` before `readFile` when the template is absent |
| `server/src/__tests__/term-write-guard.test.ts` | ENDED fixture carries `previousTerm: T3 (2026-01-05 → 2026-04-08)`; +2 cases (after-end deny, missing-ceiling deny) |
| `server/src/__tests__/aims-sync.test.ts` | +3 pure `isFutureExplicitTerm` cases, +1 DB case (active T1: T2 row skipped, T1 row imported) |
| `server/src/__tests__/sf1-exit-inclusion.test.ts` | +1 `503` case (skipped when a real template is installed); the 200 case now synthesizes the fixture itself |

Unchanged, verified by the full suite: ACTIVE-term grade/attendance writes, the
`termIndex: 4` QUARTERS skip, the null-`termIndex` active-term clamp, and every
existing AIMS counter name.

## 2. Case results

### Attendance ceiling (`assertAttendanceDateWritable`)

| Context | Date | Result |
|---|---|---|
| ACTIVE T1 | 2026-09-15 (before T2 start) | allowed |
| ACTIVE T1 | 2026-09-16 (T2 start) | 423 `FUTURE_TERM` |
| ENDED, `previousTerm.endDate = 2026-04-08` | 2026-04-08 | allowed |
| ENDED, same | 2026-03-10 | allowed |
| ENDED, same | 2026-04-09 | 423 `FUTURE_TERM`, message names `2026-04-08` |
| ENDED, `previousTerm: null` | 2026-03-10 | 423 `UNVERIFIED` (fail closed) |

BETWEEN_TERMS / UPCOMING are untouched (they never reach the ENDED branch).

### AIMS future term

`processAimsCourseData(..., { activeTerm: "T1" })` with one `termIndex: 1` row and
one `termIndex: 2` row → `scoresUpserted: 1`, `skippedFutureTerm: 1`; the T2
assessment has **no** `AimsScore` row, the T1 row is stored as `T1`.
`termIndex: null` still date-bins and clamps (P4-6 case green), `termIndex: 4`
still lands in `skippedUnsupportedTerm`.

### SF1 template 503

Template absent: `503` + `{"code":"SF1_TEMPLATE_MISSING","message":"SF1 template
not found at <abs path>School Form 1 (SF 1) School Register.xlsx. Place the DepEd
SF1 workbook in server/."}` — no stack, no secrets. Template present (the spec
synthesizes a minimal stand-in): unchanged `200` download, DRP row + footer
counts still correct.

## 3. Gates

See `gates.txt` and `server-suite.txt` in this folder.

- `pnpm run typecheck` — exit 0
- `pnpm -C server run build` — exit 0
- `pnpm run build` — exit 0
- `pnpm run lint` — exit 0, `0 errors`, 1414 warnings (pre-existing)
- `pnpm -C server test` (isolated `smart_test_db`) — **1243 passed | 77 skipped
  | 0 failed** (161 files passed, 14 skipped)

Baseline was 1236 passed; +7 net new tests (3 attendance, 4 AIMS, 1 SF1 minus 1
replaced attendance case).

## 4. PM2

`pm2 restart server` → `online` (restart #9) → `GET /api/health` 200
(`{"status":"ok",...}`) → last 200 log lines: 403 non-empty, 2 error-pattern
lines, **0 after the restart** (both are the earlier AIMS-offline warnings at
`2026-12-10T05:32:57Z`). See `pm2-status.txt`.

## 5. Unknowns / deviations

1. **"route's response summary"** (task §6.2): `skippedFutureTerm` is on
   `AimsSyncResult`, so it is present in `lastSyncResult.aims` /
   `getLastUnifiedSyncResult()`. Two hand-picked summaries build their own
   subset — the SSE `SYNC_COMPLETE` payload (`server/src/lib/syncCoordinator.ts`)
   and the single-course sync route (`server/src/routes/grades-sub/aims.ts`) —
   and both files are outside the allowed list, so they were left untouched
   rather than exceed scope. Extending either is a one-line additive change if
   the checker wants it.
2. ENDED semantics are "date after the final term end is locked"; the final
   term's end date itself stays writable (the scheduler locks the term, the
   guard is a date ceiling only).
3. No fallback SF1 workbook is generated (non-goal), so environments without
   the DepEd file see 503 on export instead of a malformed form.

## 6. Rollback

`git revert <head_sha>` — no schema, no data.

## 7. Report

```
FIX-06 REPORT
base_sha: 1abb72f
head_sha: (this commit)
files_changed: 6 source/test files + docs/regression/2026-12-09/fix-06/*
allowed_files_only: yes
attendance_ended: ENDED@<=T3 end allowed (2026-04-08, 2026-03-10); ENDED@2026-04-09 -> 423 FUTURE_TERM; ENDED@no previousTerm -> 423 UNVERIFIED; ACTIVE/UPCOMING/BETWEEN_TERMS unchanged
aims_future_term: active T1 -> skippedFutureTerm=1, scoresUpserted=1, no grade row for the T2 assessment; T1 row stored T1
sf1_503: 503 {"code":"SF1_TEMPLATE_MISSING","message":"SF1 template not found at ...server/School Form 1 (SF 1) School Register.xlsx. Place the DepEd SF1 workbook in server/."}; present template still 200
gates: typecheck 0 / server_build 0 / root_build 0 / lint 0 errors (1414 warnings) / server_suite 1243 passed, 77 skipped, 0 failed
playwright: N/A - server-side guards only, no UI or client-visible flow changed
pm2: online (restart #9) / health 200 / 0 new error lines after restart
unknowns: skippedFutureTerm not surfaced by the two hand-picked summaries outside the allowed file list (syncCoordinator SSE payload, grades-sub/aims.ts single-course route)
notes: ENDED ceiling uses previousTerm.endDate from the active-term contract; equal-to-end date stays writable; no fallback SF1 workbook
```
