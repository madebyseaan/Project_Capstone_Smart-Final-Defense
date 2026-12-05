# SMART → AIMS — contract round 2 (focused confirmation)

**From:** SMART
**To:** AIMS (public API owner)
**Date:** 2026-12-05
**Scope:** `GET /public/courses`, `GET /public/courses/:id/scores`
**Purpose:** close the remaining unknowns in one pass so SMART never has to guess. This is the
only AIMS ask; EnrollPro/ATLAS questions are in separate files.

**How to answer:** write in the `Answer` column. Short answers are fine. If something is
unknown or not built yet, write `UNKNOWN` or `NOT PLANNED` — that is a valid answer and better
than a guess. If a question is out of scope, write `OUT OF SCOPE`.

---

## 1. What SMART consumes today

`GET /public/courses` → course `{ id, name, code, subject, gradeLevel, sectionName, schoolYear,
archived, teacherEmail?, teacherName?, studentCount? }`.

`GET /public/courses/:id/scores` → `{ course, weights: { ww, pt, qa }, rows[] }` where each row is
`{ submissionId, userId, studentName, studentEmail, enrollproId, assessmentId, quizId, quizTitle,
type, category, isRemedial, sourceQuizId, forStudentId, passingScore, score, maxPoints,
pointsEarned, status, attemptNumber, startedAt, submittedAt, gradedAt, termIndex }`.

Live observation on 2026-12-05:

- `/public/courses` returned 137 courses.
- Every sampled `/scores` returned `rows: []`, so no graded submission was available to inspect.
- The course object carries `sectionName` only — no EnrollPro `sectionId` / `externalId`.
- `weights` and `course.gradingWeights[]` were both present on the course payload.

## 2. What SMART already does (flag only if wrong)

- Matches the learner by numeric `enrollproId` first, then by the stored AIMS `userId`.
- Binds `userId` once; a different UUID for the same student is logged and **not** overwritten.
- Keeps **one** score row per `(classAssignment, student, assessmentId)` and stores the winning
  attempt's `submissionId` as provenance.
- Picks the highest `score` among `GRADED`/`RETURNED` rows, tie-break latest `gradedAt`.
- Recomputes the DepEd grade from `pointsEarned`/`maxPoints`; it never trusts an AIMS-computed grade.
- Does not clear a course link on a 404 alone.

---

## 3. Questions

| ID | Question | Why it matters | Answer |
|---|---|---|---|
| AIMS-R2-01 | When a school uses `QUARTERS`, is `termIndex` `1..4`? How should a consumer that supports 3 terms treat a `4`? | SMART rejects `termIndex=4` today (`z.max(3)`), which rejects the whole course payload, not just Q4. | |
| AIMS-R2-02 | Is `submissionId` stable across a regrade? Can a submission be deleted and re-created with a new id? Is it unique globally or per course? | SMART stores it as provenance; a reused id would make history ambiguous. | |
| AIMS-R2-03 | Confirm the gradebook rule: highest `score` among `GRADED`/`RETURNED` attempts, or the latest attempt? | SMART currently keeps the highest score. If the gradebook shows the latest instead, SMART prints a different grade than AIMS. | |
| AIMS-R2-04 | Can `status` be anything other than `GRADED` / `RETURNED` (e.g. `PENDING`, `EXCUSED`, `MISSING`)? | The Zod enum rejects unknown values, which fails the whole course payload. | |
| AIMS-R2-05 | Is `userId` stable across school years and sections? Does it change on LRN correction, re-enrollment, or account merge? | SMART binds it once; a changed UUID is treated as a conflict and needs manual review. | |
| AIMS-R2-06 | Will the course payload expose the EnrollPro section id (`sectionId` / `externalId`)? | Today the link is verified only by teacher selection and name/grade/year, which is ambiguous after a section rename. | |
| AIMS-R2-07 | `/scores` returns 404 for an archived course. Is 404 used for anything else (deleted, unauthorized, wrong key, wrong school year)? How can a consumer distinguish? | SMART does not clear a course link on 404 without confirmation. | |
| AIMS-R2-08 | Which weights are authoritative: `weights.ww/pt` or `course.gradingWeights[]`? Does `score` always normalize to 0–100? | SMART reads `weights` for display and recomputes from raw points; a different authority would change the ledger. | |
| AIMS-R2-09 | Remedial rows: should `isRemedial`/`sourceQuizId`/`forStudentId` be imported as a separate assessment, or replace the original score? | SMART imports them as separate assessments, so the original stays visible for SF10 remediation. | |
| AIMS-R2-10 | Is `gradedAt` UTC? Is `termIndex` authoritative over `gradedAt` for term placement? What does `termIndex: null` mean now? | SMART trusts `termIndex`, then bins by `gradedAt` against term end dates. | |

---

**Signed off by (AIMS):** ____________________ **Date:** __________
