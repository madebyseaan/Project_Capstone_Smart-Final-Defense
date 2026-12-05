# Final follow-up round — EnrollPro, ATLAS, AIMS

| Field | Value |
|---|---|
| Date | 2026-12-05 |
| Status | **FINAL — one reply per system, no further rounds** |
| Applies to | EnrollPro, ATLAS, AIMS |
| Purpose | Close the remaining questions that block SMART implementation |
| Rule | Answer only your section. One row per ID. Evidence or `UNKNOWN`. |

This is the last question set. It contains only what is still unresolved after your first reply.
When you answer this, SMART will implement; it will not ask again.

## Copy-paste message

> Hi team — this is our final question set. Please read only your system's section, answer in one
> pass, and create `<SYSTEM>-FINAL-REPLY.md` in your repository. Use `CONFIRMED`, `CORRECTED`, or
> `UNKNOWN` with evidence. This closes the contract; we won't ask again. Thank you.

---

## How to reply

1. Read **only your system's section** below.
2. Create a new file in your own repository:
   - EnrollPro → `ENROLLPRO-FINAL-REPLY.md`
   - ATLAS → `ATLAS-FINAL-REPLY.md`
   - AIMS → `AIMS-FINAL-REPLY.md`
3. Copy the reply table from your section and fill it in. Do not rewrite the questions.
4. Use exactly one status per row:
   - `CONFIRMED` — verified against code/schema/live API today
   - `CORRECTED` — the question's premise is wrong; the answer states the correct behaviour
   - `UNKNOWN` — cannot verify; name the owner and what is needed
5. Attach evidence: `path:line`, endpoint + sample output, schema/table, or screenshot.
6. Add a human sign-off line at the bottom.

**Do not answer another system's section.** If a question belongs to another system, write
`NOT OURS — <system>` and stop.

---

## Shared definitions (so we stop arguing)

| Term | Meaning |
|---|---|
| **Status** | Where the record is now (enrolled / separated / active / dropped). |
| **Reason** | Why it changed (deceased / left / transferred / promoted). A reason is never a status. |
| **Stable id** | A value that survives renames, corrections, and years. Names and LRNs are labels. |
| **Event** | An explicit change with an effective date. Absence from a feed is not an event. |
| **Filtered feed** | A feed that intentionally omits records. Absence from it proves nothing. |

---

# 1. EnrollPro — read this if you are EnrollPro

Your first reply is accepted. These are the remaining decisions.

## EP-F1 — Full-status learner feed (P0, blocks the biggest fix)

SMART currently calls `GET /api/integration/v1/learners?schoolYearId=…`. Your reply says the
active-year learner feed contains only `OFFICIALLY_ENROLLED` non-draft records, and that
`PENDING_CONFIRMATION`, `REMEDIAL_HOLD`, `FOR_REVISION`, `DROPPED`, `TRANSFERRED`, and
`ARCHIVED_NO_SHOW` are absent by design.

**Question:** Does `/api/integration/v1/learners` have that same filter?

- If **yes**, provide an endpoint (or add `includeNonOfficial=true`) that returns every learner
  with a current-year enrollment record and their status. SMART needs this to stop marking
  legitimate learners as `TRANSFERRED`.
- If **no**, state exactly what `/learners` returns that the SMART feed omits.
- If no such endpoint can be added, state the exact rule SMART should use to distinguish
  "left the school" from "filtered out of the feed."

## EP-F2 — LRN correction detection (P0)

You confirmed the numeric learner `id` is stable and the previous LRN is not exposed.

**Question:** Which field changes when an LRN is corrected (`updatedAt`? audit log? a dedicated
event)? How can SMART detect the correction without matching by LRN?

**Confirm:** SMART should upsert by numeric learner `id` and update the LRN on that row.

**Also confirm:** the numeric learner `id` is stable across school years and is never reused for
another learner.

## EP-F3 — Section move effective date (P0)

You confirmed a mid-year section move updates the existing enrollment record's `sectionId` in
place, and the old membership is not retained as a separate row.

**Question:** What field carries the move date? Is it only in the audit log, or is there a
`sectionStartDate` / `movedAt` value SMART can read?

**Why:** SMART must split attendance and SF9 at the move date. Without a date, it can only guess.

## EP-F4 — Death as a reason (P1, blocks SF2/SF4)

DepEd's 2025 LIS memos rename the **reason** "Death" to "Deceased". Your reply says EnrollPro has
no death reason and records `DROPPED_OUT` + `OTHER` + free text.

