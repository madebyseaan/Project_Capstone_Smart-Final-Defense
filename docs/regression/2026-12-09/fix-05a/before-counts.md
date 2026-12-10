# FIX-05a — before counts

Migration: `20261210120000_enrollment_exit_reason` (hand-written, additive).
Captured **before** `prisma migrate deploy` on 2026-12-10.

## smart_db (live)

| Metric | Value |
|---|---|
| `Enrollment` total | 429 |
| ENROLLED | 425 |
| DROPPED | 2 |
| TRANSFERRED | 2 |
| `exitReason` not null | column did not exist |

## smart_test_db

| Metric | Value |
|---|---|
| `Enrollment` total | 25 |
| ENROLLED | 25 |
| DROPPED | 0 |
| TRANSFERRED | 0 |
