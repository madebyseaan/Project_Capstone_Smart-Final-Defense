# Handoff — EnrollPro dropped learners missing from SMART integration feeds

> **From:** SMART (Student Management and Records Tracking)
> **To:** EnrollPro development team
> **Date:** 2026-12-05
> **Status:** **READY TO SEND — SMART owner sign-off confirmed 2026-12-05.**
> **Re:** `DROPPED` applications are absent from `/integration/v1/learners` and
> `/integration/v1/default/smart/students`; SMART cannot detect dropouts.
> **Contract question:** EP-Q8 — “Is the learners feed complete for the school year,
> or filtered? Exactly which learners are excluded?”
> **Requested action:** confirm Q1–Q7 in §7 and implement the feed contract in §5.

---

## 1. Summary

On 2026-12-05, two learners were marked `DROPPED_OUT` in EnrollPro.

- EnrollPro’s EOSY records still contain both learners with `eosyStatus = DROPPED_OUT`,
  `dropOutDate`, and `dropOutReason`.
- Both learners’ applications are `status = DROPPED`.
- **Neither learner appears in the integration feeds SMART reads.**
- Both feeds return only the 120 `OFFICIALLY_ENROLLED` learners, with all lifecycle
  fields (`eosyStatus`, `dropOutDate`, `dropOutReason`, `transferOutDate`) `null`.
- SMART’s sync therefore has no row to update. A fresh sync was run and confirmed
  `studentsDropped: 0`.

**Requested:** include `DROPPED` / `TRANSFERRED` applications in the SMART integration
surface (or confirm the correct feed/endpoint), with the lifecycle fields listed in §5.

---

## 2. Evidence (live EnrollPro + SMART, 2026-12-05)

### 2.1 The two learners exist in EnrollPro’s EOSY records

Source: authenticated `GET /api/eosy/sections/:sectionId/records`, active school year
`schoolYearId = 4` (`2025-2026`).

| Learner | LRN | Section | `eosyStatus` | `dropOutDate` | `dropOutReason` | Application `status` |
|---|---|---|---|---|---|---|
| CRUZ, MARK ANGELO | `202500000000` | MABINI | `DROPPED_OUT` | 2026-12-05 | `LACK_OF_INTEREST` | `DROPPED` |
| BAUTISTA, ISABELLA | `184435084599` | MAKAKALIKASAN | `DROPPED_OUT` | 2026-12-05 | `LACK_OF_INTEREST` | `DROPPED` |

Both records: `isDraft: false`, `transferOutDate: null`, `enrollmentRecordId: null`.

### 2.2 The integration feeds omit both learners

| Endpoint | Result |
|---|---|
| `GET /api/integration/v1/learners?schoolYearId=4&page=1&limit=200` | 120 rows, all `OFFICIALLY_ENROLLED`; `meta.total = 120` |
| `GET /api/integration/v1/default/smart/students?schoolYearId=4&page=1&limit=200` | 120 rows, all `OFFICIALLY_ENROLLED`; `meta.total = 120` |
| `eosyStatus` / `dropOutDate` / `dropOutReason` on those rows | all `null` |
| `202500000000` present | **no** |
| `184435084599` present | **no** |

Filter attempts returned the same 120 rows:

- `?status=DROPPED_OUT`
- `?includeInactive=true`
- `?includeDropped=true`
- `?status=NOT_A_STATUS` (bogus value)

This indicates the feed has no status filter; the records are excluded before the
response is built.

### 2.3 SMART’s sync is running and correctly processing the feed

A direct run of SMART’s `runEnrollProSync()` at `2026-12-05T05:30:23Z` returned:

```json
{
  "advisoriesSynced": 12,
  "studentsFetched": 120,
  "studentsEnrolled": 0,
  "studentsSynced": 120,
  "studentsSkipped": 0,
  "studentsDropped": 0,
  "teachersMatched": 12,
  "errors": [],
  "rolloverBlocked": false
}
```