**Question:** Will EnrollPro add `DECEASED` to the drop-out reason enum?

If not:
- What exact field carries the free-text reason?
- Does that field survive the lifecycle feed and the SMART feed?
- How should SMART print "Deceased" on SF2/SF4 when the reason is `OTHER`?

## EP-F5 — Death fields (P1)

On a learner death, confirm exactly what is set:

- `EosyStatus` (expected `DROPPED_OUT`)
- `LearnerStatus` (expected `DROPPED`)
- `ApplicationStatus` (expected `DROPPED`)
- `dropOutDate`
- `dropOutReason`
- free-text note
- any separate `deceasedDate`

Also confirm: does the learner disappear from the active learner feed?

## EP-F6 — `PENDING_CONFIRMATION` and SF1/SF5 (P1)

You confirmed a `PENDING_CONFIRMATION` learner with a finalized non-draft section can be absent
from the SMART feed but should still appear in SF1/SF5.

**Question:** Which endpoint should SMART use to include them — the section roster endpoint, a
new full-status feed, or something else? Confirm the exact filter.

## EP-F7 — `SEPARATED` visibility and fields (P1, we already implemented this)

SMART now calls `/api/integration/v1/faculty?includeInactive=true` and reads `serviceStatus`,
`serviceReason`, `serviceEffectiveDate`, and `portalActive`.

**Confirm:**

- `includeInactive=true` returns `SEPARATED` rows.
- The default feed hides them.
- `serviceEffectiveDate` is always present for `SEPARATED`, in `YYYY-MM-DD` (or state the format
  and timezone).
- The admin `/teachers` route either includes separated staff or does not; state which.

## EP-F8 — Precedence: EnrollPro vs ATLAS personnel events (P1)

EnrollPro can set `SEPARATED` manually. ATLAS still sends `RESIGNED` / `LEFT` events.

**Question:** If ATLAS sends `RESIGNED` or `LEFT` after a manual `SEPARATED (DECEASED)`, can it
overwrite the status or reason? What is the precedence rule?

**Confirm:** SMART should keep `DECEASED` if it is already recorded.

## EP-F9 — Section rename, merge, and move (P1)

You confirmed the section `id` is stable across a rename and the learners feed returns the new
name.

**Confirm:**

- There is no merge or split operation.
- When learners are reassigned, is the old membership updated in place or removed?
- Is there a move date SMART can read (see EP-F3)?
- Section deletion is refused while enrollment records exist.

## EP-F10 — Back-subjects host (P1)

Your first reply says back-subjects is a **SMART** endpoint and EnrollPro calls SMART. SMART's
client currently calls EnrollPro at `/integration/smart/back-subjects`, and no SMART route exists.

**Question:** Provide the exact contract for the endpoint EnrollPro calls:

- method and path
- auth header (`X-EnrollPro-API-Key`?)
- query parameters (`lrn`, `schoolYear`, `page`, `limit`?)
- response shape
- whether EnrollPro or SMART owns this route

## EP-F11 — Pagination contract (P2)

Confirm:

- `meta.totalPages` is at least 1 even with zero rows.
- A page failure returns an HTTP error, not partial data.
- An empty page can/cannot occur before `totalPages`.
- `meta.total` may be inconsistent with the rows; SMART should not use it as an exact count.

## EP-F12 — Rollover webhook (P2)

Confirm:

- delivery is at-least-once
- `eventId` is the idempotency key
- retry window and max attempts
- `fromYear` / `toYear` are labels or numeric IDs
- replaying an old event after rollover is safe

## EP-F13 — Term dates (P2)

Confirm `GET /api/integration/v1/school-year` returns the ordered term contract with start/end
dates. Confirm active-year term dates can change mid-year, and that SMART should recompute locks.
Paste one sample response (redacted).

---

# 2. ATLAS — read this if you are ATLAS

Your first reply is accepted. These are the remaining decisions.

## AT-F1 — AIMS course link on reassignment (P0)

AIMS says its course follows the **class** (section + subject), not the teacher. SMART stores
`aimsCourseId` on a `ClassAssignment`. When a teacher is reassigned, SMART archives the old
assignment and creates the successor without the link, so AIMS scores stop importing.

**Question:** On an ordinary (non-departure) reassignment, which feed or event tells SMART that
the owner changed for the same subject-section? Is it the published schedule event
(`SCHEDULE_CHANGE`), the effective-load diff, or something else?

**Confirm:** there is no successor trail on `SubjectSectionOwnership` for an ordinary reassignment.

