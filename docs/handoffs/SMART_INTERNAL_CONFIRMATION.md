# Handoff — SMART internal confirmation

| Field | Value |
|---|---|
| Direction | SMART internal + what SMART exposes to EnrollPro / ATLAS / AIMS |
| Status | **DRAFT — needs SMART team sign-off** |
| Owner (SMART) | _to be named_ |
| Response due | _to be filled_ |
| Rule | Do not build destructive behaviour on an unverified assumption. |
| AI intake | Yes — the SMART team's AI verifies this document and replies in Section 8 |

> **AI-to-AI note — both teams use AI.** This document is written to be ingested by the
> SMART team's AI assistant. It must verify every row against the code, schema, database,
> and live API — never from memory or training data — and reply in Section 8 using
> `CONFIRMED`, `CORRECTED`, or `UNKNOWN`, with evidence (`path:line`, endpoint output,
> schema, or screenshot). If it cannot verify a row, it must write `UNKNOWN` and state what
> it needs. Do not rewrite Sections 1–7. A human still signs off.

This is the control document. The other three handoffs ask the upstream teams to confirm
their contracts. This one confirms what SMART itself owns, what it assumes, and which
internal states it is missing.

---

## 1. What SMART owns (no other system writes these)

| Entity | Owner | Notes |
|---|---|---|
| `Grade` (WW / PT / TA / quarterly) | SMART | official grade, locks, snapshots |
| `Attendance` | SMART | per learner, per section, per date |
| `ClassRecord` / class assignments mirrored from ATLAS | SMART | grades stay with the class |
| SF1 / SF2 / SF5 / SF9 / SF10 | SMART | generated from grades + enrollment |
| Promotion / remedial / EOSY | SMART | pushes status to EnrollPro |
| Audit log | SMART | every grade change and config change |

---

## 2. What SMART exposes

| Endpoint | Consumer | Purpose | Auth |
|---|---|---|---|
| `POST /api/integration/smart/sections/:sectionId/sync-grades` | EnrollPro | section grades for EOSY | service key |
| `POST /api/integration/sections/:sectionId/sync-grades` | EnrollPro | legacy alias | service key |
| `GET /api/integration/smart/students/:studentId/sf10-grades` | EnrollPro | SF10 grades | service key |
| `GET /api/integration/status` | all | integration health | JWT |
| `GET /api/integration/sync/stream` | SMART UI | sync progress (SSE) | SSE token |
| `GET /api/integration/enrollpro/my-advisory` | SMART UI | advisory context | JWT |
| `GET /api/integration/enrollpro/faculty` | SMART UI | faculty context | JWT |
| `GET /api/integration/atlas/my-teaching-load` | SMART UI | current load | JWT |
| `POST /api/integration/schedule/refresh` | SMART UI | force schedule refresh | JWT |
| `GET /api/integration/schedule/draft` | SMART UI | draft schedule read | service |

---

## 3. Consolidated assumptions about the other systems

| # | SMART assumes | Depends on | If false |
|---|---|---|---|
| S1 | EnrollPro section id is stable; name is a label. | EP | Rename creates a new section (F2) |
| S2 | EnrollPro learner id is stable; LRN is a label. | EP | LRN correction splits history (F3) |
| S3 | A learner has one active section per SY. | EP | Double counting / lost grades |
| S4 | A learner absent from the feed has left. **FALSE (confirmed by EnrollPro)** — the active feed is official-enrollment-only; absence is not departure. | EP | Legitimate `PENDING_CONFIRMATION` / `REMEDIAL_HOLD` learners are marked `TRANSFERRED` (F1) |
| S5 | EnrollPro status vocabulary is a known set of explicit enums; no `NLS`, `AWOL`, or `DECEASED`. | EP | Prefix-matching maps `REMEDIAL_HOLD` to nothing and `TRANSFERRING_OUT` to `TRANSFERRED` early |
| S6 | ATLAS `externalId` (EnrollPro teacher id) is the primary identity; `employeeId` is nullable and not guaranteed stable. | ATLAS | A placeholder or correction splits teacher history |
| S7 | ATLAS departure is explicit, never inferred. | ATLAS | Resignation/outage collapse |
| S8 | `coveredBy` is temporary and never owns grades. | ATLAS | Cover teacher treated as owner |
| S9 | ATLAS `revisionMarker` is opaque and not monotonic; use `activeRevisionId` + event cursor. | ATLAS | Older schedule overwrites newer |
| S10 | AIMS missing score ≠ zero. **CONFIRMED.** | AIMS | Blank TA becomes failure |
| S11 | AIMS course follows the class; SMART stores the link on a `ClassAssignment`, which does not move on reassignment. | AIMS / SMART | Successor gets no scores |
| S12 | One term = T1/T2/T3 across all systems. Live SY 4 is `TRIMESTER` (3); ATLAS contract supports 1..4. | all | Scores/grades in wrong term or missing term 4 |
| S13 | ATLAS `/faculty` returns every teacher by default. It hides `isStale:true` unless `includeStale=true` is sent. | ATLAS | A stale teacher is treated as departed and their classes archived |
| S14 | AIMS rows carry LRN. **FALSE** — they carry `userId`, `studentName`, `studentEmail`, `enrollproId`; `enrollproId` is year-scoped/non-unique. | AIMS | Wrong learner match |
| S15 | AIMS `termIndex` is the assessment's term. **FALSE** — it is the active EP term at grade time. | AIMS | Late-graded work lands in the wrong term |
| S16 | AIMS retakes are unique per assessment. **FALSE** — stable key is `submissionId`; `attemptNumber` can renumber. | AIMS | Wrong attempt wins |

