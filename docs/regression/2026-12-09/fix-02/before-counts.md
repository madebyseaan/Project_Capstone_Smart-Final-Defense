# FIX-02 baseline — 2026-12-09

Captured before any FIX-02 work. DB: `smart_db`.
Backup: `server/backups/smart_db_2026-12-09T12-45-01.dump` (5.34 MB, pg_dump custom).

## SMART DB (read-only)

| Measure | Value |
|---|---|
| Sections, SY 2026-2027 | 12 |
| Sections with a blank name | 0 |
| Enrollments, SY 2026-2027 | 122, all `ENROLLED` |
| Learner `202500000011` | student exists; 1 enrollment (`TRANSFERRED`, 2025-2026); **0 enrollments in 2026-2027** |
| Placeholder sections | none (column does not exist yet) |

## EnrollPro live feed (read-only, 2026-12-09T13:0xZ)

`GET /integration/v1/learners?schoolYearId=5&limit=200`

| Measure | Value |
|---|---|
| Total rows | 123 |
| `OFFICIALLY_ENROLLED` | 122 |
| `TRANSFERRED_OUT` | 1 |
| `section = null` | 1 (Grade 8, `enrolledAt = null`, `applicationStatus = TRANSFERRING_OUT`, `eosyStatus = TRANSFERRED_OUT`) |

## Upstream change observed at 12:55Z (not SMART code)

The SMART feed grew from 93 learners (12:54Z) to 123 (12:55Z), and the main sync mirrored
122 enrollments into 2026-2027. Verified in the PM2 log and `SyncHistory`
(`source = enrollpro-webhook`), and by re-reading the live feed (123 rows).
Commit `d6e4007` only adds a hold branch; it cannot create enrollments.

## Hazard found while preparing FIX-02

`prune.ts` Phase C deletes any active-year section that is not in the EnrollPro section feed
(`prune.ts:193-196`). A placeholder has `enrollproSectionId = null` and is not in
`epSectionKeys`, so it would be **deleted with a cascade over its enrollments**. FIX-02 must
exclude placeholders from that selection and prove it with a test.

## Feed ↔ DB parity (verified 2026-12-09T13:10Z)

The 122 enrollments came from the users enrolling learners in EnrollPro. SMART mirrored the feed
exactly; no duplicates and no section drift.

| Section | EnrollPro | SMART | Diff |
|---|---|---|---|
| AGUINALDO | 11 | 11 | 0 |
| BONIFACIO | 10 | 10 | 0 |
| GOLD | 11 | 11 | 0 |
| JADE | 10 | 10 | 0 |
| MABINI | 11 | 11 | 0 |
| MAKABANSA | 10 | 10 | 0 |
| MAKAKALIKASAN | 11 | 11 | 0 |
| MAKATAO | 9 | 9 | 0 |
| ORCHID | 10 | 10 | 0 |
| ROSE | 9 | 9 | 0 |
| SILVER | 9 | 9 | 0 |
| TULIP | 11 | 11 | 0 |

Feed: 123 rows = 122 `OFFICIALLY_ENROLLED` + 1 `TRANSFERRED_OUT` (sectionless).
SMART: 122 `ENROLLED`, 0 students with more than one 2026-2027 enrollment.

FIX-02 must preserve this table: the only new row is the terminal learner in `UNASSIGNED`.

