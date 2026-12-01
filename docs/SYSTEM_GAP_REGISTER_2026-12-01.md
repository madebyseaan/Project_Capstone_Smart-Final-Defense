# SMART — Gap register (2026-12-01)

Checked against the live app, not impressions. This is the list to work through before the
rescheduled presentation.

## How this was checked

- Live database audit: counts, orphans, empty sections, grades, duplicates.
- Playwright crawl of **31 pages** across admin / teacher / registrar, collecting console
  errors and API 5xx.
- 375px viewport pass on 12 pages: horizontal overflow, missing `alt`, unlabeled inputs,
  icon-only buttons.
- `pnpm audit --prod` on root and `server/`.
- Existing suites, PM2 logs, Atlas/EnrollPro live feeds.

## Healthy (verified)

| Check | Result |
|---|---|
| Page crawl | 31 pages, 0 console errors, 0 API 5xx |
| Mobile 375px | 0 horizontal overflow on all 12 pages checked |
| Images | 0 missing `alt` on checked pages |
| Auth | bcrypt, login rate limit, CSRF, CORS allowlist, suspended check on every request |
| Grades | 3,030, 0 null quarterly grades |
| Enrollments | 61, 0 duplicates |
| Departure | live-proven: Navarro → Cruz/Panganiban, 3 terms, 33 + 30 inherited |

## Gaps

### P0 — demo credibility

| # | Gap | Evidence | Impact | Effort |
|---|---|---|---|---|
| 1 | ~~Dashboard hardcoded `99.9%` uptime~~ **fixed**: real process uptime (duration, "just started" under a minute); backup now reads "Not configured" honestly | `server/src/routes/admin-sub/dashboard.ts` | Backup itself is #9 | done |
| 2 | **Data imbalance**: 125 active class loads, 61 learners, 12 sections of which 6 (Grades 9–10) have zero enrolments; 64 active classes sit in empty sections; 66 active classes have no grades | live DB audit | "125 Class Loads" next to "61 Students" looks inflated; half the sections open to an empty roster | M (data decision) |
| 3 | **5 teachers with no active class**: 3 test accounts (`1234502/03/09`), Aguilar (stale archive), Navarro (departed) | live DB audit | Teacher dropdowns and counts include idle accounts | S |

### P1 — correctness

| # | Gap | Evidence | Impact | Effort |
|---|---|---|---|---|
| 4 | `pnpm verify` is not green | 1 server test file fails on a leftover `CORE_2026` profile row in `smart_test_db`; 3 Playwright tests need data the year does not have (advisory teacher, 5 Science drafts) | A "run the tests" demo would fail | S |
| 5 | Departure term reads `BETWEEN_TERMS` | Settings term dates are 2023–2024; the clock is 2026 | Correct, but looks odd in a demo | S |
| 6 | Stale timetable rows for teachers without a load | Aguilar had 10 rows | Fixed in `a472883`, verified live | done |
| 7 | T2/T3 schedule only reassigned in term 1 | ATLAS bug | **Fixed by ATLAS**, verified all 3 terms | done |
| 8 | Rollover / dual-read not proven | EnrollPro has not advanced past 2023–2024 | Cannot demo next-year rollover or the 2026–2027 dual-read | external |

### P2 — security and operations

| # | Gap | Evidence | Impact | Effort |
|---|---|---|---|---|
| 9 | **No database backup** | No `pg_dump` job; dashboard admits `N/A`; only the registrar Excel year export | No recovery path if the DB is lost | S |
| 10 | Dependency audit: **1 critical** (`proxy-addr` IP spoofing, `trust proxy` is `1`), highs in `xlsx` (prototype pollution, ReDoS), `multer` (DoS), `brace-expansion` | `pnpm audit --prod` | A spoofed `X-Forwarded-For` can bypass the login rate limiter if the API is reachable directly | M |
| 11 | No security headers (`helmet`) | `server/src/index.ts` has CORS/CSRF but no header middleware | Clickjacking/MIME sniffing on browsers | S |
| 12 | No alerting | Only PM2 logs; departures surface on the admin dashboard at login | A failed sync is noticed late | M |
| 13 | Lint blocked by another session's untracked `server/scripts/tmp-probe-cover-date-live.ts` | `pnpm run lint` | `verify` cannot pass | XS |

### P3 — accessibility / UX

| # | Gap | Evidence | Impact | Effort |
|---|---|---|---|---|
| 14 | Unlabeled inputs: 3 User Management, 2 Assignments, 3 Grading Config, 4 Student Records, 4 Term Finalization; 1 icon-only button on Grading Config | 375px crawl | Screen-reader and QA findings | S |
| 15 | Teacher Departures page is reachable only by URL or dashboard alert | nav removed by design | Fine, but the presenter must know the path | XS |

## Suggested week

| Day | Work |
|---|---|
| Mon | #9 backup script and latest-dump display; #4 clean test DB residue and seed e2e prerequisites; #13 remove the tmp script |
| Tue | #2 decide Grades 9–10 data; #3 idle teachers |
| Wed | #9 backup + restore drill; #10 trust-proxy and dependency upgrades; #11 helmet |
| Thu | #14 labels and icon buttons; #12 minimal sync-failure alert |
| Fri | Full `verify` + Playwright + one end-to-end rehearsal; freeze |

## Decisions needed

1. **Grades 9–10**: should they have learners, or are they future-year placeholders? If
   placeholders, hide empty sections from counts and dropdowns.
2. **Demo scope**: is next-year rollover part of it? If yes, that depends on EnrollPro.
3. **Backup target**: where should the dump live (local folder, external drive, cloud)?
