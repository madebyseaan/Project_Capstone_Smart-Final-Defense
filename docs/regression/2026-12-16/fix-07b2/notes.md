# FIX-07b2 — latest-row discrepancy notes

## Implementation

- `server/src/lib/atlasAssignmentChanges.ts`
  - Added `recomputeClassDiscrepancies(schoolYearLabel)` — groups resolved rows
    (`resolved=true` with `sectionId` + `subjectId`) by `sectionId|subjectId`, orders by
    `atlasChangeId` / `changedAt` / `id`, classifies only the latest row against the active
    `ClassAssignment`, clears superseded rows to `null`, and leaves unresolved rows untouched.
  - Reuses the existing active-assignment lookup rule via `loadActiveAssignmentMap`.
  - Called at the end of `syncAtlasAssignmentChanges` after the page loop / cursor updates.
  - `classifyAssignmentChangeDiscrepancy` unchanged.
- `server/src/__tests__/atlas-assignment-changes.test.ts`
  - Added coverage for chain clearing, genuine latest mismatch, self-heal, removal
    (`ACTIVE_AFTER_REMOVAL`), and unresolved rows untouched.
  - Updated the existing chain assertion to reflect that superseded rows become `null`.

## Live proof (smart_db, after `pm2 restart server` + boot sync)

- PM2: `server` online (pid 8532), restarts 4.
- `GET http://localhost:5003/api/health` → 200
  (`{"status":"ok","timestamp":"2026-12-16T15:19:44.180Z"}`).
- Boot sync log at `2026-12-16T15:19:44.400Z`:
  `[AtlasLoadHistory] schoolId=1 schoolYearId=5 schoolYear=2026-2027 pages=1 fetched=0 stored=0 duplicates=0 discrepancies=0 cursor=36 gap=false holdBackSeconds=150`.
- New server-error.log lines: 0 errors (5 non-fatal warning/config lines from existing
  `AtlasSync`/`AtlasClassification`/dev-host config behavior).

Read-only DB probe (live smart_db):

| Measure | Value |
|---|---:|
| `AtlasAssignmentChange` total rows | 36 |
| Non-null `discrepancy` rows | 0 |
| Discrepancy breakdown | `null`: 36 |
| Latest row per class vs active assignment | 19 / 19 match |
| Latest rows with discrepancy | 0 |
| `ClassAssignment` total | 789 |
| `ClassAssignment` active | 128 |
| `AtlasAssignmentChangeCursor` | `(1, 5)` cursor `"36"`, `lastPolledAt` `2026-12-16T07:19:44.390Z` (UTC field) |

`ClassAssignment` counts are unchanged at 789 total / 128 active (read-only poll only).

## Gates

- `pnpm run typecheck`: exit 0
- `pnpm -C server run build`: exit 0
- `pnpm run lint`: exit 0 (0 errors, baseline warnings only)
- `pnpm -C server test` on `smart_test_db`: 170 passed | 14 skipped (184 files);
  1341 passed | 77 skipped (1418 tests); 0 failed
- Playwright: N/A — no UI/fixture change.
