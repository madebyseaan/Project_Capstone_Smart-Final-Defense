# Handoff — AIMS → SMART confirmation

| Field | Value |
|---|---|
| Direction | AIMS → SMART (scores) + SSO |
| Status | **ANSWERED 2026-12-05** (0 UNKNOWN) |
| Owner (AIMS) | AIMS team |
| Owner (SMART) | SMART team |
| Response due | answered 2026-12-05 |
| Rule | A missing score is not a zero. A course link is not inferred from names. |
| AI intake | Yes — the receiving AI verifies this document and replies in Section 8 |

AIMS owns quizzes, mastery analytics, and score publication. SMART imports published
scores into Term Assessment (TA) for the linked class. SMART owns the official grade.

> **ANSWERED 2026-12-05.** AIMS replied; see
> [AIMS_RESPONSE_2026-12-05.md](AIMS_RESPONSE_2026-12-05.md) and
> [AIMS_REVIEW_2026-12-05.md](AIMS_REVIEW_2026-12-05.md).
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
| C1 | Health | `GET /health` | `x-api-key` | on demand | [ ] |
| C2 | Course list | `GET /public/courses?teacherEmail=…&schoolYear=…&includeArchived=true` | `x-api-key` | on link/sync | [ ] |
| C3 | Course scores | `GET /public/courses/:courseId/scores` | `x-api-key` | every sync | [ ] |
| C4 | Teacher link | SMART stores `ClassAssignment.aimsCourseId` | — | manual/link | [ ] |
| C5 | SSO assertion | AIMS → SMART identity assertion (`aimsUserId`) | assertion | on login | [ ] |

**If any row is wrong, write the correction in Section 8.**

---

## 2. Ownership of truth

| Field | SMART believes the owner is | SMART currently does | Confirm |
|---|---|---|---|
| Course identity | AIMS (`courseId`) | stores on the class assignment | [ ] |
| Quiz score | AIMS | pulls published scores | [ ] |
| Student identity in AIMS | EnrollPro / SMART (LRN) | matches by LRN / `enrollproId` | [ ] |
| Section membership | EnrollPro / ATLAS | does not re-derive from AIMS | [ ] |
| Term Assessment grade | SMART | imports AIMS score as TA | [ ] |
| Official quarterly grade | SMART | never written by AIMS | [ ] |
| Course ↔ class link | SMART admin / teacher | explicit, not name-matched | [ ] |

---

## 3. Assumptions SMART makes today

| # | Assumption | If false, what breaks |
|---|---|---|
| A1 | A course is linked to one `ClassAssignment` explicitly. | Scores import into the wrong class or not at all. |
| A2 | Scores are per course and per student; student identity is LRN/EnrollPro id. | A transferred or renamed learner gets another learner's score. |
| A3 | Only published scores are returned; missing means not published, not zero. | Blank TA becomes zero and the learner fails. |
| A4 | AIMS school year and term labels match SMART's SY and T1–T3. | Scores land in the wrong term. |
| A5 | AIMS scores map to TA only; WW/PT stay teacher-entered. | A quiz overwrites a written-work grade. |
| A6 | Re-pulling is idempotent; edits and retractions are visible. | Old scores persist after a correction. |
| A7 | AIMS membership derives from EnrollPro/ATLAS and may lag. | A new learner has no scores, or a moved learner keeps old ones. |
| A8 | Archived courses remain readable with `includeArchived=true`. | Historical grades cannot be rebuilt. |
| A9 | `x-api-key` is the only credential; no per-teacher scoping. | A leaked key reads all courses. |
| A10 | AIMS never writes SMART grades directly. | Two writers, no audit trail. |

---

## 4. Edge-case questions (answer each)

**Course and class**

- **AI-Q1** When ATLAS reassigns a class to another teacher, does the AIMS course follow the
  class, the teacher, or stay where it is?
- **AI-Q2** Can one class have multiple AIMS courses (per term, per component)?
- **AI-Q3** Can a course contain learners who are not in SMART's section? What should SMART
  do with those scores?
- **AI-Q4** What happens to a course when a section is renamed, merged, or dissolved?

**Scores**

- **AI-Q5** Are scores normalized 0–100 or raw points? Where is the max stored?
- **AI-Q6** What does "published" mean? Can a score be retracted after publication?
- **AI-Q7** Can a quiz id be reused? What is the stable score identity?
- **AI-Q8** What happens when a score is edited after SMART imported it? How does SMART
  detect the change?
- **AI-Q9** Is a missing learner in the payload "no score" or "zero"? Please state explicitly.
- **AI-Q10** How are deleted learners, dropped learners, and transferees represented?

**Time and sync**

- **AI-Q11** Which timezone are submission timestamps in?
- **AI-Q12** Are scores term-scoped? How is a quiz assigned to T1/T2/T3?
- **AI-Q13** Is there a webhook for published scores, or is pull the only option?
- **AI-Q14** What are the rate limits and pagination rules? Can a response be partial?
- **AI-Q15** Is there an idempotency key for re-pulls, or is the course snapshot atomic?

---

## 5. What SMART exposes to AIMS

| Endpoint | Purpose | Auth | Confirm |
|---|---|---|---|
| `GET /api/integration/status` | integration health | JWT | [ ] |
| SSO landing | AIMS → SMART session | assertion | [ ] |

---

## 6. What we will do with the answers

- Confirmed assumptions become import tests (missing ≠ zero, retraction, reassignment).
- Corrected assumptions become contract-change entries in `README.md`.
- Until answered, AIMS import stays manual and never silently fills a blank.

---

## 7. Evidence to attach

- One sample `/public/courses` payload and one `/public/courses/:id/scores` payload
  (redact names/LRNs).
- The score semantics: normalized vs raw, max, missing vs zero.
- A statement of what happens to a course on teacher reassignment.

---

## 8. Response (fill this in)

**AI reply format — one row per ID, no prose:**
`| AI-Q9 | CONFIRMED | Missing learner = no score, never zero. | src/.../scores.ts:64 | AIMS-AI | 2026-12-05 |`

| Question | Confirmed? | Correction / answer | Evidence | By | Date |
|---|---|---|---|---|---|
| C1–C5 | | | | | |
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
| AI-Q1 | | | | | |
| AI-Q2 | | | | | |
| AI-Q3 | | | | | |
| AI-Q4 | | | | | |
| AI-Q5 | | | | | |
| AI-Q6 | | | | | |
| AI-Q7 | | | | | |
| AI-Q8 | | | | | |
| AI-Q9 | | | | | |
| AI-Q10 | | | | | |
| AI-Q11 | | | | | |
| AI-Q12 | | | | | |
| AI-Q13 | | | | | |
| AI-Q14 | | | | | |
| AI-Q15 | | | | | |

**Signed off by (AIMS):** ____________________  **Date:** __________

**Signed off by (SMART):** ____________________  **Date:** __________