Lifecycle log:

```text
[EnrollProSync] Lifecycle: fetched 120 students from SMART feed
[EnrollProSync] Lifecycle: 120 total, 0 updated, 0 no LRN, 0 no DB student, 0 no enrollment, 120 no change
```

Recent `SyncHistory` cycles are `SUCCESS` and EnrollPro health is online. The sync is not
stuck and is not dropping rows it receives — it receives only 120 rows, none dropped.

### 2.4 SMART database state

| Learner | SMART state |
|---|---|
| CRUZ, MARK ANGELO | **No `Student` row at all** |
| BAUTISTA, ISABELLA | `Student` exists; 2023-2024 and 2024-2025 enrollments are `ENROLLED`; **no 2025-2026 enrollment** |
| All SMART enrollments | 303 `ENROLLED`, **0 `DROPPED`**, **0 `TRANSFERRED`** |

---

## 3. Root cause

EnrollPro’s documented feed rule is:

> Current feeds include applications in `OFFICIALLY_ENROLLED`, `ENROLLED`, or `SECTIONED`
> status that have an `EnrollmentRecord`.
> — `ENROLLPRO-API.md`, “Current and Archived Rosters”

Once the dropout action sets the application to `DROPPED`, the learner is excluded from
both feeds instead of being returned with a dropped lifecycle. The EOSY record still holds
the truth, but SMART’s sync only reads the integration feeds.

This is the still-open **EP-Q8** question in the EnrollPro → SMART confirmation:
“Is the learners feed complete for the school year, or filtered? Exactly which learners
are excluded?”

---

## 4. Why SMART needs the rows in the feed (not just EOSY)

SMART’s current sync path:

1. `/integration/v1/learners` is the **creation/update** feed. It resolves the section and
   upserts `Student` + `Enrollment` with the mapped status.
2. `/integration/v1/default/smart/students` is the **lifecycle** feed. It updates
   `Enrollment.status`, `dropOutDate`, `dropOutReason`, and `transferOutDate` for learners
   that already exist in SMART.

Current limitation on SMART’s side: the lifecycle pass only updates existing
`Student` + `Enrollment` rows; it does not create a missing learner or enrollment.
For the two learners above:

- `CRUZ` has no SMART `Student`.
- `BAUTISTA` has no 2025-2026 `Enrollment`.

So the full repair needs **both**:

- EnrollPro to expose the dropped rows in the integration surface; and
- SMART to add a guarded create/reconcile path for missing records.

This handoff covers the EnrollPro side only. The SMART-side create path will be handled
separately.

---

## 5. Requested contract change

### 5.1 Add dropped/transferred rows to the SMART feed

`GET /api/integration/v1/default/smart/students?schoolYearId=<id>`

Include applications with lifecycle statuses:

- `DROPPED` / `DROPPED_OUT`
- `TRANSFERRED` / `TRANSFERRED_OUT`
- Any other terminal status that removes a learner from the active roster

Each returned row should include:

| Field | Required | Notes |
|---|---|---|
| `lrn` | yes | Same LRN value used by the active rows |
| `isPendingLrn` | yes | Critical for placeholder/pending LRN handling |
| `firstName`, `middleName`, `lastName`, `extensionName` | yes | As in active rows |
| `gradeLevel` | yes | Object or name, consistent with active rows |
| `section` | yes | Object or name, consistent with active rows |
| `schoolYear` | yes | `{ id, yearLabel }` |
| `enrollmentApplicationId` | yes | Stable application reference |
| `enrollmentStatus` | yes | Actual application status, e.g. `DROPPED` |
| `eosyStatus` | yes | `DROPPED_OUT` / `TRANSFERRED_OUT` |
| `dropOutDate` | when dropped | ISO date |
| `dropOutReason` | when dropped | e.g. `LACK_OF_INTEREST` |
| `transferOutDate` | when transferred | ISO date |
| `enrolledAt` | when known | ISO date |

