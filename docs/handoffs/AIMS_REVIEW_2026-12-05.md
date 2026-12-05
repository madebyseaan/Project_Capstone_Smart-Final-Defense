# AIMS reply — SMART review (2026-12-05)

| Field | Value |
|---|---|
| Reply | [AIMS_RESPONSE_2026-12-05.md](AIMS_RESPONSE_2026-12-05.md) |
| Verified against | AIMS working tree, Prisma schema, controllers/services, live probe |
| Reviewed by | SMART side (static read of SMART code only, no edits) |
| Status | **ANSWERED — 0 UNKNOWN** |

## Tally

| Block | Confirmed | Corrected | Unknown |
|---|---:|---:|---:|
| Connections (C1–C5) | 1 | 4 | 0 |
| Assumptions (A1–A10) | 4 | 6 | 0 |
| Questions (AI-Q1–Q15) | 8 | 7 | 0 |
| **Total** | **13** | **17** | **0** |

---

## 1. What changes for SMART

### P0 — a teacher reassignment orphans the AIMS course link

AIMS confirms the course follows the **class** (section + subject), and a permanent reassignment
updates `teacherId` in AIMS in place. SMART stores `aimsCourseId` on the **ClassAssignment**.

When a teacher leaves or is reassigned, SMART archives the old assignment and creates the successor
without copying `aimsCourseId`. The AIMS course still exists, but the successor's class record has
no link, so scores stop importing.

This is now a live interaction with the `SEPARATED` work: the departure archives the class
correctly, but the replacement teacher inherits no AIMS link.

**Action:** migrate `aimsCourseId` from the archived assignment to the successor (and clear it on
the archived row so the sync does not double-pull). Cover is unaffected: ownership stays with the
owner.

### P1 — `enrollproId` is not a safe student key

AIMS says rows carry `userId` (stable UUID), `studentName`, `studentEmail`, `enrollproId`.
It explicitly says `enrollproId` is **year-scoped / non-unique**, and **LRN is not in the payload**.

SMART's `AimsScore` sync matches by `enrollproId` through `Student.enrollproId @unique`
(`aimsScoreSync.ts:167-171`). That is stricter than AIMS's guarantee. If the same numeric id is
reused across years, a score can land on the wrong learner.

**Action:** prefer the AIMS `userId` (store it on the student) or match `enrollproId + schoolYear`
/ section. Keep the live EP fallback, but do not assume global uniqueness.

### P1 — `termIndex` is the grade-time term, not the assessment's term

AIMS stamps `termIndex` from the **active EnrollPro term when the score was graded**. It is not the
term the quiz belongs to, and it can be `null`.

SMART treats `row.termIndex` as authoritative (`aimsScoreSync.ts:148-150`). A T1 quiz graded late,
during T2, lands in T2. That is a real grading error, not an edge case.

**Action:** decide the policy — accept AIMS `termIndex`, or derive from `gradedAt`, or let the
teacher override. AIMS cannot supply the work's term today.

### P1 — retakes are keyed by `submissionId`, which SMART ignores

AIMS has no unique constraint on submissions. Retakes create rows; the stable identity is
`submissionId` (or `assessmentId + userId + attemptNumber`, which can renumber).

SMART's `AimsScore` is unique by `(classAssignmentId, studentId, assessmentId)` and keeps the
higher `attemptNumber` (`aimsScoreSync.ts:85-90,213-219`). If attempt numbers renumber, the wrong
attempt wins.

**Action:** add `submissionId` to `AimsScore`, dedupe by it, and keep the latest graded attempt.

### P1 — section merge/dissolve breaks AIMS history

AIMS stale-archives the course on merge/dissolve, does **not** transfer grades, and archived-course
scores return 404. A section merge is already a known SMART gap; AIMS cannot recover the history.

**Action:** block or warn on section merge when linked AIMS courses exist, and keep the last
imported snapshot.

### P2 — archived and dropped data disappears

`/scores` hard-codes `archived:false`, so archived-course scores are unreachable. Dropped/transferred
learners become archived enrollments and are excluded from the feed; historical scores disappear
with no tombstone.

SMART retains **imported** `AimsScore` rows, but an unimported score is swept when its assessment
disappears. There is no way to rebuild an archived course from AIMS.

**Action:** treat SMART's imported rows as the historical record; do not expect AIMS to replay.

### P2 — SSO and health wording

- **C5:** AIMS uses an HMAC launch code + `POST /integrations/smart/sso/exchange` with client
  id/secret, not an `aimsUserId` assertion. SMART already implements the exchange flow
  (`services/aimsSsoService.ts:106-123`); the handoff wording was wrong. Verify
  `AIMS_SSO_EXCHANGE_URL` / `AIMS_SSO_CLIENT_SECRET` are set.
- **C1:** the health path is `/api/v1/health`; `AIMS_URL` must include `/api/v1` (the dev default
  does). `GET /health` serves the SPA.

---

## 2. Already compatible

| Item | SMART evidence |
|---|---|
| `/scores` payload is `{ course, weights, rows }`; no `students` / `averageScore` | `schemas/aims.ts`, `aimsClient.ts:47-88` |
| Per-assessment rows tagged `WW`/`PT`/`QA` + weights | `aimsImport.ts` aggregates to TA |
| Missing learner = no row = no score | `aimsScoreSync.ts` skips unmatched; no zero fill |
| Term not filtered on pull; all rows fetched | `aimsScoreSync.ts:129-131` |
| `x-api-key`, school-wide, no per-teacher scope | `aimsClient.ts` |
| No AIMS writes to SMART grades | `aimsImport.ts`, `aimsClient.ts` |
| UTC ISO timestamps | client parses ISO |
| Pull only; no webhook | sync loop |
| No pagination / rate limit | scores pulled as a full array |
| Explicit course UUID link, no name inference | `ClassAssignment.aimsCourseId` |

---

## 3. Follow-ups for AIMS

| # | Ask | Why |
|---|---|---|
| A1 | Expose the assessment's own term, or confirm grade-time `termIndex` is final | Late grading moves scores to the wrong term |
| A2 | Confirm `submissionId` stability and whether `attemptNumber` can renumber | Retake dedupe |
| A3 | Confirm `enrollproId` uniqueness per learner/year | Student matching |
| A4 | Keep archived-course scores readable, or provide a historical export | Rebuild after merge/archive |
| A5 | Confirm `userId` is stable across years and sections | Better student key than `enrollproId` |

---

## 4. Recommended next step (no code)

1. Migrate `aimsCourseId` on successor assignments — highest impact, directly affects the
   `SEPARATED` flow just implemented.
2. Add `submissionId` to `AimsScore` and dedupe by it.
3. Decide the term policy (`termIndex` vs `gradedAt` vs teacher override).
4. Prefer AIMS `userId` over `enrollproId` for student identity.

Tracker: `README.md` → AIMS = **ANSWERED**.
