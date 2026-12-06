# SMART → ATLAS — contract round 2 (one-pass confirmation)

**From:** SMART
**To:** ATLAS
**Date:** 2026-12-05
**Scope:** `/faculty`, `/faculty-assignments/effective`, `/schedules/published`,
`/runtime/context`.
**Purpose:** close the remaining unknowns in one pass so SMART never has to guess.

> **Correction (2026-12-06):** SMART's rehire assumption in this document ("a rehire gets a new
> `employeeId`") is withdrawn. A rehire retains the same `employeeId`; the existing `Teacher`
> row must be reused and reactivated. See `REALIGNMENT_PLAN_2026-12-05.md` D4.

**How to answer:** write in the `Answer` column. Short answers are fine. If something is
unknown or not built yet, write `UNKNOWN` or `NOT PLANNED` — that is a valid answer and better
than a guess. If a question is out of scope, write `OUT OF SCOPE`.

---

## 1. What SMART observed directly from your live API (no reply needed — flag only if we
misread)

Read-only GETs on 2026-12-05. This is what we will assume unless you correct it.

| Observation | Value |
|---|---|
| `/faculty?includeStale=true` rows | 66 |
| `serviceStatus` distribution | `ACTIVE` 55, `DROPPED_FROM_ROLLS` 5, `ON_LEAVE` 3, `RETIRED_RESIGNED` 3 |
| `serviceReason` distribution | all `null` (66) |
| `serviceEffectiveDate` | populated for `RETIRED_RESIGNED` (3/3), absent for `DROPPED_FROM_ROLLS` (0/5); `ON_LEAVE` uses `serviceUntilDate` |
| `serviceUntilDate` present | 3 rows (`ON_LEAVE`) |
| `externalId <= 0` or missing | 18 rows (placeholders such as `-1`, `-2`, `-11`) |
| `employeeId` missing | 19 rows |
| Duplicate `externalId` / `employeeId` | 0 / 0 |
| `/faculty/advisers` with `schoolYearId=4` vs `schoolYearId=1` | same count (12) and same first row; the parameter is ignored |
| `/schedules/published` (active term) entries | 520 |
| entries missing `section.externalId` | 0; sample `{ externalId: 52, name: "AGUINALDO" }` |
| `/faculty-assignments/effective` assignments / `coveredBy` | 125 / all `null` |
| `departures[]` | 1 row: `RESIGNED`, `ACTIVE`, `on: 2026-12-05` |

Consequences we already apply: explicit status wins over `isStale`; a separation without a date
is preserved and logged, never guessed; a class's section is resolved by `section.externalId`
first; adviser history is frozen by SMART at year close because the adviser endpoint reflects
only the current sync (AT-F2).

## 2. What SMART already relies on (from your 2026-12-05 reply)

| Ref | Settled fact |
|---|---|
| AT-F2 | `advisedSectionId` is the EnrollPro section id; `/faculty/advisers` cannot backfill history. |
| AT-F4 | `/faculty` exposes `serviceStatus: "SEPARATED"` with `serviceReason: "DECEASED" \| "LEFT" \| null`; `departures[].reason` stays `RESIGNED \| LEFT`; ATLAS never pushes `SEPARATED` to EnrollPro. |
| AT-F5 | Explicit departures and explicit `serviceStatus` always win over `isStale`; omission is never a departure. |
| AT-F7 | `subjectCatalogVersion` is derived (`c<count>-<12hex>`). |
| AT-F8 | `QUARTERS` is supported upstream (`termIndex` 1..4); there is no term-format notification. |
| AT-Q11 | `coveredBy` shape, inclusive window, `ACTIVE` only on `/schedules/published`; early reclaim emits `ENDED`. |
| AT-F10 | The EnrollPro full sync always overwrites adviser columns. |
| AT-F11 | ATLAS owns no grades and no grade-entry permissions. |

---

## 3. Questions that only you can answer

