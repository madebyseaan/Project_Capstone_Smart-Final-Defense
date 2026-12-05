# EnrollPro reply — SMART review (2026-12-05)

| Field | Value |
|---|---|
| Reply | [ENROLLPRO_RESPONSE_2026-12-05.md](ENROLLPRO_RESPONSE_2026-12-05.md) |
| Verified against | EnrollPro working tree, Prisma schema, routers/controllers, live DB behaviour |
| Reviewed by | SMART side (static read of SMART code only, no edits) |
| Status | **ANSWERED — 0 UNKNOWN** |

## Tally

| Block | Confirmed | Corrected | Unknown |
|---|---:|---:|---:|
| Connections (C1–C13) | 9 | 4 | 0 |
| Assumptions (A1–A10) | 4 | 6 | 0 |
| Questions (EP-Q1–Q15) | 6 | 9 | 0 |
| **Total** | **19** | **19** | **0** |

This is the cleanest reply so far: every row is verified against code or schema.

---

## 1. The deceased question is settled

EnrollPro confirms:

- **No death status** (`LearnerStatus`: `ACTIVE`, `INACTIVE`, `RESTRICTED`, `JHS_COMPLETER`, `DROPPED`, `TRANSFERRED_OUT`).
- **No death reason code.** Dropout reasons are `ARMED_CONFLICT`, `ILLNESS`, `FINANCIAL_DIFFICULTY`, `FAMILY_PROBLEM`, `LACK_OF_INTEREST`, `EMPLOYMENT`, `OTHER`.
- Death is recorded as **`DROPPED_OUT` + `OTHER` + free-text note**, with `dropOutDate`; the learner becomes `DROPPED` and disappears from the active feed.

So the chain is:

| Layer | Death is… |
|---|---|
| DepEd LIS/SF2 | Reason **"Deceased"** (renamed from "Death") under Dropped/NLS |
| EnrollPro | **Not implemented**; `DROPPED_OUT` + `OTHER` + note |
| SMART | Should store the reason + date, not a status |

**Ask EnrollPro:** add `DECEASED` to the dropout reason enum (or expose a structured `dropOutReasonCode`). That is a reason value, not a status. Until then, SMART sees `OTHER` and the free-text note.

---

## 2. P0 — the audit findings are now confirmed

| # | EnrollPro confirmation | SMART code | Consequence |
|---|---|---|---|
| 1 | **The active-year learner feed is filtered, not complete.** Only `OFFICIALLY_ENROLLED` non-draft applications. `PENDING_CONFIRMATION`, `REMEDIAL_HOLD`, `FOR_REVISION`, etc. are absent by design. "Never mark a learner transferred because it is absent from the feed." | Stale cleanup marks every `ENROLLED` learner not in the feed as `TRANSFERRED` (`enrollproSync.ts:1040-1057`) | Legitimate learners are marked transferred; SF1/SF5 lose them. This is the resignation bug, confirmed. |
| 2 | **Sections can be renamed mid-year. The numeric `id` is stable; the name is mutable.** | Sections are keyed by `name + gradeLevel + SY` (`enrollproSync.ts:504-511`); orphan cleanup compares names (`:1064-1073`) | A rename creates a second section and drops the old one's enrollments. F2 confirmed. |
| 3 | **An LRN can change** via `PATCH /api/students/:id/lrn`; the numeric learner `id` stays stable; the previous LRN is not exposed. | Students are matched by LRN only (`enrollproSync.ts:694-705`) | A corrected LRN creates a duplicate learner and splits SF10 history. F3 confirmed. |
| 4 | **A mid-year section move updates the existing enrollment row**; the old membership is not retained as a second row. | Grades stay on the old section's class assignments; SF9/SF5 read the current section (`sf9Composer.ts:593-607`, `:840`) | Earlier-term grades are missing from SF9/promotion. F4 confirmed; only the mechanism changed. |
| 5 | **Name/sex/birthdate corrections** keep the numeric id; active-year forms reprint from current learner data; archived-year snapshots preserve the old identity. | Forms prefer `profileSnapshot` for every year (`forms.ts:86-95`); snapshot is only written when null (`enrollproSync.ts:963-983`) | An active-year name correction still prints the old name. F5 confirmed, with a clear rule: snapshot only for archived years. |

---

## 3. P1 / P2 corrections

