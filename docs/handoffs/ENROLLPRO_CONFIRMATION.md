# Handoff — EnrollPro → SMART confirmation

| Field | Value |
|---|---|
| Direction | EnrollPro → SMART (read-only sync) + SMART → EnrollPro (grades, SSO) |
| Status | **ANSWERED 2026-12-05** (0 UNKNOWN) |
| Owner (EnrollPro) | EnrollPro team |
| Owner (SMART) | SMART team |
| SMART build | branch/commit: _to be filled_ |
| Response due | answered 2026-12-05 |
| Rule | Absence from a feed is never proof of an event. We will not guess. |
| AI intake | Yes — the receiving AI verifies this document and replies in Section 8 |

SMART is the academic-records subsystem: grades, attendance, class records, SF forms.
EnrollPro is the source of truth for identity, enrollment, sections, and advisership.
This document asks you to confirm or correct what SMART currently believes.

> **ANSWERED 2026-12-05.** EnrollPro replied; see
> [ENROLLPRO_RESPONSE_2026-12-05.md](ENROLLPRO_RESPONSE_2026-12-05.md) and
> [ENROLLPRO_REVIEW_2026-12-05.md](ENROLLPRO_REVIEW_2026-12-05.md).
> Sections 3–4 below are the original questionnaire. Where the reply says `CORRECTED`,
> the reply wins.

> **AI-to-AI note — both teams use AI.** This document is written to be ingested by the
> receiving system's AI assistant. It must verify every row against its own code, schema,
> database, and live API — never from memory or training data — and reply in Section 8
> using `CONFIRMED`, `CORRECTED`, or `UNKNOWN`, with evidence (`path:line`, endpoint output,
> schema, or screenshot). If it cannot verify a row, it must write `UNKNOWN` and state what
> it needs. Do not rewrite Sections 1–7. A human still signs off.

Please answer **Section 8 only**. Do not rewrite the rest.

---

## 1. Connection we believe exists

| # | Link | What SMART calls | Auth | Cadence | Confirm |
|---|---|---|---|---|---|
| C1 | Health | `GET /api/integration/v1/health` | `X-Integration-Key` | on demand | [ ] |
| C2 | School year | `GET /api/integration/v1/school-year` | `X-Integration-Key` | every sync | [ ] |
| C3 | Active term | `GET /api/integration/v1/active-term` | `X-Integration-Key` | every sync | [ ] |
| C4 | Sections | `GET /api/integration/v1/sections?schoolYearId=…` | `X-Integration-Key` | every sync | [ ] |
| C5 | Learners | `GET /api/integration/v1/learners?schoolYearId=…&page=…` | `X-Integration-Key` | every sync | [ ] |
| C6 | Faculty | `GET /api/integration/v1/faculty?schoolYearId=…` | `X-Integration-Key` | every sync | [ ] |
| C7 | Section learners | `GET /api/integration/v1/sections/:id/learners` | `X-Integration-Key` | fallback | [ ] |
| C8 | SMART students feed | `GET /api/integration/v1/default/smart/students` | `X-Integration-Key` | every sync | [ ] |
| C9 | Transferees | `GET /api/integration/v1/default/smart/transferees` | `X-Integration-Key` | every sync | [ ] |
| C10 | Back subjects | `GET /api/v1/integration/smart/back-subjects?schoolYear=…` | `X-Integration-Key` | on demand | [ ] |
| C11 | Public settings | `GET /api/settings/public` | none | on demand | [ ] |
| C12 | Companion SSO | EnrollPro launch/reverse endpoints | one-time code | on login | [ ] |
| C13 | Rollover signal | webhook contract (`ENROLLPRO_ROLLOVER_WEBHOOK_CONTRACT.md`) | shared secret | on rollover | [ ] |

**If any row is wrong, write the correction in Section 8.**

---

## 2. Ownership of truth

| Field | SMART believes the owner is | SMART currently does | Confirm |
|---|---|---|---|
| Learner identity (who a learner is) | EnrollPro (numeric learner id) | matches by **LRN** | [ ] |
| LRN value | EnrollPro / DepEd | treats it as stable and unique | [ ] |
| Section identity | EnrollPro (section id) | matches by **name + grade level + SY** | [ ] |
| Section name | EnrollPro | same name must persist for the year | [ ] |
| Enrollment / section membership | EnrollPro | one active section per learner per SY | [ ] |
| Advisership | EnrollPro | ATLAS runs second and can overwrite | [ ] |
| Teacher roster / employment status | EnrollPro (identity) + ATLAS (load) | absence ⇒ suspended (guarded) | [ ] |
| School year and term dates | EnrollPro | never hardcoded | [ ] |
| Transferee details | EnrollPro application | feed wins, registrar cannot edit | [ ] |
| Branding / school identity | EnrollPro | read-only mirror | [ ] |
| Promotion status | SMART computes, EnrollPro consumes | pushed at EOSY | [ ] |

---

## 3. Assumptions SMART makes today

Each assumption has a failure mode. If the assumption is false, the failure is real.

