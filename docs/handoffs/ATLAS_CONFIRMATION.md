# Handoff — ATLAS → SMART confirmation

| Field | Value |
|---|---|
| Direction | ATLAS → SMART (read-only) |
| Status | **ANSWERED 2026-12-05** (2 UNKNOWN, 1 N/A) |
| Owner (ATLAS) | ATLAS team |
| Owner (SMART) | SMART team |
| Response due | answered 2026-12-05 |
| Rule | A teacher missing from a feed is not a resignation. We will not infer departure. |
| AI intake | Yes — the receiving AI verifies this document and replies in Section 8 |

ATLAS owns teaching load and scheduling. SMART consumes it to create class assignments,
schedules, and cover. SMART owns grades and attendance.

> **ANSWERED 2026-12-05.** ATLAS replied; see
> [ATLAS_RESPONSE_2026-12-05.md](ATLAS_RESPONSE_2026-12-05.md) and
> [ATLAS_REVIEW_2026-12-05.md](ATLAS_REVIEW_2026-12-05.md).
> Sections 3–4 below are the original questionnaire. Where the reply says `CORRECTED`,
> the reply wins.

> **AI-to-AI note — both teams use AI.** This document is written to be ingested by the
> receiving system's AI assistant. It must verify every row against its own code, schema,
> database, and live API — never from memory or training data — and reply in Section 8
> using `CONFIRMED`, `CORRECTED`, or `UNKNOWN`, with evidence (`path:line`, endpoint output,
> schema, or screenshot). If it cannot verify a row, it must write `UNKNOWN` and state what
> it needs. Do not rewrite Sections 1–7. A human still signs off.

Please answer **Section 8 only**.

---

## 1. Connection we believe exists

| # | Link | What SMART calls | Auth | Cadence | Confirm |
|---|---|---|---|---|---|
| C1 | Faculty | `GET /faculty?schoolId=…` | Bearer | every sync | [ ] |
| C2 | Advisers | `GET /faculty/advisers?schoolId=…&schoolYearId=…` | Bearer | every sync | [ ] |
| C3 | Effective load | `GET /faculty-assignments/effective?schoolId=…&schoolYearId=…` | Bearer | every sync | [ ] |
| C4 | Subjects | `GET /subjects?schoolId=…` | Bearer | every sync | [ ] |
| C5 | Published schedule | `GET /schools/:schoolId/school-years/:syId/schedules/published?termIndex=…` | Bearer | 5 min / per term | [ ] |
| C6 | Schedule events | `GET /integration/smart/schedule-events` (signed) | signature | 5 min poll | [ ] |
| C7 | Schedule resync | `GET /integration/smart/schedule-events/resync` | signature | recovery | [ ] |
| C8 | Runtime context | `GET /runtime/context?schoolId=…&verifyUpstream=true` | Bearer | on boot | [ ] |

**If any row is wrong, write the correction in Section 8.**

---

## 2. Ownership of truth

| Field | SMART believes the owner is | SMART currently does | Confirm |
|---|---|---|---|
| Teacher identity | ATLAS / EnrollPro (`employeeId`) | matches by `employeeId` | [ ] |
| Teaching load (teacher × subject × section) | ATLAS | upserts `ClassAssignment` | [ ] |
| Schedule (day/time/room/term) | ATLAS | mirrors per term | [ ] |
| Subject classification | ATLAS declares, SMART stores | `subjectCatalogVersion`, `effectiveFrom` | [ ] |
| Advisership | EnrollPro | ATLAS is last writer, never clears | [ ] |
| Employment status / departure | ATLAS (future) + SMART admin | explicit event, never inferred | [ ] |
| Temporary cover (`coveredBy`) | ATLAS | ownership stays with the owner | [ ] |
| Grades / attendance | SMART | never written by ATLAS | [ ] |

---

## 3. Assumptions SMART makes today

| # | Assumption | If false, what breaks |
|---|---|---|
| A1 | `employeeId` is stable and unique for a person's whole service. | A rehire or correction creates a second teacher and splits history. |
| A2 | `/faculty-assignments/effective` is the authoritative annual load. | SMART creates or archives the wrong classes. |
| A3 | A teacher absent from `/faculty` may be a feed gap, not a departure. | Mass suspension (already happened; now guarded). |
| A4 | Departure must be explicit: status + `effectiveDate`. | Resignation, retirement, transfer, and outage look identical. |
| A5 | `coveredBy` is temporary; ownership and grades never move to the cover teacher. | Cover teacher is treated as owner, or grades move. |
| A6 | `/faculty/advisers` mirrors EnrollPro and may lag; ATLAS never clears. | A resigned adviser stays on SF9 indefinitely. |
| A7 | Published schedules are term-indexed (T1–T3) and revision-marked monotonically. | SMART applies an older revision over a newer one. |
| A8 | A mid-term reassignment archives the old class and links a successor. | Successor sees no class; old class stays active. |
| A9 | Subject classification is ATLAS-owned and year-effective. | Weights/rotation apply to the wrong school year. |
| A10 | ATLAS retires or archives; it does not hard-delete. | SMART keeps assignments that no longer exist upstream. |

