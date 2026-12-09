# FIX-02 after — 2026-12-09

Captured after the fix and at least two full sync cycles (server respawn at 13:26Z,
`pm2 restart` at 13:44Z). DB: `smart_db`. Read-only queries.

## SMART DB (read-only)

| Measure | Value |
|---|---|
| Sections, SY 2026-2027 | 13 = 12 real + 1 placeholder (`UNASSIGNED` / `GRADE_8`) |
| Sections with a blank name (all years) | 0 |
| Enrollments, SY 2026-2027 | **123** = 122 `ENROLLED` + 1 `TRANSFERRED` |
| Learner `202500000011` | 2025-2026 `TRANSFERRED` / AGUINALDO (unchanged) + **2026-2027 `TRANSFERRED` in `UNASSIGNED` / `GRADE_8`** |
| Placeholder sections | 1 (`name = UNASSIGNED`, `isPlaceholder = true`, `adviserId = null`, `enrollproSectionId = null`) |
| Students with more than one 2026-2027 enrollment | 0 |

## Sectioned learners — unchanged (before → after)

| Section | Before | After | Diff |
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
| **UNASSIGNED (placeholder)** | — | **1 (`TRANSFERRED`)** | +1 expected |
| **Total** | 122 | 123 | +1 expected |

## EnrollPro live feed (read-only, 2026-12-09T13:5xZ)

`GET /integration/v1/school-year` → `id = 5`, `yearLabel = 2026-2027`.

`GET /integration/v1/learners?schoolYearId=5&limit=200`

| Measure | Value |
|---|---|
| Total rows | 123 |
| `OFFICIALLY_ENROLLED` | 122 |
| `TRANSFERRED_OUT` | 1 |
| `section = null` | 1 (`202500000011`, Grade 8, `status = TRANSFERRED_OUT`, `applicationStatus = TRANSFERRING_OUT`, `eosyStatus = TRANSFERRED_OUT`, `enrolledAt = null`) |

Feed ↔ DB parity: the 122 sectioned rows still match 1:1; the only new DB row is
the sectionless learner in `UNASSIGNED`. No duplicates, no section drift.

## Survival / duplicate checks (after two cycles)

- Placeholder id `cmxg5wuol001q78vee04s4u2e` is identical before and after the restart cycle.
- One placeholder row, one enrollment for `202500000011` in 2026-2027.
- `prune` runs every sync cycle (`syncCoordinator.ts:403`) — the placeholder is still present.
- Total sections/enrollments unchanged across the second cycle.

## API checks (read-only)

| Endpoint | Result |
|---|---|
| `GET /api/admin/class-assignments/options?schoolYear=2026-2027` | 12 sections, no `UNASSIGNED`, no placeholder id |
| `GET /api/registrar/dashboard` | no `UNASSIGNED`, no placeholder id |
| `GET /api/registrar/sections?schoolYear=2026-2027` | 12 sections, no placeholder |
| `GET /api/registrar/students?schoolYear=2026-2027` | 122 active; `sections` filter has no placeholder |
| `GET /api/grades/dashboard-stats` (teacher) | no placeholder |
| `GET /api/registrar/alumni?limit=200` | learner `202500000011` present: `lastSection=UNASSIGNED`, `lastGradeLevel=GRADE_8`, `lastSchoolYear=2026-2027`, `enrollmentStatus=TRANSFERRED` |
| `GET /api/registrar/forms/sf10/<student>` | 2026-2027 row `section = "—"` |
| `GET /api/registrar/forms/sf9/<student>?schoolYear=2026-2027` | `student.section = "—"` |

## Log lines (PM2)

- Last `Held learner 202500000011`: `13:21:13Z` (old code).
- First placeholder assignment: `13:26:56Z` — `Learner 202500000011 (TRANSFERRED) has no EnrollPro section — enrollment assigned to placeholder UNASSIGNED/GRADE_8 (2026-2027).`
- No `Held learner 202500000011` line after the fix.
