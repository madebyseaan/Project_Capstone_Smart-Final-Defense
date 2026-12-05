# ATLAS reply — SMART review (2026-12-05)

| Field | Value |
|---|---|
| Reply | [ATLAS_RESPONSE_2026-12-05.md](ATLAS_RESPONSE_2026-12-05.md) |
| Verified against | `E:/ATLAS-worktrees/lane-c-work` + live `https://njgrm.buru-degree.ts.net`, lean build `3af31579`, SY 4 `2025-2026` |
| Reviewed by | SMART side (static read of SMART code only, no edits) |
| Status | **ANSWERED — 2 UNKNOWN, 1 N/A** |

## Tally

| Block | Confirmed | Corrected | Unknown | N/A |
|---|---:|---:|---:|---:|
| Connections (C1–C8) | 4 | 4 | 0 | 0 |
| Assumptions (A1–A10) | 3 | 7 | 0 | 0 |
| Questions (AT-Q1–Q18) | 6 | 10 | 2 | 0 |
| SMART endpoints (Section 5) | — | — | — | 1 |
| **Total** | **13** | **21** | **2** | **1** |

Confirmed: C1, C3, C4, C8; A2, A3, A5; Q8, Q9, Q10, Q11, Q17, Q18.
Unknown: **AT-Q4** (rehire identity — needs EnrollPro), **AT-Q12** (cover grade entry — product decision).

---

## 1. What changes for SMART

### P0 — a stale teacher can still be archived as departed

ATLAS confirms `/api/v1/faculty` **hides `isStale: true` by default**; `?includeStale=true` reveals them.
SMART calls `/faculty?schoolId=…` without that flag (`server/src/lib/atlasSync.ts:275`), and nothing in
SMART reads `isStale`.

Consequence, step by step:

1. A teacher goes stale (upstream feed gap), so they vanish from `/faculty`.
2. Their rows in `/faculty-assignments/effective` still exist, but `facultyIndex.byAtlasId` has no entry,
   so the load loop skips them (`atlasSync.ts:627`).
3. Their classes never enter `desiredAssignmentPairs`.
4. The stale-check archives those classes (`atlasSync.ts:1146-1160`).

This is the resignation bug in a new coat: **absence from a filtered feed treated as an event**.
The ratio guard does not help for one teacher.

**Action (plan only):** call `/faculty?schoolId=…&includeStale=true`; treat `isStale: true` as
"missing from feed → preserve", and use `serviceStatus` for eligibility. Add a staging replay.

**Implemented 2026-12-05 (SMART):** `/faculty?includeStale=true` in the sync, teacher-login, and
draft-schedule reads; a stale teacher's assignments are preserved and their load rows are skipped
until the feed recovers. Unit tests in `server/src/__tests__/atlas-faculty-index.test.ts`.

### P1 — lifecycle field corrected

`employmentStatus` is **tenure only** (`PERMANENT`, `PROBATIONARY`, `PLACEHOLDER`).
Lifecycle is `serviceStatus` (`ACTIVE`, `ON_LEAVE`, `RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS`).
There is **no `TRANSFERRED`, no `DECEASED`**. Effective-dated departures are a separate
`departures[]` array on `/faculty-assignments/effective` (`reason: RESIGNED | LEFT`, `on`,
`state: SCHEDULED | ACTIVE`).

SMART is already aligned in two places:

- `atlasSync.ts:327` — comment: employmentStatus is not a departure signal (contract 2026-12-01).
- `server/src/lib/atlasDepartures.ts` — parses `departures[]` with both reasons and dates.

**Action:** add a test proving a `RETIRED_RESIGNED` teacher **stays in `/faculty`** (AT-Q2), so absence
is never the departure signal.

### P1 — advisers: our old note was wrong

`docs/ATLAS-TEACHER-DEPARTURE-AND-ADVISER-2026-12-01.md` says "ATLAS only sets, never clears".
ATLAS corrects that: on a **full faculty sync**, when EnrollPro stops sending
`isClassAdviser` / `advisorySectionId`, ATLAS writes `false` / `null` and the teacher disappears
from `/faculty/advisers`. It does **not** clear on a local resignation before EnrollPro updates.

Also:

- `/faculty/advisers` **ignores `schoolYearId`** — it is school-scoped, not year-scoped.
- Payload is `{ id, firstName, lastName, advisedSectionId, advisedSectionName }` — there is no
  `adviserId`.
- SMART currently matches by faculty id → email → section **name** (`atlasSync.ts:1304-1317`) and
  ignores `advisedSectionId`.

**Action:** match by `advisedSectionId` (confirm its id space with ATLAS), not by section name.
Update the old adviser note.

### P1 — ordinary reassignment keeps no successor trail

`SubjectSectionOwnership` has one row per `(school, year, subject, section)`. A non-departure
reassignment **repoints `facultyId` in place**; only a departure writes a `TeacherClassTransfer`
trail (`departures[]` + `transferredFrom`). Our `successorTeacherId` is inferred from desired
pairs (`atlasSync.ts:1152`), so the UI still works, but do not expect an ATLAS successor field
for an ordinary reassignment.

