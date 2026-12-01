# Departure readiness — 2026-12-01

One page. What is automatic, what was verified live, what still needs ATLAS.

## Verified against the live API (not a document)

| Check | Result |
|---|---|
| `GET /api/v1/health` | `release: 88f5a173` |
| `GET /faculty-assignments/effective?schoolId=1&schoolYearId=2` | `departures: []` present |
| Same for school year 1 | `departures: []` present |
| `source.contractVersion` | `2` |
| OpenAPI / Swagger | not published (404) |

The field is live and empty. The remaining wait is a departure **entry**, not a release.

## Live incident — 2026-12-01 (real, not a drill)

ATLAS applied its first real resignation: **NAVARRO, FRANCIS MIGUEL** (faculty 25, employee
1000014), last day `2026-12-01`, state `ACTIVE`. Feed version moved `1887046118 -> 1890046118`.

SMART applied it by itself on the 03:15 UTC sync, no click:

```
[AtlasDeparture] 1000014 RESIGNED on 2026-12-01 state=ACTIVE mode=applied:
  archived=2 assigned=2 needsTeacher=0
```

| Check | Result |
|---|---|
| Account | `SUSPENDED`, effective `2026-12-01`, reason `RESIGNED`, source `ATLAS` |
| TLE7 AGUINALDO | archived `TEACHER_DEPARTED`, successor **CRUZ**, 33 grades kept |
| TLE8 MAKAKALIKASAN | archived `TEACHER_DEPARTED`, successor **PANGANIBAN**, 30 grades kept |
| Cruz's class list | `CONTINUING · from Navarro · since 1 Dec` |
| Cruz's class record | 33 inherited grades, T1–T3, `inheritedFrom` Navarro |
| Dashboard | 0 classes without a teacher, 0 scheduled |
| Grades | 3,030 unchanged |
| Later syncs | `already recorded (RESIGNED) — left untouched` |
| Audit | `Teacher departure recorded: 1000014 (RESIGNED, ATLAS)` |
| Term | `BETWEEN_TERMS` — 1 Dec 2026 falls outside the 2023-2024 term ranges |

TLE9 ORCHID was already archived `ATLAS_REASSIGNED` before this event and is unrelated.

Real screenshots: `successor-live-cruz.png`, `admin-navarro-applied.png`.

### Follow-up: the "only one term" report (checked 2026-12-01)

ATLAS said the departure only applied for one term. Checked against their live published
schedule (`/schools/1/school-years/2/schedules/published?termIndex=N`):

| Term | TLE 7 / 8 owner in ATLAS's published schedule |
|---|---|
| 1 | CRUZ (AGUINALDO) and PANGANIBAN (MAKAKALIKASAN) — updated |
| 2 | **NAVARRO** — still the old owner |
| 3 | **NAVARRO** — still the old owner |

So the gap is in ATLAS's published schedule, not in the ownership feed (`departures[]` and
the effective rows are correct). **ATLAS needs to reassign terms 2 and 3, or remove TLE from
them if it only runs in term 1.**

SMART also made it look worse: a class that appears in 2 of 3 terms is collapsed to
`termIndex = null` ("year-long"), and a departed teacher's schedule rows were never removed.
Fixed on our side:

- `removeDepartedTeacherSchedules()` runs on every schedule sync, even when the published
  revision is unchanged, and deletes rows for teachers with a departure in effect.
- The schedule write path refuses to re-add a departed teacher while ATLAS lags.
- The departure transaction also deletes the departed teacher's schedule rows immediately.

Live result: `Removed 10 schedule row(s) for departed teachers`; the TLE timetable now shows
only Cruz and Panganiban in term 1, and later syncs did not re-add Navarro. Terms 2 and 3
have no TLE until ATLAS corrects its published schedule.

**Resolved 2026-12-01 (ATLAS shipped it).** Re-checked all three terms: term 1, 2 and 3 now
name CRUZ (AGUINALDO) and PANGANIBAN (MAKAKALIKASAN). SMART collapsed the rows to year-long
(`termIndex = null`) because TLE now appears in every term. Verified on both sides.

## The automatic flow

```
ATLAS departures[] entry
  facultyId            -> SMART teacher
  reason RESIGNED|LEFT -> stored as-is (unknown -> OTHER)
  on                   -> effective date (never "today")
  state SCHEDULED      -> date stored, teacher keeps teaching
  state ACTIVE         -> archive + hand over + suspend
  classes[].toFacultyId-> per-class successor (null stays null)
```

Guards that make it safe to run repeatedly:

- A departure in effect is never reactivated by the ATLAS feed.
- It is never reactivated by the EnrollPro roster either.
- A departed teacher is never re-installed as class adviser.
- The stale-check never re-labels `TEACHER_DEPARTED` as `ATLAS_STALE_*`.
- A malformed entry is skipped and its raw JSON is logged.