| # | Correction | SMART impact |
|---|---|---|
| 6 | **Use explicit status enums, not prefixes.** No `NLS`, no `AWOL`, no `DECEASED`. | `mapEpEnrollmentStatus` prefix-matches (`enrollproSync.ts:65-75`). `REMEDIAL_HOLD`/`ARCHIVED_NO_SHOW` → ignored; `TRANSFERRING_OUT` → `TRANSFERRED` early. Needs an explicit mapping table. |
| 7 | **`/faculty` is active-only by default**; `includeInactive=true` returns separated staff with `serviceStatus`. `schoolYearId` only scopes designations. | The fallback `getAllIntegrationV1Faculty` does not pass the flag (`enrollproClient.ts:1000-1004`). Same class as ATLAS `isStale`: absence is a feed fact. |
| 8 | **Back-subjects is a SMART endpoint, not EnrollPro's.** EnrollPro calls `{SMART}/api/integration/smart/back-subjects` with `X-EnrollPro-API-Key`. | SMART's client calls EnrollPro at `/integration/smart/back-subjects` (`enrollproClient.ts:1496-1511`); no SMART route was found. Two-sided mismatch. |
| 9 | **Health is public**; no key required. | SMART sends the key anyway — harmless, but the contract text was wrong. |
| 10 | **Rollover webhook**: `POST /api/integration/rollover-webhook`, `X-EnrollPro-API-Key`, payload `{event, eventId, fromYear, toYear, occurredAt}`, at-least-once. | SMART's route matches (`routes/integration-sub/rolloverWebhook.ts:259`). Verify eventId idempotency. |
| 11 | **Term dates are mutable on the active year.** | The lock scheduler may hold stale dates; a term-date change needs a lock recompute. |
| 12 | **`meta.total` is not transactionally consistent** with page rows. | Pagination must tolerate a mid-walk change; the current loop is reasonable but should be tested. |

---

## 4. Already compatible

- One learner, one application per school year; a section move updates in place.
- School-year activation is forward-only; no rollback endpoint.
- Transferee details are application-scoped and not overwritten by a feed.
- Advisership has multiple mutation paths, but the current state is still readable from the feed.
- Pagination failures return an HTTP error, not partial data.
- No rate limit on integration feeds; 5-minute polling and `limit <= 200` are safe.
- Rollover webhook path and header match SMART's receiver.

---

## 5. Follow-ups for EnrollPro

| # | Ask | Why |
|---|---|---|
| E1 | Add `DECEASED` to the dropout reason enum (reason, not status). | DepEd SF2/LIS now uses "Deceased"; `OTHER` loses the reporting category. |
| E2 | Provide a full-status active-year learner feed (or lifecycle events). | SMART cannot reconcile drops/transfers from an official-enrollment-only feed without false transfers. |
| E3 | Confirm `/learners` (the endpoint SMART actually calls) has the same filter as the SMART feed. | If it does, the stale cleanup is wrong today. |
| E4 | Confirm the admin `/teachers` route includes separated staff, or have SMART use `/faculty?includeInactive=true`. | Single-teacher resignation must not look like a feed gap. |
| E5 | Confirm who hosts `/api/integration/smart/back-subjects`; SMART has no route for it. | Remedial sync is currently pointed at the wrong system. |

---

## 6. Recommended next step (no code)

1. Do **not** patch the stale cleanup with another ratio guard. The feed is filtered by design; the fix is an explicit lifecycle source or a full-status feed (E2).
2. Match sections by `id`, learners by numeric `id`, and statuses by an explicit enum map.
3. For forms: live data for the active year, `profileSnapshot` only for archived years.
4. Add `DECEASED` to the reason vocabulary, not the status enum.

---

## 7. Personnel `SEPARATED` alignment — implemented 2026-12-05

EnrollPro added `serviceStatus: "SEPARATED"`, `serviceReason: "DECEASED" | "LEFT"`, and
`serviceEffectiveDate`. SMART now consumes this explicitly; no `DECEASED` status was added.

### What changed

| Area | Change |
|---|---|
| Faculty fetch | `getEnrollProTeachers({ includeInactive: true })` merges `/faculty?includeInactive=true` so separated rows and `serviceReason` are visible |
| Types | `EnrollProTeacher` / `IntegrationV1Faculty` now carry `serviceStatus`, `serviceReason`, `serviceEffectiveDate`, `portalActive` |
| Departure | `SEPARATED` is recorded through the existing `recordDeparture` engine: account suspended, classes archived, advisory handed over/cleared, term derived from the date |
| No inference | absence-based teacher deactivation is skipped when the faculty service status is unavailable |
| No new accounts | already-separated personnel are not created as new SMART accounts |
| Reasons | `DECEASED` and `TRANSFERRED` added to the departure reason vocabulary |

### Mapping

| EnrollPro `serviceStatus` | SMART outcome | Departure reason |
|---|---|---|
| `SEPARATED` + `DECEASED` | departed | `DECEASED` |
| `SEPARATED` + `LEFT` | departed | `LEFT` |
| `RETIRED_RESIGNED` | departed | `RESIGNED` |
| `DROPPED_FROM_ROLLS` | departed | `LEFT` |
| `TRANSFERRED` | departed | `TRANSFERRED` |
| `ON_LEAVE` / `ACTIVE` | no departure | — |

### Rules

- An existing departure is never undone. A missing reason is enriched; `DECEASED` wins over a
  generic reason.
- `serviceEffectiveDate` is required. If missing, the departure is skipped and logged (fail-closed).
- A future date stores a `SCHEDULED` departure; the scheduler applies it on the date.
- ATLAS precedence is preserved: `recordDeparture` refuses a second event, so a later ATLAS
  `LEFT` cannot overwrite `DECEASED`.

### Verification

- `server` → `pnpm run build` passed.
- Targeted tests: 29 passed (`enrollpro-service-status`, `departure-apply`, `auth-departed`, `sync-outage-guard`).
- Root → `pnpm run build` passed.

Tracker: `README.md` → EnrollPro = **ANSWERED**.
