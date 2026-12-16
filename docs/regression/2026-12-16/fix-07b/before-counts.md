# FIX-07b — before counts

## Migration deployed with `prisma migrate deploy` (hand-written SQL)

- `smart_db`: migration `20261216120000_atlas_assignment_changes` applied; both tables created.
- `smart_test_db`: same migration applied; `prisma generate` succeeded.

| Table | smart_db before | smart_test_db before |
|---|---:|---:|
| `AtlasAssignmentChange` | absent / 0 | absent / 0 |
| `AtlasAssignmentChangeCursor` | absent / 0 | absent / 0 |
| `ClassAssignment` (reference) | 789 (128 active) | n/a |

The pre-migration tables did not exist; immediately after `migrate deploy` both new tables had 0 rows.