**Action:** test one non-departure reassignment; document the difference.

### P1 — term contract is 1..4, live is TRIMESTER (3)

ATLAS is contract-driven (`TRIMESTER` = 3, `QUARTERS` = 4). Live SY 4 returns
`termFormat: "TRIMESTER"`, `orderedTerms: T1..T3`.

This **partially answers D1**: the current school year is 3 terms, so SMART's `T1–T3` is correct
today. It is still a structural limit: if the school switches to `QUARTERS`, SMART's `Term` enum,
SF9/SF10 columns, and rotation ranks cannot represent term 4.

**Action:** record "3 terms now" as the answer; gate any 4-quarter switch on a schema/UI change.

### P1 — subject is school-scoped, not year-versioned

ATLAS `Subject` is `@@unique([schoolId, code])`, not per school year. `code` is immutable
(`PROTECTED_FIELD`), `name` / `outputLabel` are editable in place, `effectiveFrom` is a static
string, and `subjectCatalogVersion` is a hardcoded `"2026.1"` that does **not** change.

SMART re-applies classification every sync whenever the version is supported
(`subjectClassificationSync.ts:336`), and `"2026.1"` is supported
(`schemas/atlasSubject.ts:19`), so there is no version-change gate bug. But SMART's `Subject`
is also global (no school year), so an ATLAS rename/weight change mutates the same row used by
past years.

**Action:** verify SF10/SF9 historical rows use snapshots for subject name and weights; if not,
a mid-year subject rename rewrites history.

### P2 — revision marker is not monotonic

`revisionMarker` is an opaque fingerprint and `activeRevisionId` can step backwards on withdraw or
saved-run restore. SMART's change detection already uses `activeRevisionId` + entry counts
(`atlasScheduleSync.ts:570-579`), never marker ordering. **Compatible** — update the contract text.

### P2 — ATLAS does hard-delete in some flows

Not archive-only: unassign/`LEAVE_OPEN`/reconcile hard-deletes `SubjectSectionOwnership`;
`faculty/sync/reset` prune hard-deletes faculty; placeholder delete and subject `delete-apply`
hard-delete rows. SMART must not assume upstream rows always persist.

---

## 2. Already compatible (no action)

| Item | SMART evidence |
|---|---|
| `departures[]` with RESIGNED/LEFT + effective date | `server/src/lib/atlasDepartures.ts` |
| Identity precedence externalId → employeeId → email | `server/src/lib/atlasFacultyIndex.ts:82-122` |
| Schedule terms from `orderedTerms`, not hardcoded 1–3 | `server/src/lib/atlasScheduleSync.ts:712` |
| Change detection by `revisionId` + counts | `server/src/lib/atlasScheduleSync.ts:570-579` |
| Cover keeps ownership on the owner | `ClassAssignment.coverTeacherId` model + cover plan |
| No co-teaching on one subject-section | matches SMART's one-teacher class model |
| `EMPTY` load is valid truth, no prior-year fallback | `atlasSync.ts:618-621` |
| `/faculty-assignments/effective` authoritative for load | `server/src/lib/sync/httpClient.ts:608-633` |

---

## 3. Still open — follow-up needed

| # | Question | Why it matters | Owner |
|---|---|---|---|
| F1 | Does a rehired teacher keep the same `employeeId` / EnrollPro teacher id? | AT-Q4 is UNKNOWN; SMART identity depends on it | EnrollPro |
| F2 | May a cover teacher enter or draft grades? | AT-Q12 is UNKNOWN; Phase 2 is parked on it | School head / product |
| F3 | What id space is `advisedSectionId` (ATLAS id or EnrollPro id)? | Adviser matching currently uses names | ATLAS |
| F4 | Can `/faculty/advisers` be year-scoped at all? | Historical adviser backfill is impossible today | ATLAS |
| F5 | Which response header carries the feed timestamp — `X-ATLAS-Schedule-Timestamp`? | Our verifier requires it (`atlasScheduleFeed.ts:150`) | ATLAS |
| F6 | Does SF10 use subject snapshots or live `Subject` rows? | A subject rename must not rewrite history | SMART |

---

## 4. Feed status change

The schedule-events feed was **disabled before 2026-12-05** and is **enabled now**. Earlier
`404 SMART_SCHEDULE_FEED_DISABLED` logs are explained. Request headers in SMART
(`X-SMART-Schedule-Timestamp`, `X-SMART-Schedule-Signature`) match ATLAS. One signed GET in
staging is still needed to confirm the response timestamp header (F5).

---

## 5. Recommended next step (no code)

1. Send ATLAS F3, F4, F5 as a short follow-up.
2. Add F1 to the EnrollPro handoff (teacher rehire identity).
3. Log F2 as a product decision next to Phase 2 cover.
4. Run one staging replay: mark a teacher stale in ATLAS (or call with `includeStale=true` and
   compare), then confirm SMART preserves their classes instead of archiving them.

Tracker: `README.md` → ATLAS = **ANSWERED**.
