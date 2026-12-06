# SMART → EnrollPro — contract round 2 (one-pass confirmation)

**From:** SMART
**To:** EnrollPro
**Date:** 2026-12-05
**Scope:** EnrollPro integration feeds + personnel status. AIMS questions are in a separate
file, `AIMS_CONTRACT_ROUND2_2026-12-05.md`.
**Purpose:** close the remaining unknowns in one pass so SMART never has to guess.

> **Correction (2026-12-06):** SMART's rehire assumption in this document ("a rehire gets a new
> `employeeId`") is withdrawn. A rehire retains the same `employeeId`; the existing `Teacher`
> row must be reused and reactivated. See `REALIGNMENT_PLAN_2026-12-05.md` D4.

**How to answer:** write in the `Answer` column. Short answers are fine. If something is
unknown or not built yet, write `UNKNOWN` or `NOT PLANNED` — that is a valid answer and better
than a guess. If a question is out of scope, write `OUT OF SCOPE`.

---

## 1. What SMART observed directly from your live feeds (no reply needed — flag only if we
misread)

Read-only GETs on 2026-12-05. This is what we will assume unless you correct it.

| Observation | Value |
|---|---|
| `/integration/v1/faculty?includeInactive=true` rows | 46 |
| `serviceStatus` distribution | `ACTIVE` 40, `ON_LEAVE` 3, `RETIRED_RESIGNED` 3 |
| `serviceReason` distribution | all `null` (46) |
| Non-active rows missing `serviceEffectiveDate` | 0 |
| `portalActive` distribution | `true` 22, `false` 24 — including 18 `ACTIVE` rows with `false` |
| `/default/smart/students` rows | 122 |
| SMART students feed keys | `dropOutDate, dropOutReason, enrolledAt, enrollmentApplicationId, enrollmentStatus, eosyStatus, extensionName, firstName, fullName, gradeLevel, isPendingLrn, lastName, lrn, middleName, schoolYear, section, transferOutDate` — **no numeric learner id** |
| `/integration/v1/sections` (active year) | 12 rows, 12 unique numeric ids |
| Section id overlap across years | 0 between 2025-2026, 2024-2025, 2023-2024 |
| `/integration/v1/school-year` | `termFormat: "TRIMESTER"`, `T1..T3`, `term4Start/End: null` |

## 2. What SMART already relies on (from your 2026-12-05 reply)

| Ref | Settled fact |
|---|---|
| EP-F1 | `/learners` includes `OFFICIALLY_ENROLLED`, `DROPPED`, `TRANSFERRED_OUT`; excludes `PENDING_CONFIRMATION`, `REMEDIAL_HOLD`, `FOR_REVISION`, `ARCHIVED_NO_SHOW`. Absence is not a lifecycle event. |
| EP-F2 | Numeric learner `id` is stable across years and never reused. `/learners` exposes it. |
| EP-F3 | No feed-readable section-move date. `transferLearner` updates the enrollment in place. |
| EP-F4 | `DECEASED` is not a learner drop-out reason; notes are not exposed. |
| EP-F5 | Death is recorded as `DROPPED_OUT` / `DROPPED` / `OTHER` + notes. |
| EP-F6 | Pending-status learners are read per section via `GET /sections/:id/learners`. |
| EP-F8 | Personnel status is last-writer; a later ATLAS `RESIGNED`/`LEFT` can clear `DECEASED`. |
| EP-F9 | No section merge/split; reassignment overwrites in place; deletion refused while enrollments exist. |
| EP-F13 | `/school-year` returns `termFormat` and ordered term dates. |

---

## 3. Questions that only you can answer

### A. Learner movement

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| EP-R2-01 | Will EnrollPro expose a per-enrollment section assignment date? Acceptable shapes: `sectionAssignedAt` on `/learners` and `/sections/:id/learners`, a `GET /sections/:id/moves` history, or an event. If not planned, say `NOT PLANNED`. | SMART cannot split SF9/SF5 attendance and grades across a mid-year move without it. Current behavior: no split. | |
| EP-R2-02 | After `transferLearner`, does `GET /sections/:oldSectionId/learners` still return that learner for the same school year, or only the new section? | Decides whether SMART can reconstruct the old membership after an in-place move. | |

### B. Death (learner)

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| EP-R2-03 | Will `DECEASED` be added to the learner drop-out reason vocabulary, or will `dropOutInterventionNotes` be exposed on `/learners` or the SMART students feed? | Today death is indistinguishable from `OTHER`. If no, SMART records it locally (registrar-only, with a date). | |
| EP-R2-04 | Will a manually set `SEPARATED (DECEASED)` survive a later ATLAS `RESIGNED`/`LEFT` event? EP-F8 says no. Is a fix planned, and by when? | If not, SMART owns the death flag permanently (personnel and learner). | |

### C. Personnel and accounts

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| EP-R2-05 | What exactly does `portalActive` mean relative to `isActive` and `serviceStatus`? We observed 18 `ACTIVE` teachers with `portalActive: false`. Which field should SMART use to disable login? | SMART decides access from `serviceStatus` + departure records today. `portalActive` currently looks unrelated to service state, so we do not use it. | |
| EP-R2-06 | We observed only `ACTIVE`, `ON_LEAVE`, `RETIRED_RESIGNED` — no `SEPARATED`, `TRANSFERRED`, or `DROPPED_FROM_ROLLS`. Is `SEPARATED` deployed? Does `TRANSFERRED` still exist? Is `SEPARATED` with `serviceReason = null` valid, and what should it mean? | SMART maps each value to a reason and an account action; unknown values are ignored. | |
| EP-R2-07 | Rehire: ATLAS already sent you E1–E5. SMART's decision is **a rehire gets a new `employeeId` and a new teacher row (no history merge)**. Does EnrollPro reuse `teacherId` on rehire, issue a new one, or both? | SMART keys teacher history by `employeeId`; a reused id would merge two employments. | |

### D. Adviser and terms

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| EP-R2-08 | Is `advisorySectionId` stable across a section rename, null when there is no advisory, and never pointing at an archived section? | SMART matches the adviser to a section by this id first. | |
| EP-R2-09 | Can `termFormat` switch from `TRIMESTER` to `QUARTERS` **mid-school-year**? If yes, what happens to already-issued T1–T3 terms, dates, and published schedules? If no, confirm the switch only happens at school-year rollover. When `QUARTERS` is active, is `identity` always `T1..T4` and `order` `1..4`? | SMART is 3-term today; a mid-year switch would leave stored term locks and SF9/SF10 columns out of step. | |

---

## 4. Decisions SMART has already made (no action needed, flag only if wrong)

- Death is a **reason, never a status**; SMART records it locally with an effective date, registrar-only.
- Rehire retains the same `employeeId`; the existing teacher row is reused and reactivated.
- 3 terms for now; 4 quarters is future scalability, not in this release.
- Cover teachers may enter grades; the returning owner sees the recorded scores.
- SMART never deletes learners because they are absent from a filtered feed.

---

**Signed off by (EnrollPro):** ____________________ **Date:** __________

AIMS questions live in [AIMS_CONTRACT_ROUND2_2026-12-05.md](AIMS_CONTRACT_ROUND2_2026-12-05.md).
