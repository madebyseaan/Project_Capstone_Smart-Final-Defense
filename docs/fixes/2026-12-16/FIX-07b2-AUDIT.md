# FIX-07b2 audit — latest-row-only discrepancy

| Field | Value |
|---|---|
| Commit | `585e55e` (base `05542ed`) |
| Audited | 2026-12-16 by the orchestrator session |
| Verdict | **GREEN — accepted; FIX-07b + 07b2 pushed together** |
| Scope | `atlasAssignmentChanges.ts` recompute + tests + evidence |

## Verified

| Check | Result |
|---|---|
| Files | lib + its test + evidence only; no schema/UI/route/auth/ecosystem | **PASS** |
| Recompute | groups resolved rows by `sectionId|subjectId`; sorts by `atlasChangeId`, `changedAt`, `id`; classifies **only the latest**; clears superseded to `null` via `updateMany`; skips unresolved | **PASS** |
| Call site | at the end of `syncAtlasAssignmentChanges`, after pages/cursor commit | **PASS** |
| Active map | `classAssignment.findMany` (read-only) — no ownership/grade writes in the module | **PASS** |
| New tests (5) | chain → null/null/null; genuine mismatch only latest; self-heal clears old flags; removal latest → `ACTIVE_AFTER_REMOVAL`; unresolved untouched | **PASS** |
| Typecheck / server build / root build | 0 / 0 / 0 (checker re-run) | **PASS** |
| Lint | 0 errors / 1445 warnings | **PASS** |
| Full suite (checker re-run) | **1341 passed / 77 skipped / 0 failed** | **PASS** |
| Playwright (checker re-run) | `admin-load-history.spec.ts` 1 passed | **PASS** |
| PM2 / health | online, `ok`; `[AtlasLoadHistory] ... discrepancies=0 cursor=36 holdBackSeconds=150` | **PASS** |
| Live DB probe | 36 rows · **0 non-null discrepancies** · 19 classes · latest **19/19 match** · ClassAssignment **789 total / 128 active** (unchanged) | **PASS** |

## FIX-07b final status

`1d933fc` (07b) + `05542ed` (audit/docs) + `585e55e` (07b2) + this audit are pushed together.
The previously false 12 `TEACHER_MISMATCH` badges are cleared; only a genuine latest-row
mismatch can carry a badge.

## Notes

- Unresolved rows keep `UNRESOLVED_*` untouched (none live).
- The history tables are additive and read-only; no ownership/grade writes were added.
- Deployment: migration `20261216120000_atlas_assignment_changes` applied to `smart_db` and
  `smart_test_db`; the same hand-written migration goes with the deploy checklist.