| # | Assumption | If false, what breaks |
|---|---|---|
| A1 | A section's `name + gradeLevel + schoolYear` is stable for the whole year. | A rename creates a second section; the old one is treated as gone and its enrollments are dropped. |
| A2 | A learner's LRN never changes, or a change means a new learner. | A corrected LRN creates a duplicate learner; the old record is marked transferred and its history splits. |
| A3 | A learner missing from the learners feed is no longer enrolled here. | A partial or failed feed marks present learners as transferred. |
| A4 | Status strings use `TRANSFER*`, `DROP*`, `GRADUAT*`, `ENROLL*`. | Any unrecognized status (e.g. `NLS`, `AWOL`, or a future status) is ignored; the learner stays enrolled forever. |
| A5 | A learner has at most one active section per SY; a move closes the old membership. | Two active enrollments; the learner is counted twice or loses earlier grades. |
| A6 | School year and term activation is forward-only; a year is never rolled back. | SMART may have already archived/locked the old year. |
| A7 | Advisership changes only through `handover-adviser` or a section update. | A stale or mirrored adviser persists on SF9. |
| A8 | A teacher absent from the faculty feed is a feed gap, not a resignation. | Mass suspension (already happened; now guarded). |
| A9 | Transferee details are application-scoped and do not change after approval. | Registrar edits are overwritten, or prior-school data drifts. |
| A10 | Name / sex / birthdate corrections are rare and can be dated. | Historic forms reprint with the wrong identity, or snapshots disagree with live data. |

---

## 4. Edge-case questions (answer each)

**Identity and renames**

- **EP-Q1** Can a section be renamed mid-school-year? If yes, does the section `id` stay the
  same, and does the learners feed reflect the new name?
- **EP-Q2** Can a section be merged, split, or dissolved mid-year? What does the API show for
  the learners involved?
- **EP-Q3** Can an LRN change? Is the numeric learner `id` stable across the change? Do you
  expose the previous LRN?
- **EP-Q4** Can the same learner appear under two LRNs (duplicate record)? Is there a merge
  process, and what id survives?

**Status vocabulary**

- **EP-Q5** Please list the complete enrollment status vocabulary, including values SMART
  has never seen. DepEd's 2025 LIS memos rename the **reason** "Death" to "Deceased"; the
  status remains NLS/NLPLS or Dropped Out. Please confirm whether `DECEASED` is a **status**
  or a **reason** in your API, and list both vocabularies. Also: `NLS`? `NLPLS`? `AWOL`?
  ALS transfer? `PENDING`?
- **EP-Q6** On learner death, what status and dates are set, and does the learner disappear
  from the learners feed?
- **EP-Q7** What is the difference between `OFFICIALLY_ENROLLED`, `PENDING`, and
  `isTemporarilyEnrolled`? Which one should count in SF1/SF5?

**Feed completeness**

- **EP-Q8** Is the learners feed complete for the school year, or filtered? Exactly which
  learners are excluded?
- **EP-Q9** If one page fails during pagination, does the API return an error or partial
  data? Is `meta.total` always accurate?
- **EP-Q10** What are the rate limits and the recommended polling cadence? Is 5 minutes safe
  during enrollment week?

**Lifecycle**

- **EP-Q11** Can a learner change section mid-year? What does the API show: the same learner
  row with a new section, or the old membership removed plus a new one? Is history retained?
- **EP-Q12** Can a learner drop out and re-enroll in the same school year? Is a new
  application/enrollment created, or is the old one reopened?
- **EP-Q13** Can a school year be rolled back or deactivated after a new one is activated?
  What should SMART do if it observes a regression?
- **EP-Q14** Are term dates mutable after activation? Which endpoint is authoritative?
- **EP-Q15** Does `/faculty` include resigned, retired, or transferred teachers? For how
  long? What is the exact `employmentStatus` vocabulary?

---

## 5. What SMART exposes to EnrollPro

| Endpoint | Purpose | Auth | Confirm |
|---|---|---|---|
| `POST /api/integration/smart/sections/:sectionId/sync-grades` | section grades for EOSY | service key | [ ] |
| `POST /api/integration/sections/:sectionId/sync-grades` | legacy alias | service key | [ ] |
| `GET /api/integration/smart/students/:studentId/sf10-grades` | SF10 grades | service key | [ ] |
| `GET /api/integration/status` | integration health | JWT | [ ] |
| `GET /api/integration/sync/stream` | sync progress (SSE) | SSE token | [ ] |

---

## 6. What we will do with the answers

- Confirmed assumptions become tests and guardrails.
- Corrected assumptions become contract-change entries in `README.md`.
- Unanswered questions stay **unverified**; SMART will not add destructive behaviour based
  on them.

---

## 7. Evidence to attach

- Output of `GET /api/integration/v1/health`.
- One sample section payload, one sample learner payload (redact names/LRNs).
- The status vocabulary from your enum or admin screen.
- A statement of who owns `handover-adviser` and who may rename sections.

---

## 8. Response (fill this in)

**AI reply format — one row per ID, no prose:**
`| EP-Q1 | CORRECTED | Section id is stable; name is a label. | server/src/.../sections.ts:88 | EP-AI | 2026-12-05 |`

| Question | Confirmed? | Correction / answer | Evidence | By | Date |
|---|---|---|---|---|---|
| C1–C13 | | | | | |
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
| EP-Q1 | | | | | |
| EP-Q2 | | | | | |
| EP-Q3 | | | | | |
| EP-Q4 | | | | | |
| EP-Q5 | | | | | |
| EP-Q6 | | | | | |
| EP-Q7 | | | | | |
| EP-Q8 | | | | | |
| EP-Q9 | | | | | |
| EP-Q10 | | | | | |
| EP-Q11 | | | | | |
| EP-Q12 | | | | | |
| EP-Q13 | | | | | |
| EP-Q14 | | | | | |
| EP-Q15 | | | | | |

**Signed off by (EnrollPro):** ____________________  **Date:** __________

**Signed off by (SMART):** ____________________  **Date:** __________
