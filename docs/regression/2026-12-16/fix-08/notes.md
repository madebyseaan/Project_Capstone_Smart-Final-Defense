# FIX-08 — AIMS score integrity restore + verification notes

Date: 2026-12-16
Base: `9138517` (working tree at `646083a`)

## Restore

- Applied `parallel-no-bypass.patch` and `atlasSync-adviser.patch`, copied the 5 allowed untracked files
  (`docs/AIMS/AIMS_SCORE_INTEGRITY_AUDIT.md`, `server/src/lib/aimsLedgerState.ts`,
  `aims-ledger-state.test.ts`, `enrollpro-adviser-resolve.test.ts`, `sf9-general-remarks.test.ts`).
- `git status` after restore: 24 modified + 5 restored untracked files.
- `server/src/routes/auth.ts` and `ecosystem.config.cjs` were **not** restored.
- No `DEV_LOGIN_BYPASS` in code or env; `git grep DEV_LOGIN_BYPASS` only matches docs describing the
  removal. `pm2 env 2` contains no `DEV_LOGIN_BYPASS*`.

## The 5 failing tests (aims-sync.test.ts lines 575, 602, 619, 635, 653)

- Symptom: `Unique constraint failed on (studentId, classAssignmentId, term)` when tests
  P4-5 / P7-1 / P7-2 / P7-3 / P7-4 call `prisma.grade.create` for `stId + caId + T1`.
- Root cause: **fixture isolation, not a product duplicate write.** The earlier test
  `"regression: import pads every row to the same column width"` imports `IMP:width` for `stId`,
  which creates `stId`'s T1 grade (plus the existing `st2` grade). Its cleanup deleted only
  `st2`'s grade, leaving `stId`'s T1 grade behind. The next five tests each create a fresh T1 grade
  for `stId`, so they collided on the unique key.
- Fix: cleanup in that test now deletes **all** grades for the test assignment
  (`prisma.grade.deleteMany({ where: { classAssignmentId: caId } })`).
- Result: `aims-sync.test.ts` 70/70 passes; no test skipped, deleted, or weakened.

## Re-import regression (new `server/src/__tests__/aims-import-state.test.ts`)

For each removal path, the test imports an AIMS score, re-fetches `GET /grades/aims-scores`
(derived `importedAt`), removes the score, re-fetches again, re-imports, and asserts:

- path A (remove last WW column): staging `importedAt` survives; GET reports `importedAt: null` +
  `pendingAssessmentCount: 1`; re-import `savedCount = 1`; GET reports `importedAt` set + pending 0;
  ledger contains the score exactly once with `isAims: true` + `assessmentId` + original score.
- path B (delete learner grade row): same sequence; grade row re-created and restored once with
  `isAims` + `assessmentId`.
- path C (clear cell to 0 in place, keeping slot metadata): same sequence; restored in the same
  column (array width unchanged), exactly one item, `isAims` + `assessmentId`, original score.
- bulk clear (`POST /grades/clear-scores` effect: grades deleted, `importedAt` + provenance snapshots
  reset): GET reports `importedAt: null`, re-import restores the score once with provenance.
- over-capacity: 7 staged WW assessments import only 5, report 2 in `overCapacity` and
  `overCapacityAssessmentIds`, never stamp the 2 overflow rows; freeing a column restores the earliest
  missing assessment (`cap5`) while the other 2 remain importable/unstamped.

Two small WIP fixes were needed to make the cap assertions hold:

1. `aimsImport.ts` allocation ignores free slots at/after `MAX_WW_COLUMNS` / `MAX_PT_COLUMNS` and
   clamps the append pointer to the cap (a legacy >cap row can no longer pull scores into an
   invisible column).
2. `GET /grades/aims-scores` computes `overCapacityAssessmentIds` from **all** staged rows in the
   category, then filters to pending ids. Passing only missing rows made 2 overflow rows look like
   they fit under the cap of 5.

## Bundle review by group

- **AIMS**: `aims-sync.test.ts` (70), `aims-import-state.test.ts` (5), `aims-ledger-state.test.ts` (13)
  all pass. QA occupied/fill behavior (P7-1/P7-2) still passes; padding regression passes; cap
  behavior proven (above).
- **SF9 remarks**: `sf9-general-remarks.test.ts` (7) passes. `deriveGeneralRemarks` returns `null`
  when `generalAverage === null` (empty remark → unchanged output); loader falls back to
  `generalAverage >= 75` only when `generalRemarks` is absent. A failing area below 75 marks the
  general row `Failed` even with a passing average.
- **Adviser ownership**: `enrollpro-adviser-resolve.test.ts` (6) passes. EnrollPro resolution keeps
  the existing adviser when an adviser is named but unmapped; departed mapped adviser clears.
  `atlasSync.ts` only writes `adviserId` when `sec.adviserId === null` and logs disagreements without
  overwriting EnrollPro's assignment.
- **Sync guard**: `sync-outage-guard.test.ts` passes (5 new cases). 0 sections or >1/3 orphan
  candidates refuse destructive cleanup; <=1/3 still runs.

## Gates

See `gates.txt` and `server-suite.txt`.

- `pnpm run typecheck` — exit 0
- `pnpm -C server run build` — exit 0
- `pnpm run build` — exit 0
- `pnpm run lint` — exit 0 (0 errors; 1439 pre-existing warnings)
- `pnpm -C server test` against `smart_test_db` — 166 files passed / 14 skipped;
  **1296 tests passed / 77 skipped / 0 failed** (baseline 1256 passed / 77 skipped).

## Playwright

See `playwright.txt`. Ran:
`e2e/grades-alignment.spec.ts`, `e2e/sf1-exit-remark.spec.ts`,
`e2e/advisory-printables.spec.ts`, `e2e/teacher-ux-guard.spec.ts`.
Result: 3 passed, 11 skipped, 0 failed. Skips are data-dependent (teacher has no advisory learners /
no configured teacher+registrar advisory fixtures in this environment); `grades-alignment.spec.ts`
and most `advisory-printables` cases skipped for that reason. `e2e/sf9-exit-remark.spec.ts` named in
the fix doc does not exist in `e2e/`; the existing exit-remark spec is `sf1-exit-remark.spec.ts`.

## PM2

See `pm2-status.txt`.

- Restarted `server`; stable `online`, restart count 1 (the manual restart), health 200
  (`{"status":"ok"}`), no restart loop.
- No `DEV_LOGIN_BYPASS` in `pm2 env 2`.
- Logs after restart contain only external integration failures (ATLAS HTTP 502 / EnrollPro timeout
  fetching `njgrm.buru-degree.ts.net` / `dev-jegs.buru-degree.ts.net`), logged by `[TeacherSync]` /
  `[AtlasYear]`. No errors from AIMS import / ledger code.

## Commit strategy

One commit for the restored WIP bundle + FIX-08 test/evidence. Reason: the WIP cross-cuts a shared
type file (`src/lib/api.ts` carries AIMS response fields, StudentGradeProfile `isAdviser`, and SF9
`generalRemarks`) and teacher-facing pages; splitting into per-group commits could not guarantee
every intermediate commit builds and passes its targeted tests, and §5 permits one commit with the
reason stated.
