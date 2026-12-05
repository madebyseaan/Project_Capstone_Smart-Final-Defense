# Cross-system confirmation handoffs

**Purpose:** stop SMART from guessing what the other systems do. One document per system.
Each document lists what SMART *believes* is connected, what it *assumes* is true, and the
edge cases that have broken us before. The other team confirms or corrects it in writing.

**Rule:** absence from a feed is never proof of an event. A verbal "yes" is not a confirmation.

---

## Documents

| System | Direction | Document | Status | Owner | Answered |
|---|---|---|---|---|---|
| EnrollPro | EP → SMART (read) + SMART → EP (grades, SSO) | [ENROLLPRO_CONFIRMATION.md](ENROLLPRO_CONFIRMATION.md) · [reply](ENROLLPRO_RESPONSE_2026-12-05.md) · [review](ENROLLPRO_REVIEW_2026-12-05.md) | **ANSWERED** | EnrollPro team | 2026-12-05 |
| ATLAS | ATLAS → SMART (read) | [ATLAS_CONFIRMATION.md](ATLAS_CONFIRMATION.md) · [reply](ATLAS_RESPONSE_2026-12-05.md) · [review](ATLAS_REVIEW_2026-12-05.md) | **ANSWERED** | ATLAS team | 2026-12-05 |
| AIMS | AIMS → SMART (read) + SSO | [AIMS_CONFIRMATION.md](AIMS_CONFIRMATION.md) · [reply](AIMS_RESPONSE_2026-12-05.md) · [review](AIMS_REVIEW_2026-12-05.md) | **ANSWERED** | AIMS team | 2026-12-05 |
| SMART | internal + what it exposes | [SMART_INTERNAL_CONFIRMATION.md](SMART_INTERNAL_CONFIRMATION.md) | DRAFT | SMART team | — |

Status values: `DRAFT` → `SENT` → `AWAITING` → `ANSWERED` → `AGREED` (or `DISPUTED`).

### Final follow-up round

[FINAL_FOLLOWUPS_2026-12-05.md](FINAL_FOLLOWUPS_2026-12-05.md) — one document, three sections.
Replies received:

- EnrollPro → [ENROLLPRO_FINAL_REPLY_2026-12-05.md](ENROLLPRO_FINAL_REPLY_2026-12-05.md)
- ATLAS → [ATLAS_FINAL_REPLY_2026-12-05.md](ATLAS_FINAL_REPLY_2026-12-05.md)
- AIMS → [AIMS_FINAL_REPLY_2026-12-05.md](AIMS_FINAL_REPLY_2026-12-05.md)

No further rounds.

### Realignment plan

[REALIGNMENT_PLAN_2026-12-05.md](REALIGNMENT_PLAN_2026-12-05.md) — contract freeze, six waves,
open decisions D1–D8, staging replays, and the first five actions.

### Replies received

| System | Date | Reply | Review | Result |
|---|---|---|---|---|
| ATLAS | 2026-12-05 | [ATLAS_RESPONSE_2026-12-05.md](ATLAS_RESPONSE_2026-12-05.md) | [ATLAS_REVIEW_2026-12-05.md](ATLAS_REVIEW_2026-12-05.md) | 13 confirmed · 21 corrected · 2 unknown · 1 N/A |
| EnrollPro | 2026-12-05 | [ENROLLPRO_RESPONSE_2026-12-05.md](ENROLLPRO_RESPONSE_2026-12-05.md) | [ENROLLPRO_REVIEW_2026-12-05.md](ENROLLPRO_REVIEW_2026-12-05.md) | 19 confirmed · 19 corrected · 0 unknown |
| AIMS | 2026-12-05 | [AIMS_RESPONSE_2026-12-05.md](AIMS_RESPONSE_2026-12-05.md) | [AIMS_REVIEW_2026-12-05.md](AIMS_REVIEW_2026-12-05.md) | 13 confirmed · 17 corrected · 0 unknown |

---

## How to use

1. Send one document per team. Do not merge them.
2. Ask the other team to fill **Section 8 (Response)** only — do not rewrite the document.
3. A statement counts as confirmed only when it has a **named owner, a date, and evidence**
   (endpoint output, code link, or a screenshot of the admin screen).