## AT-F2 — `advisedSectionId` id space and year scope (P0)

`/faculty/advisers` returns `advisedSectionId` and ignores `schoolYearId`.

**Question:** Is `advisedSectionId` an ATLAS section id or an EnrollPro section id?

**Confirm:** can the endpoint be year-scoped? If not, confirm it only reflects the current year,
and that SMART cannot backfill historical advisers from it.

## AT-F3 — Schedule feed response headers (P1)

SMART's verifier currently requires both `X-ATLAS-Schedule-Timestamp` and
`X-ATLAS-Schedule-Signature` on the response.

**Question:** Confirm the exact response header names. Confirm the signature canonical string
and that a signed GET returns both headers.

## AT-F4 — Death reason for teachers (P1)

ATLAS has no `DECEASED`; death is recorded as `LEFT`.

**Question:** Will ATLAS add `DECEASED` to `departures[].reason`?

If not, confirm SMART should use EnrollPro `SEPARATED/DECEASED` as the primary death signal and
ATLAS `LEFT` only as a fallback.

## AT-F5 — Stale vs separated precedence (P1)

You confirmed `isStale: true` means a feed gap, not a departure, and that `serviceStatus`
(`RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS`) is the explicit signal.

**Question:** If a teacher is both stale and has a departure event, which wins? Confirm SMART
must never archive on `isStale` alone.

## AT-F6 — Rehire identity (P1)

AT-Q4 was `UNKNOWN`.

**Question:** Does a rehired teacher keep the same `externalId` / `employeeId`?

**Confirm:** which system owns the answer (expected: EnrollPro), and how ATLAS keys the rehire.

## AT-F7 — Subject rename detection (P1)

`code` is immutable; `name` and `outputLabel` are mutable in place; `subjectCatalogVersion` is a
static `"2026.1"`.

**Question:** Which field changes on a rename (`classificationUpdatedAt`? `updatedAt`? an event)?
How can SMART detect a rename without relying on the catalog version?

## AT-F8 — Term 4 (P1)

You confirmed the term contract is 1..4 and the live year is `TRIMESTER` (3).

**Question:** If the school switches to `QUARTERS` (4), what changes in `orderedTerms`,
`termFormat`, and the schedule payload? Is there a migration or notification SMART can subscribe
to? SMART's `Term` enum is T1–T3 today.

## AT-F9 — Hard deletes (P2)

You confirmed ATLAS hard-deletes in unassign, prune, placeholder-delete, and subject-delete
flows.

**Question:** List the events that can hard-delete a faculty row, assignment, or subject. Should
SMART treat a missing row as deleted or archived? What is the safe reaction?

## AT-F10 — Adviser clear precedence (P2)

You confirmed ATLAS clears `isClassAdviser` on a full sync when EnrollPro stops flagging it, and
that a local `PATCH /faculty/:id` can set it temporarily.

**Question:** Which source wins on the next sync? Confirm the local PATCH is always overwritten.

## AT-F11 — Cover teacher grade entry (product)

AT-Q12 is a product decision, not an ATLAS code question.

**Question:** Confirm ATLAS owns no grade-entry permission, and that SMART/the school head must
decide whether a cover teacher may draft grades. No code answer needed.

---

# 3. AIMS — read this if you are AIMS

Your first reply is accepted. These are the remaining decisions.

## AI-F1 — Assessment term vs grade-time term (P0)

You confirmed `termIndex` is the active EnrollPro term **when the score was graded**, not the
term the assessment belongs to, and it can be `null`.

**Question:** Can AIMS expose the assessment's own term (or the term at assignment creation)?

If not, what should SMART do when a T1 quiz is graded during T2? Is `gradedAt` reliable enough to
bin, or should the teacher override?

## AI-F2 — Submission identity and retakes (P0)

You confirmed submissions have no unique constraint; the stable key is `submissionId`; and
`attemptNumber` can renumber. SMART currently dedupes by `assessmentId` + highest attempt.

**Question:** Confirm `submissionId` is immutable and unique forever.

**Question:** Which attempt should SMART import — latest `gradedAt`, highest `score`, or highest
`attemptNumber`? State the official rule.

## AI-F3 — Student identity (P0)

You confirmed rows carry `userId`, `studentName`, `studentEmail`, `enrollproId`; there is no LRN;
and `enrollproId` is year-scoped/non-unique.

**Question:** Is `userId` stable across years and sections?

**Question:** Is `enrollproId` unique per learner, or can it repeat across years?

