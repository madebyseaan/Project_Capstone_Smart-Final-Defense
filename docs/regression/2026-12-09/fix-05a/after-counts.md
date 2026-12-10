# FIX-05a — after counts

Applied with `prisma migrate deploy` (never `migrate dev`, never `reset`) on 2026-12-10.

## smart_db (live)

| Metric | Value |
|---|---|
| `Enrollment` total | 429 |
| ENROLLED | 425 |
| DROPPED | 2 |
| TRANSFERRED | 2 |
| `exitReason` not null | 0 |

The live table is unchanged: the migration only added two nullable columns and
the Playwright spec intercepted the PUT (no real write).

## smart_test_db

| Metric | Value |
|---|---|
| `Enrollment` total | 27 (after the full server suite's base seed/fixtures) |
| ENROLLED | 27 |
| DROPPED | 0 |
| TRANSFERRED | 0 |
| `exitReason` not null | 0 (new test rows cleaned up) |