4. Any statement marked `CORRECTED` becomes a contract change. Log it in the table below.
5. Until a row is `AGREED`, SMART treats the assumption as **unverified** and must not build
   destructive behaviour on it.

---

## AI-to-AI protocol

Both teams use AI assistants. These documents are written to be **ingested and verified by
the receiving system's AI**, not answered from memory.

The receiving AI must:

1. Read Sections 1–7, then verify each claim against **its own code, schema, database, and
   live API** — never from training data.
2. Answer **only in Section 8**, preserving the IDs (`EP-Q1`, `AT-Q1`, `AI-Q1`, `S1`…).
3. Use exactly one status per row: `CONFIRMED`, `CORRECTED`, or `UNKNOWN`.
4. Attach evidence: `path:line`, endpoint + sample output, schema/table name, or screenshot.
5. Never infer. `UNKNOWN` is a valid answer; state what evidence or owner is needed.
6. Reply as the completed Section 8 table (or a separate `*_RESPONSE.md`), not as prose.

| Status | Meaning |
|---|---|
| `CONFIRMED` | Verified against code/database/live API today |
| `CORRECTED` | The document is wrong; the answer column states the correct behaviour |
| `UNKNOWN` | Cannot verify; state what is missing |

**Copy-paste prompt for the receiving AI:**

> Read `docs/handoffs/<SYSTEM>_CONFIRMATION.md`. Verify every C, A, and Q row against this
> repository's code, schema, and live API. Reply by filling Section 8 only, using
> `CONFIRMED` / `CORRECTED` / `UNKNOWN` and evidence. Do not rewrite Sections 1–7.

AI replies are the technical contract. A human signature is still required for the
institutional one.

---

## What "connected" means here

For each system we separately confirm:

- **Reachability** — base URL, health endpoint, auth header, current status.
- **Identity** — which ID is stable (numeric id, employeeId, LRN, course id).
- **Ownership** — which system is the source of truth for each field.
- **Lifecycle** — what happens on create, rename, move, leave, return, delete.
- **Failure semantics** — what the API returns on partial data, timeout, and retry.

A system can be reachable and still be "not confirmed" if identity or lifecycle is unknown.

---

## Contract change log