---

## 4. Edge-case questions (answer each)

**Employment lifecycle**

- **AT-Q1** What is the full `employmentStatus` vocabulary today? Is `RESIGNED`, `RETIRED`,
  `TRANSFERRED`, `DECEASED`, or `ON_LEAVE` available, with an effective date?
- **AT-Q2** If a teacher resigns mid-year, do they disappear from `/faculty` immediately, at
  the effective date, or at year end?
- **AT-Q3** If a teacher dies, what does ATLAS send, and when?
- **AT-Q4** Can a teacher return after resignation or retirement? Same `employeeId`?
- **AT-Q5** Can an `employeeId` be corrected? Is the old value exposed anywhere?

**Load and reassignment**

- **AT-Q6** On a mid-term reassignment, does the old row remain in
  `/faculty-assignments/effective`, or is it replaced? Is the successor visible immediately?
- **AT-Q7** Can one subject-section be split between two teachers (co-teaching, shared load)?
- **AT-Q8** Can a teacher own a class with no schedule entry, or a schedule with no load?
  Which is authoritative?
- **AT-Q9** What happens when a class has no successor? Does ATLAS send an empty teacher, or
  omit the row?
- **AT-Q10** Does ATLAS validate teaching-load limits, room conflicts, or overlapping
  schedules? Or is that SMART's responsibility?

**Cover and advisership**

- **AT-Q11** How exactly is `coveredBy` represented, and what are its start/end semantics?
- **AT-Q12** Can a cover teacher enter grades? If not, should SMART block it or route it
  through the owner? (Product decision.)
- **AT-Q13** Does ATLAS ever send `adviserId = null`? If EnrollPro clears an adviser, when
  does ATLAS reflect it?
- **AT-Q14** Is advisership in ATLAS a mirror of EnrollPro, or can ATLAS originate a change?

**Schedule and subjects**

- **AT-Q15** Can a published schedule be withdrawn or replaced? Are revision markers
  monotonic?
- **AT-Q16** Can a subject be renamed or recoded mid-year? Does `subjectCatalogVersion`
  change with it?
- **AT-Q17** Are term dates owned by ATLAS or EnrollPro? Which endpoint is authoritative?
- **AT-Q18** What is the exact meaning of `isStale` and `isActiveForScheduling`?

---

## 5. What SMART exposes to ATLAS

| Endpoint | Purpose | Auth | Confirm |
|---|---|---|---|
| `GET /api/integration/atlas/my-teaching-load` | current teacher load | JWT | [ ] |
| `GET /api/integration/schedule/refresh` | force schedule refresh | JWT | [ ] |
| `GET /api/integration/schedule/draft` | draft schedule read | service | [ ] |
| `GET /api/integration/status` | integration health | JWT | [ ] |

---

## 6. What we will do with the answers

- Confirmed assumptions become tests and guardrails.
- Corrected assumptions become contract-change entries in `README.md`.
- Until answered, SMART keeps departure explicit and does not infer from feed absence.

---

## 7. Evidence to attach

- One sample `/faculty` row and one `/faculty-assignments/effective` row (redact names).
- The employment-status vocabulary.
- A statement of how `coveredBy` is created and closed.
- Confirmation of the schedule revision rules.

---

## 8. Response (fill this in)

**AI reply format — one row per ID, no prose:**
`| AT-Q1 | CORRECTED | employmentStatus includes RESIGNED with effectiveDate. | src/.../faculty.ts:120 | ATLAS-AI | 2026-12-05 |`

| Question | Confirmed? | Correction / answer | Evidence | By | Date |
|---|---|---|---|---|---|
| C1–C8 | | | | | |
| A1 | | | | | |
| A2 | | | | | |
| A3 | | | | | |
| A4 | | | | | |
| A5 | | | | | |
| A6 | | | | | |
| A7 | | | | | |
| A8 | | | | | |
| A9 | | | | | |
| A10 | | | | | |
| AT-Q1 | | | | | |
| AT-Q2 | | | | | |
| AT-Q3 | | | | | |
| AT-Q4 | | | | | |
| AT-Q5 | | | | | |
| AT-Q6 | | | | | |
| AT-Q7 | | | | | |
| AT-Q8 | | | | | |
| AT-Q9 | | | | | |
| AT-Q10 | | | | | |
| AT-Q11 | | | | | |
| AT-Q12 | | | | | |
| AT-Q13 | | | | | |
| AT-Q14 | | | | | |
| AT-Q15 | | | | | |
| AT-Q16 | | | | | |
| AT-Q17 | | | | | |
| AT-Q18 | | | | | |

**Signed off by (ATLAS):** ____________________  **Date:** __________

**Signed off by (SMART):** ____________________  **Date:** __________
