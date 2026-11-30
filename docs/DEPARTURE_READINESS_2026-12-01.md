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
| Playwright departure UI | `playwright test e2e/departure-ui.spec.ts` | 5/5 |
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