### 5.2 Include the same rows in the learners feed, or document the alternative

`GET /api/integration/v1/learners?schoolYearId=<id>`

Preferred: include the same terminal-status rows so SMART’s creation/upsert path can
create the missing `Student` + `Enrollment`.

If EnrollPro deliberately keeps `/learners` active-only, then:

- confirm that decision explicitly, and
- provide the official SMART feed as the authoritative creation source, with the fields in
  §5.1.

### 5.3 Preserve pagination and totals

- `meta.total` must include the terminal-status rows.
- Pagination must return them exactly once.
- Existing 120 active rows must remain unchanged.

### 5.4 Archived-year behavior

Confirm that the same inclusion rule applies when `schoolYearId` points to an archived
year (the docs state archived feeds read `EnrollmentHistory`). SMART needs historical
SF9/SF10 access for dropped learners.

---

## 6. Acceptance tests

1. For `schoolYearId = 4`, both feeds return the two dropped learners with:
   - `200` HTTP,
   - `enrollmentStatus = DROPPED` (or the exact documented value),
   - `eosyStatus = DROPPED_OUT`,
   - `dropOutDate = 2026-12-05`,
   - `dropOutReason = LACK_OF_INTEREST`,
   - correct section and school year.
2. The existing 120 `OFFICIALLY_ENROLLED` rows are unchanged.
3. `meta.total` is 122 (or the exact expected count including terminal rows).
4. The same query with a bogus status still returns the standard full set; no silent
   filtering.
5. Archived-year query returns historical dropped rows with `source = ENROLLMENT_HISTORY`
   (or the documented archived source).
6. `isPendingLrn = true` rows are clearly marked and do not create duplicate SMART
   students.

---

## 7. Questions for EnrollPro

| # | Question | Why it matters |
|---|---|---|
| Q1 | Does EnrollPro intentionally exclude `DROPPED` applications from `/integration/v1/learners` and `/default/smart/students`? | Confirms whether this is a contract gap or a bug. |
| Q2 | Which endpoint is authoritative for terminal-status learners? | SMART needs one documented source for creation and reconciliation. |
| Q3 | Should dropped learners be included in `/learners` for all consumers, or only the SMART feed? | `/learners` is used for creation; a SMART-only feed may require a SMART-side creation path. |
| Q4 | What is the exact status vocabulary? Is it `DROPPED`, `DROPPED_OUT`, or both? | SMART maps by keyword but needs the canonical values. |
| Q5 | What is the authoritative date/reason pair: the application or the EOSY record? | SMART must not guess between two sources. |
| Q6 | Is LRN `202500000000` a real LRN or a placeholder? | Prevents creating a bogus SMART student. |
| Q7 | For archived years, do the feeds include dropped learners, or only `EnrollmentHistory`? | SMART needs historical SF9/SF10 access. |

---

## 8. What SMART will do after confirmation

1. Update the EnrollPro sync to consume the confirmed feed.
2. Add a guarded create/reconcile path for missing `Student` + `Enrollment` records.
3. Write `Enrollment.status = DROPPED`, `dropOutDate`, `dropOutReason`, and
   `transferOutDate`.
4. Expose the learners in the existing Registrar surfaces:
   - Former Students → Dropped tab
   - Student Records vault → dropout date/reason
   - SF6 → Learner Movement block
   - SF9/SF10 picker → include inactive learners
5. Add regression tests for the new feed rows and the existing 120 active rows.
6. Record the sync counts (`studentsDropped`) and audit the status changes.

---

## 9. Response template

Please reply with:

```text
Q1:
Q2:
Q3:
Q4:
Q5:
Q6:
Q7:
Chosen implementation: (A) extend both feeds / (B) SMART feed only / (C) new endpoint
Endpoint(s):
Fields confirmed:
ETA:
Evidence:
```

**Status: READY TO SEND — 2026-12-05. SMART owner sign-off confirmed.**