**Confirm:** SMART should store `userId` and match by it, not by `enrollproId` alone.

## AI-F4 — Course link on teacher reassignment (P0)

You confirmed the course follows the class and a permanent reassignment updates `teacherId` in
place.

**Confirm:** the course UUID stays the same and no new course is created when the teacher changes.
SMART will move `aimsCourseId` to the successor assignment and clear it on the old one. Is that
safe?

## AI-F5 — Archived course scores (P1)

`/scores` hard-codes `archived: false`; archived courses return 404.

**Question:** Will AIMS provide a read-only historical scores endpoint or export for archived
courses?

If not, confirm SMART must keep its last imported snapshot and cannot rebuild from AIMS.

## AI-F6 — Dropped learner retention (P1)

Dropped/transferred learners become archived enrollments and disappear from the feed.

**Question:** Does AIMS retain their submissions internally? Can SMART retrieve them by
`submissionId` after the learner is archived?

If not, confirm SMART should keep its last imported rows.

## AI-F7 — Section merge/dissolve (P1)

You confirmed merge/dissolve stale-archives the course, does not transfer grades, and archived
scores 404.

**Question:** What should SMART do with the old `aimsCourseId` on merge/dissolve — clear it and
keep the snapshot, or leave it linked to the archived class?

## AI-F8 — Weights (P2)

**Confirm:** `weights.ww` and `weights.pt` are percentages, and QA is the remainder
(`100 - ww - pt`).

**Question:** Can weights change mid-year? If yes, how should SMART treat scores already imported
under the old weights?

## AI-F9 — SSO configuration (P2)

**Confirm:**

- exchange URL: `POST /integrations/smart/sso/exchange`
- client id/secret env names
- `AIMS_SSO_EXCHANGE_URL` override is supported
- reverse callback path

## AI-F10 — Health path (P2)

**Confirm:** health is `GET /api/v1/health`; `AIMS_URL` must include `/api/v1`; `GET /health`
serves the SPA for all deployments.

## AI-F11 — Snapshot consistency (P2)

You confirmed `/scores` is a multi-query snapshot, not atomic.

**Question:** If a retake is published mid-pull, can the payload mix old and new rows? Should
SMART dedupe by `submissionId` and re-pull when it detects an inconsistency?

---

# Reply templates

## EnrollPro — `ENROLLPRO-FINAL-REPLY.md`

| ID | Status | Answer | Evidence | By | Date |
|---|---|---|---|---|---|
| EP-F1 | | | | | |
| EP-F2 | | | | | |
| EP-F3 | | | | | |
| EP-F4 | | | | | |
| EP-F5 | | | | | |
| EP-F6 | | | | | |
| EP-F7 | | | | | |
| EP-F8 | | | | | |
| EP-F9 | | | | | |
| EP-F10 | | | | | |
| EP-F11 | | | | | |
| EP-F12 | | | | | |
| EP-F13 | | | | | |

**Signed off by (EnrollPro):** ____________________  **Date:** __________

## ATLAS — `ATLAS-FINAL-REPLY.md`

| ID | Status | Answer | Evidence | By | Date |
|---|---|---|---|---|---|
| AT-F1 | | | | | |
| AT-F2 | | | | | |
| AT-F3 | | | | | |
| AT-F4 | | | | | |
| AT-F5 | | | | | |
| AT-F6 | | | | | |
| AT-F7 | | | | | |
| AT-F8 | | | | | |
| AT-F9 | | | | | |
| AT-F10 | | | | | |
| AT-F11 | | | | | |

**Signed off by (ATLAS):** ____________________  **Date:** __________

## AIMS — `AIMS-FINAL-REPLY.md`

| ID | Status | Answer | Evidence | By | Date |
|---|---|---|---|---|---|
| AI-F1 | | | | | |
| AI-F2 | | | | | |
| AI-F3 | | | | | |
| AI-F4 | | | | | |
| AI-F5 | | | | | |
| AI-F6 | | | | | |
| AI-F7 | | | | | |
| AI-F8 | | | | | |
| AI-F9 | | | | | |
| AI-F10 | | | | | |
| AI-F11 | | | | | |

**Signed off by (AIMS):** ____________________  **Date:** __________

---

## After this round

- `CONFIRMED` / `CORRECTED` answers become the implementation contract.
- `UNKNOWN` stays unverified; SMART will not build on it.
- There will be no further question rounds. If something is still unknown, name the owner and the
  evidence needed so it can be resolved without another handoff.

Thank you. This closes the contract.