| Date | System | Assumption | Was | Now | Evidence | By |
|---|---|---|---|---|---|---|
| 2026-12-05 | ATLAS | `/faculty` returns every faculty row | Default hides `isStale: true` | Request `includeStale=true`; stale ≠ departed | ATLAS response C1/A3 | ATLAS |
| 2026-12-05 | ATLAS | `employmentStatus` is the lifecycle | Tenure only (`PERMANENT`/`PROBATIONARY`/`PLACEHOLDER`) | Use `serviceStatus` + `departures[]` | A4, AT-Q1 | ATLAS |
| 2026-12-05 | ATLAS | ATLAS never clears advisers | Clears on full sync when EnrollPro stops flagging | Revise the adviser-precedence note | A6, AT-Q13 | ATLAS |
| 2026-12-05 | ATLAS | Reassignment keeps an archived row + successor | Repointed in place; successor trail only for departures | Do not expect an ATLAS successor on ordinary reassignment | A8, AT-Q6 | ATLAS |
| 2026-12-05 | ATLAS | Terms are T1–T3 | Contract is 1..4; live SY 4 is `TRIMESTER` (3) | 3 is correct now; term 4 is a future schema gate | A7, C8, AT-Q17 | ATLAS |
| 2026-12-05 | ATLAS | Subject is year-versioned | School-scoped; `subjectCatalogVersion` static `2026.1`; name mutable in place | Verify historical subject snapshots | A9, AT-Q16 | ATLAS |
| 2026-12-05 | ATLAS | `revisionMarker` is monotonic | Opaque; `activeRevisionId` can step backwards | Keep `revisionId` + counts detection | A7, AT-Q15 | ATLAS |
| 2026-12-05 | ATLAS | ATLAS never hard-deletes | Hard-deletes in unassign, prune, and delete flows | Do not assume archive-only | A10 | ATLAS |
| 2026-12-05 | ATLAS | `/faculty/advisers` is year-scoped | Ignores `schoolYearId` | No historical adviser backfill | C2 | ATLAS |
| 2026-12-05 | EnrollPro | The learner feed is complete for the school year | Official-enrollment-only; other statuses absent by design | Absence is not departure; need a full-status feed or lifecycle events | A3, EP-Q7, EP-Q8 | EnrollPro |
| 2026-12-05 | EnrollPro | Section identity is `name + gradeLevel + SY` | Numeric section `id` is stable; name can change mid-year | Key by section `id`, never name | A1, EP-Q1 | EnrollPro |
| 2026-12-05 | EnrollPro | A learner's LRN is stable | LRN can change; numeric learner `id` is stable; previous LRN not exposed | Key by numeric id; LRN is a mutable attribute | A2, EP-Q3 | EnrollPro |
| 2026-12-05 | EnrollPro | A section move creates a new membership | The existing enrollment row is updated in place | Grades still live on the old class assignments | A5, EP-Q11 | EnrollPro |
| 2026-12-05 | EnrollPro | Corrections apply to history | Active-year forms use current data; archived-year snapshots keep the old identity | Use snapshot only for archived years | A10 | EnrollPro |
| 2026-12-05 | EnrollPro | Status strings can be prefix-matched | Explicit enums only; no `NLS`, `AWOL`, or `DECEASED`; death = `DROPPED_OUT` + `OTHER` | Add `DECEASED` as a reason, not a status | A4, EP-Q5, EP-Q6 | EnrollPro |
| 2026-12-05 | EnrollPro | `/faculty` returns all teachers | Active-only by default; `includeInactive=true` for separated staff | Request inactive rows and read `serviceStatus` | C6, EP-Q15 | EnrollPro |
| 2026-12-05 | EnrollPro | Back-subjects is an EnrollPro endpoint | It is a SMART endpoint; EnrollPro calls SMART | SMART has no route for it; sync points at the wrong system | C10 | EnrollPro |
| 2026-12-05 | EnrollPro | Teacher separation is inferred from feed presence | `SEPARATED` + `serviceReason` + `serviceEffectiveDate` | Implemented: explicit departure via `recordDeparture`; inactive faculty merge; no absence inference when status is unavailable | 2026-12-05 contract | SMART |
| 2026-12-05 | AIMS | Student rows carry LRN | Rows carry `userId`, `studentName`, `studentEmail`, `enrollproId`; LRN is absent; `enrollproId` is year-scoped/non-unique | Match by `userId` or `enrollproId + SY`; do not assume global uniqueness | A2, EP Q3 | AIMS |
| 2026-12-05 | AIMS | `termIndex` is the assessment's term | It is the active EP term at grade time; may be null | Late-graded work can land in the wrong term | A4, AI-Q12 | AIMS |
| 2026-12-05 | AIMS | Retakes are unique per assessment | Submissions have no unique constraint; stable key is `submissionId`; `attemptNumber` can renumber | Add `submissionId`; do not dedupe by assessment+attempt only | AI-Q7 | AIMS |
| 2026-12-05 | AIMS | Archived course scores remain readable | `/scores` hard-codes `archived:false`; archived courses return 404 | Keep SMART's imported snapshot; no AIMS rebuild | A8, AI-Q10 | AIMS |
| 2026-12-05 | AIMS | The course link follows the teacher | AIMS follows the class; SMART stores `aimsCourseId` on the old ClassAssignment | Migrate the link to the successor on reassignment | AI-Q1 | AIMS |
| 2026-12-05 | AIMS | SSO is an `aimsUserId` assertion | HMAC launch code + exchange with client id/secret | SMART already implements exchange; handoff text was wrong | C5 | AIMS |
| 2026-12-05 | AIMS | Health is `/health` | Health is `/api/v1/health`; `/health` serves the SPA | `AIMS_URL` must include `/api/v1` | C1 | AIMS |

---

## Why this exists

The teacher-resignation incident was not a missing feature. It was four different real-life
events (resignation, retirement, transfer, feed gap) collapsing into one inferred signal.
The same pattern exists for learners, sections, and LRNs. These documents force each event
to be named, owned, and dated before SMART encodes it.