## Fixed in this pass

| # | Fix | Where |
|---|---|---|
| 1 | EnrollPro no longer un-suspends a departed teacher still in its roster | `server/src/lib/enrollproSync.ts` |
| 2 | EnrollPro/ATLAS no longer re-point advisership at a departed teacher | `enrollproSync.ts`, `atlasSync.ts` |
| 3 | Skipped ATLAS departures log their raw entry | `server/src/lib/atlasDepartures.ts` |
| 4 | Admin dashboard alerts when a departed class has no teacher, and lists scheduled departures (links to Class Assignments / Teacher Departures) | `server/src/routes/admin-sub/dashboard.ts`, `src/pages/admin/Dashboard.tsx` |
| 5 | Successor sees "CONTINUING · from <name> · Term N" on the class card | `server/src/routes/grades-sub/classes.ts`, `src/pages/teacher/ClassRecordsList.tsx` |
| 6 | The "Departed · date" line now renders (its condition tested the wrong flag) | `src/pages/teacher/ClassRecordsList.tsx` |
| 7 | An applied departure shows "Departure applied — account suspended" instead of offering a cancel that can only fail | `src/pages/admin/TeacherDepartures.tsx` |

The alert links to **Class Assignments**, because that is the page that actually
assigns a teacher to an archived class. The hidden `/admin/departures` page records
a new departure; it does not fill a missing successor.

## Gates

| Gate | Command | Result |
|---|---|---|
| Server build | `pnpm --prefix server run build` | pass |
| Client build | `pnpm run build` | pass |
| Departure tests | adapter + term + DB lifecycle | 31/31 |
| Full server suite | `pnpm test` on `smart_test_db` | 903 passed, 83 skipped, 1 pre-existing file failure (`grading-profiles-admin.test.ts`, leftover `CORE_2026` row in the test DB — same failure before this work) |
| Playwright departure UI | `playwright test e2e/departure-ui.spec.ts` | 6/6 |
| Full Playwright suite | `playwright test` | 33 passed, 3 failed — all data-dependent, listed below |
| Lint | `pnpm run lint` | blocked by another session's untracked `server/scripts/tmp-probe-cover-date-live.ts` |
| Live DB anti-regression | grades / active assignments / departed / scheduled | 3,030 / 125 / 0 / 0 |
| PM2 logs | no departure or sync errors | pass (current process: sync cycle #19 clean; two historical FATAL lines come from the window where the admin route file was truncated and repaired) |

## The 3 Playwright failures are data, not code

| Spec | Failure | Evidence |
|---|---|---|
| `advisory-printables` E-17 | print center not rendered | teacher account `1000001` has no advisory, so there is nothing to print |
| `advisory-printables` E-11..14 | `/api/advisory/sf9` returns 404 | live response: `{"message":"No advisory section assigned for this school year"}` |
| `term-finalization` Science row | `data-draft` is `0`, expected `5` | the live row has 0 draft grades for Science 7 / Aguinaldo |

None of these paths is touched by the departure work, and all three assertions depend on
data that this school year does not have. Giving the test account an advisory would mean
writing school records, so the failures are left as-is and documented.

## Screenshots

Folder: `tests/screenshots/departures/`

| File | Real or fixture |
|---|---|
| `admin-dashboard-live.png` | real — all clear, no false alert |
| `admin-departures-live.png` | real — page renders, empty |
| `teacher-classes-live.png` | real — class list unchanged |
| `admin-departure-alert-fixture.png` | **fixture** — alert with 2 classes |
| `teacher-continuing-fixture.png` | **fixture** — CONTINUING badge + note |
| `successor-live-cruz.png` | **real** — Cruz after Navarro's resignation |
| `admin-navarro-applied.png` | **real** — Navarro applied, nothing left to cancel |

Fixtures replace one API response in the browser only. No database rows were written.

## Still open — and who owns it

| Item | Owner | Note |
|---|---|---|
| Withdrawal of a scheduled departure | ATLAS | If the entry disappears before the date, SMART keeps the intent. Admin can cancel it at `/admin/departures`. Needs an explicit rule from ATLAS |
| Change of successor while SCHEDULED | SMART (manual) | First record wins; cancel and re-record |
| EnrollPro `serviceStatus` (`RETIRED_RESIGNED`) | EnrollPro | Not consumed; a second trigger for later |
| Full lint | Other session | Untracked `tmp-probe-cover-date-live.ts` uses `require()` |

## When ATLAS sends the first departure

1. Watch `pm2 logs server --lines 100 --nostream`.
2. Expect `[AtlasDeparture] <employeeId> RESIGNED on <date> state=... mode=applied` or `mode=scheduled`.
3. Check the admin dashboard: the class count drops; if no successor, the alert appears.
4. Check the successor's class list: `CONTINUING` card.
5. Confirm grades unchanged (`Grade` count).
