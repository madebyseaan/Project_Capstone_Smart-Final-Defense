# FIX-07b — after counts

## After live backfill (`syncAtlasAssignmentChanges` against live ATLAS on `smart_db`)

| Table | smart_db after |
|---|---:|
| `AtlasAssignmentChange` | 36 |
| `AtlasAssignmentChangeCursor` | 1 (`schoolId=1`, `schoolYearId=5`, `cursor="36"`) |
| `ClassAssignment` (reference) | 789 (128 active) — unchanged |

- Feed total on 2026-12-16 is 36 rows (ids 1..36, up to `2026-12-15T01:35:21.924Z`); the
  plan's 20-row snapshot was from 2026-12-12.
- Backfill happened on the first poll from cursor `"0"`: `fetched=36 stored=36 duplicates=0
  discrepancies=12 cursor=36 gap=false holdBackSeconds=150`.
- Replay / steady-state polls: `fetched=0 stored=0 duplicates=0 discrepancies=0 cursor=36`.

## smart_test_db after full server suite

| Table | smart_test_db after |
|---|---:|
| `AtlasAssignmentChange` | 0 (test rows cleaned up) |
| `AtlasAssignmentChangeCursor` | 0 (test rows cleaned up) |