---

## 4. Internal states SMART is missing

These are real-life events with no event in SMART. Each one is a candidate for a future
state, not a code patch yet.

| # | Missing state | Current behaviour | Risk |
|---|---|---|---|
| M1 | `DEATH_EXIT` — EnrollPro has **no death status or reason**; today it records `DROPPED_OUT` + `OTHER` + free text. DepEd's "Deceased" reason is not implemented upstream | learner is `DROPPED` but the reason is lost | SF2/SF4 cannot print the DepEd "Deceased" category; SF1 reprint drops the learner |
| M2 | `SECTION_TRANSFERRED` (within school) | old enrollment `DROPPED`, new `ENROLLED`; grades stay on old assignments | SF9/promotion partial (F4) |
| M3 | `LRN_CORRECTED` | matched by LRN only → duplicate learner | SF10 split (F3) |
| M4 | `NAME_CORRECTED` | `profileSnapshot` immutable; forms prefer snapshot | old name on forms |
| M5 | `SECTION_RENAMED` | name-keyed upsert + orphan cleanup | mass drop (F2) |
| M6 | `FEED_PARTIAL` | only `count > 0` guard | mass transfer/drop (F1, F2) |
| M7 | `SCHOOL_YEAR_ROLLED_BACK` | rollover is forward-only | archived year cannot be reopened |
| M8 | `TEACHER_REHIRED` | new `employeeId` → new teacher | history split |

---

## 5. Internal decisions needed (not code)

| # | Decision | Why it blocks us | Owner | Answer |
|---|---|---|---|---|
| D1 | 3 terms or 4 quarters? | Every SF9/SF10/SF5 column depends on it | Academic head | _pending_ |
| D2 | What should SF9 show for a mid-year section move? | Determines whether grades merge across sections | Registrar | _pending_ |
| D3 | Who may certify a learner's death, and what date? | Needs a state + form behaviour | Registrar / principal | _pending_ |
| D4 | Are prior-school grades counted in honors/promotion? | Transferee averages | Registrar | _pending_ |
| D5 | How are late-enrollee missing terms averaged? | Null handling in promotion | Registrar | _pending_ |
| D6 | Do we print honors/ranking? | No honors logic exists today | Academic head | _pending_ |
| D7 | How do we version a reprinted form? | Old and new prints look identical | Registrar | _pending_ |
| D8 | Backup target and restore drill | No DB backup today | Admin | _pending_ |

---

## 6. Freeze list (do not build until confirmed)

- Any destructive sync step keyed on feed absence.
- Any assumption that a section name or LRN is permanent.
- Any import that turns a missing AIMS score into zero.
- Any form that merges grades across sections before D2 is answered.
- Any honors/ranking feature before D6 is answered.

---

## 7. Evidence SMART must produce

- A read-only query showing learners with more than one enrollment in the same SY.
- A read-only query showing students whose snapshot name differs from live name.
- One dry-run of a section rename in staging, with before/after SF9.
- One dry-run of a mid-year section move in staging, with before/after SF9 and promotion.
- One dry-run of a corrected LRN in staging, with before/after SF10.

---

## 8. Response (fill this in)

**AI reply format — one row per ID, no prose:**
`| S1 | CORRECTED | Section upsert is name-keyed today. | server/src/lib/enrollproSync.ts:504 | SMART-AI | 2026-12-05 |`

| Item | Confirmed? | Answer / correction | Evidence | By | Date |
|---|---|---|---|---|---|
| S1–S12 | | | | | |
| M1 | | | | | |
| M2 | | | | | |
| M3 | | | | | |
| M4 | | | | | |
| M5 | | | | | |
| M6 | | | | | |
| M7 | | | | | |
| M8 | | | | | |
| D1 | | | | | |
| D2 | | | | | |
| D3 | | | | | |
| D4 | | | | | |
| D5 | | | | | |
| D6 | | | | | |
| D7 | | | | | |
| D8 | | | | | |

**Signed off by (SMART):** ____________________  **Date:** __________