### A. Separation dates

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| AT-R2-01 | `/faculty` has **no populated `serviceEffectiveDate`**; the key is absent on the non-active rows we inspected. Separations carry no date (only `serviceUntilDate` for `ON_LEAVE`). Is `departures[].on` the only date source for a separation? Should `/faculty` expose the separation date? | SMART suspends the account and archives classes on a separation. Without a date it preserves the teacher and logs `noDate` — which is currently every status-only separation. | |
| AT-R2-02 | When a date is available (`departures[].on` or a future `/faculty` field), is it the first day out of service or the last day in service? Date-only or UTC midnight? For a UTC+8 school, which local date does it represent? | SMART derives the term and the suspension date from it; an off-by-one changes the term. | |
| AT-R2-03 | `SEPARATED` with `serviceReason = null`: is that valid? If yes, should a consumer treat it as `LEFT`, or wait for a reason? | SMART currently maps null to `LEFT`. Confirm or correct. | |
| AT-R2-04 | We observed only `ACTIVE`, `ON_LEAVE`, `RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS` — no `SEPARATED`, no `TRANSFERRED`. Is `SEPARATED` deployed in this build? How do you represent a teacher who transfers to another school? | SMART must not archive a transfer as a resignation or a death. | |

### B. Death precedence

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| AT-R2-05 | If ATLAS has `serviceReason = DECEASED` and a later EnrollPro sync sends `LEFT`, does ATLAS overwrite its own `DECEASED`? | EnrollPro confirmed its own state is last-writer; SMART keeps `DECEASED` locally. ATLAS is the fallback signal, so it must not silently turn a death into a resignation. | |

### C. Rehire and identity

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| AT-R2-06 | AT-F6 says ATLAS matches by `externalId` (EnrollPro `teacherId`) first, then `employeeId`, and overwrites `employeeId` in place. If EnrollPro keeps `teacherId` but issues a new `employeeId` on rehire, does ATLAS keep one row or two? | SMART's decision is that a rehire gets a new `employeeId`; we need to know whether ATLAS keeps one row or two. | |
| AT-R2-07 | Which key should SMART store as the long-term teacher identity: `faculty.id`, `externalId`, or `employeeId`? We observed 18 negative placeholder `externalId`s and 19 missing `employeeId`s. Which of the three is never reused? | SMART currently resolves the adviser by ATLAS id and falls back to email. A reused id would attach history to the wrong teacher. | |

### D. Schedule and terms

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| AT-R2-08 | Is polling `GET /api/v1/runtime/context` the supported way to detect a `TRIMESTER` → `QUARTERS` switch? Recommended cadence? Is an event planned? When a school switches at rollover, do prior-year published schedules remain queryable with their original 1..3 term indexes? | SMART stays on 3 terms for now and needs advance warning before EnrollPro switches. | |

### E. Departure state

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| AT-R2-09 | For `departures[]`, is `on` the effective date (first day out) or the last day in? When does `state` move from `SCHEDULED` to `ACTIVE` — at 00:00 on `on`, or after a later sync? | SMART suspends on the date; a one-day shift changes the term and the audit trail. | |
| AT-R2-10 | Can a `SCHEDULED` departure be cancelled (e.g. rehire before the date)? If yes, does the row disappear, change `state`, or stay with a new reason? | SMART must reverse a scheduled suspension without guessing that absence means cancelled. | |

---

## 4. Decisions SMART has already made (no action needed, flag only if wrong)

- A rehire retains the same `employeeId`; the existing teacher row is reused and reactivated.
- 3 terms for now; 4 quarters is future scalability.
- Cover teachers may enter grades; ownership and history never move to the cover teacher.
- SMART never archives on `isStale` or on omission from `/faculty`.
- Death is a reason, never a status; `DECEASED` outranks `LEFT`/`RESIGNED`.
- Adviser history is frozen at year close; SMART does not expect a historical adviser feed.

---

**Signed off by (ATLAS):** ____________________ **Date:** __________
