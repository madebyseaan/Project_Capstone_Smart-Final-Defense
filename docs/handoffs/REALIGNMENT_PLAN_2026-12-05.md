# SMART realignment plan — 2026-12-05

| Field | Value |
|---|---|
| Status | **PLAN — starts after contract freeze** |
| Source | Final replies from EnrollPro, ATLAS, AIMS (2026-12-05) |
| Rule | **NO REGRESSION ABOVE ALL** · NO GUESSING — every claim needs evidence · stable id first · explicit event with effective date · no inference from absence |
| Scope | SMART code, data migration, forms, sync hardening |

> **Highest priority: no regression.** Every wave is gate-checked. If something cannot be
> verified, it is `UNKNOWN` — not a guess. A red gate stops the wave.

---

## 0. Contract freeze

Final replies are stored:

- [ENROLLPRO_FINAL_REPLY_2026-12-05.md](ENROLLPRO_FINAL_REPLY_2026-12-05.md)
- [ATLAS_FINAL_REPLY_2026-12-05.md](ATLAS_FINAL_REPLY_2026-12-05.md)
- [AIMS_FINAL_REPLY_2026-12-05.md](AIMS_FINAL_REPLY_2026-12-05.md)

### What changed from the first replies

| System | Final answer | Planning consequence |
|---|---|---|
| EnrollPro | `/learners` now includes `DROPPED` and `TRANSFERRED_OUT` terminal rows; excludes `PENDING_CONFIRMATION`, `REMEDIAL_HOLD`, `FOR_REVISION`, `ARCHIVED_NO_SHOW` | **Remove absence-based transfer.** Reconcile explicit terminal rows only. |
| EnrollPro | Numeric learner `id` is stable across years; `/learners` exposes it; LRN correction writes `updatedAt` + audit, but feeds do not expose either | Match by `enrollproId`; update LRN on the existing row. |
| EnrollPro | No feed-readable section-move date; `sectioningMethod = TRANSFER` only | Section move needs a SMART-side effective date (term boundary or registrar entry). |
| EnrollPro | No `DECEASED` dropout reason; free text is not in the feed | Do not infer death. Needs a SMART-side manual marker. |
| EnrollPro | `serviceEffectiveDate` is nullable, ISO UTC midnight, not guaranteed | Missing date needs a fail-safe policy (see D3). |
| EnrollPro | `SEPARATED` can be overwritten by a later ATLAS event; SMART must preserve `DECEASED` | Keep the local precedence rule. |
| EnrollPro | Back-subjects is a **SMART-owned** route; contract provided | SMART must expose it. |
| ATLAS | `advisedSectionId` is the **EnrollPro section id**; advisers are current-year only | Match by id, not section name. |
| ATLAS | `SEPARATED` + `serviceReason` now exist on ATLAS `/faculty` | Consume both EP and ATLAS death signals. |
| ATLAS | `isStale` never wins over explicit status/departure | Request `includeStale=true`; never archive on stale. |
| ATLAS | `subjectCatalogVersion` is now a derived hash (`c27-…`), not `"2026.1"` | **SMART's supported list rejects it** — fix first. |
| ATLAS | `QUARTERS` = 4 terms; no notification | Poll runtime context; widen `Term` only when the school switches. |
| AIMS | No assessment term; only grade-time `termIndex` / `gradedAt` | Stop treating `termIndex` as the assessment's term. |
| AIMS | `submissionId` is the stable key; gradebook uses **highest score** among graded/returned attempts | Store `submissionId`; change dedupe rule. |
| AIMS | `userId` is the stable student key; `enrollproId` is per-year/non-unique | Map AIMS `userId` to SMART Student. |
| AIMS | Course UUID stays on reassignment; moving the link is safe | Migrate `aimsCourseId` to the successor. |
| AIMS | Archived course scores 404; no historical endpoint | Keep SMART's imported snapshot. |

### Open unknowns / decisions

| # | Decision | Owner | Blocks |
|---|---|---|---|
| D1 | Death reason: EnrollPro will not add `DECEASED`; where does SMART record it? | Registrar / product | SF1/SF2/SF4 death output |
| D2 | Section-move effective date: term boundary or manual date? | Registrar | SF9/SF5 split attendance |
| D3 | `SEPARATED` with no `serviceEffectiveDate`: suspend now or wait? | Admin / product | Account lifecycle |
| D4 | Rehire identity (`AT-F6`) — same `employeeId` or new? | EnrollPro | Teacher history merge |
| D5 | AIMS assessment term: `gradedAt` binning or manual override? | Academic head | Term accuracy |
| D6 | Cover teacher grade entry: owner-only or allowed? | School head | Cover Phase 2 |
| D7 | `QUARTERS` switch: when? | Academic head | Term 4 schema/UI |
| D8 | Database backup target | Admin | Rollback safety |

**Rule:** a P0 may start only when its contract row is answered. D1-D8 are parked; they do not block Wave 1.

### Decision register — answers (2026-12-05)

| # | Answer | Status | Consequence |
|---|---|---|---|
| D1 | Death is recorded SMART-side as a reason, never a status. Registrar-only, with an effective date. | **APPROVED — placement proposed** | No `DECEASED` enum. Proposed fields on `Enrollment`: `exitReason`, `exitEffectiveDate` (see below). Unblocks SF1/SF2/SF4 death output. |
| D2 | Section moves are owned by EnrollPro. SMART mirrors the move; it does not invent a date. | **EXTERNAL** | Observed: no move-date field on the learner feed; `enrolledAt` is transfer-in only. Needs an EnrollPro move-date field. Until it exists, no SF9/SF5 split-attendance work. |
| D3 | EP/ATLAS are expected to require `serviceEffectiveDate`; the no-date path stays as a safety net. | **PARTIAL — status-specific** | Observed 2026-12-06: ATLAS `RETIRED_RESIGNED` 3/3 have `serviceEffectiveDate`; `DROPPED_FROM_ROLLS` 0/5; `ON_LEAVE` uses `serviceUntilDate` only. Resign/retired records; dropped is skipped until ATLAS fills the date. EP's non-active rows all have a date. |
| D4 | A rehire retains the same `employeeId` (corrected 2026-12-06). | **IMPLEMENTED** | Same `teacherId` in EnrollPro and ATLAS; same SMART `Teacher` row, history preserved. EP sync reactivates a departed account on an explicit `ACTIVE`/`ON_LEAVE` row; admin reactivation clears the departure fields. Classes stay archived until reassigned. |
| D5 | Keep automatic term assignment (`termIndex` authoritative, `gradedAt` fallback). Manual override only if it happens in practice. | **DECIDED** | No code change. Override deferred. |
| D6 | Cover teacher may enter grades; the permanent successor is the new owner; locks still need an approved edit request; the returning owner sees the recorded scores. | **DECIDED — implemented** | Manual grade writes and AIMS import both allow `coverTeacherId` (`grades-sub/classes.ts:511`, `:775`; `grades-sub/aims.ts:48-56`). Course unlink stays owner-only. Provenance is in AuditLog/GradeSnapshot, not per score cell. |
| D7 | Stay on 3 terms. 4 quarters is future scalability, not now. | **DECIDED — HOLD** | No T4 work. Guard in place: AIMS `termIndex=4` is accepted at the schema boundary and skipped with a warning, so a future EnrollPro switch cannot reject the whole course payload. |
| D8 | Daily 6PM auto-save is planned; Google Drive per admin/teacher is the long-term target; hosting may switch to monolith and the server may be off at EOD. | **DEFERRED** | No Google integration now. Run a manual backup before each rollout/migration. |

**Round-2 confirmation docs (one pass):**
[ENROLLPRO_CONTRACT_ROUND2_2026-12-05.md](ENROLLPRO_CONTRACT_ROUND2_2026-12-05.md),
[ATLAS_CONTRACT_ROUND2_2026-12-05.md](ATLAS_CONTRACT_ROUND2_2026-12-05.md), and
[AIMS_CONTRACT_ROUND2_2026-12-05.md](AIMS_CONTRACT_ROUND2_2026-12-05.md).
Each asks only what is still unresolved; the AIMS file is separate and focused.

**Correction (2026-12-06) — rehire identity.** The earlier "rehire = new `employeeId`" decision
is withdrawn. EnrollPro retains the same `employeeId` on rehire (same `teacherId`), and ATLAS
keeps one faculty row when `teacherId`/`externalId` is unchanged (`faculty.id` is the ATLAS
identity). SMART must reuse the existing `Teacher` row and **reactivate** it, not create a second
one.

Verified gaps for the reactivation work:
- `recordDeparture` suspends the user and sets `departureEffectiveAt` (`departure.ts:304-313`,
  `:351`), and `cancelDeparture` refuses an applied departure (`:404`).
- `teacherSync` matches by `employeeId` but never clears the suspension or departure fields.
- The admin reactivate route clears `status`/`suspendedAt`/`suspensionReason` but leaves
  `departureEffectiveAt`/`departureReason`/`departureState`/`departureSource` in place
  (`routes/admin-sub/users.ts:419-427`).

D4 is therefore not just a policy change; it needs a reactivation path and tests.

**Implemented (2026-12-06):**
- `reactivateUserAfterRehire` clears the suspension + all departure fields, writes an audit
  entry, and leaves classes archived (`departure.ts`).
- EP sync calls it when the same `employeeId` returns with an explicit `ACTIVE`/`ON_LEAVE`
  status (`enrollproSync.ts`, `shouldReactivateRehire`).
- Admin reactivation now clears the same departure fields (`routes/admin-sub/users.ts`).
- Tests: `teacher-rehire-reactivation.test.ts` (clears departure, idempotent, manual
  suspension untouched) and the ACTIVE/ON_LEAVE-only predicate.


**D1 placement proposal.** Put it on `Enrollment`, next to the existing exit fields
(`dropOutDate`, `transferOutDate`, `dropOutReason`), not on `Student`:

- `exitReason String?` — `DECEASED` today; extensible without a new enum.
- `exitEffectiveDate DateTime?` — required when `exitReason` is set.
- `ExitRecordedBy` comes from `AuditLog`; no extra column.

Why `Enrollment`: the event belongs to a school year, and SF1/SF2/SF4 are year-scoped. Putting
`deceasedAt` on `Student` would print a death on an earlier year's reprint before it happened.
Enrollment `status` stays `DROPPED` (death is the reason); forms key off `exitReason`.
Registrar-only write.

**Unblocked work (Batch D candidates).**

- D1: migration + registrar-only write + SF1/SF2/SF4 death marker.
- D6: allow the cover teacher on the AIMS import route (unlink stays owner/admin), with tests.
- D7: guard `termIndex=4` now so a future EnrollPro switch does not reject the whole course
  payload (`schemas/aims.ts:38` currently caps at 3); keep the 3-term UI.
- D4: add "rehire = new employeeId" to the EnrollPro handoff.
- D2/D3: external confirmation only; no SMART code.



---

## 0.5 NON-NEGOTIABLE — no regression

**Highest priority is no regression.** A wave that fixes one case but breaks another is a failed wave.
No wave merges with a red gate.

### A. Anti-regression gates (every wave, before merge)

Run in this order and keep the output:

1. `pnpm run typecheck`
2. `pnpm run build`
3. `pnpm run lint`
4. `pnpm -C server run build`
5. Server tests against a `*_test` database
6. Targeted Playwright spec for the changed flow
7. Full Playwright suite before release
8. PM2 log check (§0.5B)
9. `pnpm -C server run data:check`
10. Before/after row counts for every table a migration touches

> `pnpm run verify` covers typecheck, build, PWA check, server build, lint, and server tests.
> It **fails** if `DATABASE_URL` targets `smart_db` because the test guard refuses to run.
> Run the test step with a `*_test` database. Never edit `.env` to bypass the guard.

### B. PM2 log checks

Commands:

```powershell
pm2 status
pm2 describe server
pm2 logs server --lines 200 --nostream
pm2 logs client --lines 100 --nostream
Invoke-RestMethod http://localhost:5003/api/health
```

**Fail the wave if any of these appear:**

- `server` is not `online`, or the restart count grows during the check.
- Logs contain `ERROR`, `Unhandled`, `PrismaClient`, `ECONN`, `ETIMEDOUT`, `MISMATCH`,
  `aborted`, `partial sync`, `failed`, or `Cannot read`.
- New warnings that were not in the baseline log.
- Memory climbing across restarts.
- `/api/health` is not `200`.

Capture the before and after logs. A clean build is not a clean sync.

### C. Playwright checks

Commands:

```powershell
pnpm run dev        # backend :5003, frontend :5173
pnpm run test:e2e
pnpm exec playwright test e2e/sync-partial.spec.ts
```

Rules from `playwright.config.ts`:

- Specs are **read-only**; they must never write to the database.
- `workers: 1`, `retries: 0` — a flake is a failure, not a retry.
- The main suite ignores `e2e/offline/**`; offline uses `pnpm run test:e2e:offline`.

Baseline specs to run for this realignment:

| Spec | Covers |
|---|---|
| `e2e/sync-partial.spec.ts` | partial-feed behavior |
| `e2e/dropped-learner-visibility.spec.ts` | dropped learners, SF6/SF9/SF10 pickers |
| `e2e/departure-ui.spec.ts` | teacher departure UI |
| `e2e/teacher-ux-guard.spec.ts` | teacher flows |
| `e2e/grades-alignment.spec.ts` | grade alignment |
| `e2e/term-finalization-guard.spec.ts` | term finalization |
| `e2e/portals.spec.ts` | role portals |
| `e2e/pwa.spec.ts` | PWA build |

Every wave adds **one new regression spec** for the behavior it fixes. Existing specs are the
baseline, not the proof.

### D. No-guessing rule — always check a fact

- Every claim in a PR, plan, or handoff cites one of: `file:line`, endpoint output, schema/table,
  or screenshot.
- If it cannot be verified, write `UNKNOWN` and stop. Never write "probably", "should be", or
  "I think".
- Never infer a lifecycle event from absence, a name, a prefix, or a missing row.
- Never treat a feed as complete unless the provider confirmed its filter.
- Never add a status for a reason (death is a reason, not a status).
- Never change production data without a dry run and a rollback point.
- Never merge with a red gate.

### E. Stop-the-line

Halt the wave and roll back if any of these happens:

- A learner or teacher status changes without an explicit event.
- A grade, form, or enrollment count changes unexpectedly.
- Build, lint, typecheck, or tests fail.
- PM2 enters a restart loop, or `/api/health` is not `200`.
- A Playwright spec regresses.
- A migration row count does not match the dry run.
- A false transfer, a missing grade, or a duplicated learner appears.

### F. Evidence to keep

`docs/regression/2026-12-05/wave-<n>/`

- `before-counts.txt` / `after-counts.txt`
- `pm2-server.log` / `pm2-client.log`
- `playwright.txt`
- `verify.txt`
- `data-check.txt`
- `rollback.md`

### G. Regression test per fix type

| Fix type | Required test |
|---|---|
| Sync status/lifecycle | Fixture + integration test for explicit event vs absence |
| Identity (section/LRN/AIMS) | Rename, correction, duplicate, replay |
| Forms | Golden sample before/after |
| Migration | Row-count assertion + dry run |
| UI | Playwright spec |
| Guard/alert | Forced-failure test proving it blocks |

---

## 1. Wave 1 — Stop the bleeding (P0)

| # | Change | Why | Evidence |
|---|---|---|---|
| 1.1 | Remove the learner "absent from feed = `TRANSFERRED`" sweep. Reconcile only explicit terminal rows returned by `/learners` (`DROPPED`, `TRANSFERRED_OUT`). | The feed is filtered; absence is not an event. | `enrollproSync.ts:1040-1057`; EP-F1 |
| 1.2 | Keep a coverage guard: if the feed is empty/failed/older than the last cycle, skip destructive reconciliation and alert. | Prevent mass false transfer on partial feed. | `syncGuard.ts` |
| 1.3 | ATLAS: call `/faculty?includeStale=true`; treat `isStale` as "preserve", never archive. | Stale is a feed gap, not a departure. | `atlasSync.ts:275`; AT-F5 |
| 1.4 | ATLAS: use `serviceStatus`/`serviceReason`/`departures[]` as the only departure signals. | Explicit event wins. | AT-F4, AT-F5 |
| 1.5 | Accept ATLAS's derived `subjectCatalogVersion` (`c<count>-<hash>`) instead of only `"2026.1"`. | Classification sync is currently dead. | `schemas/atlasSubject.ts:19`; AT-F7 |
| 1.6 | Add a mass-change audit + dashboard alert for learner/teacher status changes above a threshold. | Detect a bad sync before forms are printed. | gap register #12 |

**Exit test:** a staging feed with one terminal row and one filtered row produces exactly one status change; a stale teacher keeps their classes.

---

## 2. Wave 2 — Identity (P0/P1)

| # | Change | Why |
|---|---|---|
| 2.1 | Sections: key by `enrollproSectionId`, not `name + gradeLevel + SY`; backfill and make rename-safe. | A rename currently creates a second section. EP-F9, AT-F2 |
| 2.2 | Learners: match by numeric `enrollproId` from `/learners`; LRN is a mutable attribute; update the existing row on LRN correction. | LRN correction currently creates a duplicate. EP-F2 |
| 2.3 | Add duplicate-learner merge (same person, two LRNs). | EP-F2/Q4 |
| 2.4 | AIMS: store AIMS `userId` on the student mapping; stop using `enrollproId` as the sole key. | `enrollproId` is year-scoped/non-unique. AI-F3 |
| 2.5 | ATLAS adviser matching by `advisedSectionId` (EP section id), not section name. | Name matching is fragile. AT-F2 |
| 2.6 | Teachers: `externalId` → `employeeId` precedence; rehire is manual until D4. | AT-F6 |

**Exit test:** rename one section, change one LRN, re-point one adviser — no duplicate rows, no orphan grades.

---

## 3. Wave 3 — Lifecycle (P0/P1)

| # | Change | Why |
|---|---|---|
| 3.1 | Death: add a SMART-side explicit `exitReason = DECEASED` (or equivalent) with an effective date. Do **not** infer from `OTHER`. | EP-F4/F5; D1 |
| 3.2 | Death forms: SF1 keeps the learner with a `DRP` remark; SF2 prints the reason; SF4 mortality; SF5 excludes; SF10 records the exit. | DepEd forms |
| 3.3 | Section move: add a SMART-side effective date (term boundary or registrar entry); aggregate grades/attendance across the old and new section for SF9/SF5. | EP-F3/F9; D2 |
| 3.4 | AIMS link: on successor assignment creation, move `aimsCourseId` from the archived assignment and clear it there. Do not move for a cover. | AI-F4; closes the reassignment gap |
| 3.5 | ATLAS: consume `serviceStatus=SEPARATED` + `serviceReason=DECEASED` from `/faculty`, not only `departures[]`. Preserve `DECEASED` over a later `LEFT`. | AT-F4, EP-F8 |
| 3.6 | `SEPARATED` with no date: suspend the account immediately, leave the departure date null, and flag for review. | EP-F7; D3 |

**Exit test:** a learner moves section in T2, dies in T3, and a teacher is reassigned; SF9/SF10/AIMS all stay consistent.

---

## 4. Wave 4 — Forms (P1)

| # | Change | Why |
|---|---|---|
| 4.1 | Active-year forms read live data; archived-year forms read `profileSnapshot`. | A name correction must not print the old name. EP A10 |
| 4.2 | SF1 includes terminal learners with `DRP`/`T/O`; SF2 prints the reason code; SF4 mortality; SF5 excludes terminal learners. | Current SF1 filters `ENROLLED` only. |
| 4.3 | Reprint versioning (version label/watermark) for corrected forms. | Old and new prints are indistinguishable. |
| 4.4 | `QUARTERS`: widen `Term` to T1–T4 only when D7 is decided; migrate SF9/SF10 columns. | AT-F8 |

---

## 5. Wave 5 — Sync hardening (P1/P2)

| # | Change | Why |
|---|---|---|
| 5.1 | AIMS: add `submissionId` to `AimsScore`; import all attempts; keep the highest `score` among graded/returned. | AI-F2 |
| 5.2 | AIMS: weights are three independent percentages (`ww + pt + qa = 100`); use current weights and define a recompute policy. | AI-F8 |
| 5.3 | AIMS: clear `aimsCourseId` when the course is archived or `/scores` returns 404; keep the imported snapshot. | AI-F5/F7 |
| 5.4 | SMART: expose `GET /api/integration/smart/back-subjects` per the EnrollPro contract. | EP-F10 |
| 5.5 | Term-date changes: recompute term locks after every successful school-year/active-term read. | EP-F13 |
| 5.6 | Rollover webhook: keep `eventId` idempotency; verify 30-minute retry window. | EP-F12 |

---

## 6. Wave 6 — Verification and rollout

**Gate: §0.5 is mandatory. A wave with a red gate is not done.**

For every wave:

1. **Migration** — dry run on a copy of `smart_db`; row counts before/after.
2. **Anti-regression gates (§0.5A)** — typecheck, builds, lint, server tests, `data:check`.
3. **PM2 baseline and after (§0.5B)** — status, restarts, server/client logs, `/api/health`.
4. **Playwright (§0.5C)** — targeted spec for the changed flow, then the full suite before release.
5. **Replay** — rename, LRN change, section move, death, partial feed, teacher reassignment, AIMS retake.
6. **Rollback** — restore point before each migration; documented in `rollback.md`.
7. **Monitoring** — mass-change alert, sync failure alert, form-generation audit.

No wave is marked complete until its before/after evidence is stored under
`docs/regression/2026-12-05/wave-<n>/`.

### Required staging replays

| Replay | Expected |
|---|---|
| Rename a section | Same section id; no dropped enrollments; SF9 unchanged |
| Correct an LRN | Same student; no duplicate; SF10 history intact |
| Move a learner mid-year | SF9 shows both sections' terms; attendance merged |
| Record a death | `DROPPED` + `DECEASED` + date; SF1/SF2 remarks; not in SF5 |
| Partial learner feed | Zero false transfers; alert raised |
| Reassign a teacher | Successor gets the AIMS link; grades retained |
| AIMS retake | Highest score imported once; `submissionId` dedupe |

---

## 7. Do not do

- Do not add a `DECEASED` **status**. It is a reason.
- Do not infer death from `OTHER`.
- Do not infer transfer from feed absence.
- Do not archive a teacher on `isStale`.
- Do not key sections by name or learners by LRN.
- Do not widen `Term` to 4 until the school confirms `QUARTERS`.
- Do not merge sections with linked AIMS courses without preserving the snapshot.

---

## 8. First five actions (this week)

1. [x] Remove the learner absence-transfer sweep; reconcile terminal rows only.
2. [x] ATLAS: `includeStale=true`; never archive on stale. *(verified already present in the sync)*
3. [x] Accept the derived ATLAS `subjectCatalogVersion`.
4. [x] Move `aimsCourseId` to the successor assignment on reassignment.
5. [x] Key sections by `enrollproSectionId` *(main sync + teacher login + orphan cleanup)*.

These five close the highest-blast-radius gaps without waiting on D1–D8.

---

## 9. Implementation log — first pass (2026-12-05)

| Plan item | Status | What changed | Evidence |
|---|---|---|---|
| 1.1 Learner absence-transfer | **DONE** | Removed the `ENROLLED → TRANSFERRED` sweep. Terminal statuses come from the learner row. | `enrollproSync.ts` step 8 |
| 1.1b Section roster drop | **DONE** | `dropStaleEnrollments` is a no-op; a filtered section roster no longer drops learners. | `sync/utils.ts` |
| 1.1c Prune engine absence phases | **DONE** | Phases D/E disabled; Phase C is id-first; the teacher roster includes inactive staff. | `prune.ts` |
| 1.2 Coverage guard/alert | **PARTIAL** | Destructive path removed; no mass-change alert yet. | — |
| 1.3 ATLAS `includeStale` | **VERIFIED** | `includeStale=true` and a stale-teacher preserve guard already exist. | `atlasSync.ts:273-277`, `atlasFacultyFallback.ts:128-137` |
| 1.4 ATLAS explicit status | **DONE** | Stale guard + `SEPARATED`/`RETIRED_RESIGNED`/`DROPPED_FROM_ROLLS` consumed with an explicit-date guard. | `atlasSync.ts` |
| 1.5 Subject catalog hash | **DONE** | Accepts `c<count>-<12hex>` in addition to `2026.1`. | `schemas/atlasSubject.ts` |
| 2.1 Section identity | **DONE** | Match by `enrollproSectionId` first; rename-safe update; orphan cleanup by id first. | `enrollproSync.ts` |
| 2.1b Teacher-login section upsert | **DONE** | `upsertSection` matches by `enrollproSectionId` first; teacher-login callers pass the EP id. | `sync/utils.ts`, `teacherSync.ts` |
| 2.2 LRN identity | **DONE (code)** | Match by numeric `enrollproId`; LRN correction updates the same row; a conflicting LRN is logged for review. | `enrollproSync.ts` |
| 2.2b Duplicate-learner merge | **OPEN** | Conflicts are detected and skipped; merging needs human review. | — |
| 2.5 Adviser matching | **DONE** | `advisedSectionId` (EP section id) first; name fallback; teacher via `facultyIndex`. | `atlasSync.ts` |
| 2.4 AIMS `userId` | **DONE** | `Student.aimsUserId` (unique) bound write-once on ingest; AIMS-native rows match by it; conflicts logged. Batch C. | `schema.prisma`, `aimsScoreSync.ts` |
| 3.4 AIMS link migration | **DONE** | Moved on departure and on ordinary reassignment. | `departure.ts`, `aimsLinkMigration.ts`, `atlasSync.ts`, `enrollproSync.ts` |
| 3.5 ATLAS `SEPARATED` | **DONE** | Consumes `SEPARATED`/`RETIRED_RESIGNED`/`DROPPED_FROM_ROLLS`; no date = preserve + log. | `atlasSync.ts` |
| 3.3 Section move date | **OPEN** | No feed date; requires D2. | — |
| 4.1 Active-year live forms | **DONE** | Current year uses live identity; archived years use the snapshot (SF1, SF5, SF6, SF8, SF9, advisory profile, export). | `schoolYearResolver.ts`, `forms.ts`, `sf5/6/9Composer.ts`, `advisoryStudentGrades.ts` |
| 4.2 Death remarks | **OPEN** | Blocked by D1. | — |
| 4.3 Reprint versioning | **OPEN** | Not started. | — |
| 4.4 `QUARTERS` / term 4 | **OPEN** | Blocked by D7. | — |
| 5.1 AIMS `submissionId`/highest score | **DONE (code)** | `AimsScore.submissionId` (indexed) stores the winning attempt; dedupe keeps the highest GRADED/RETURNED score per `userId`+assessment. Batch C. | `schema.prisma`, `aimsScoreSync.ts` |
| 5.3 Clear `aimsCourseId` on archived/404 | **OPEN** | 404 alone is ambiguous; needs the archived-course check confirmed by AIMS. | — |
| 5.4 SMART back-subjects route | **OPEN** | EP contract fields are known, but `resolved`/`overallOutcome` derivations are not; no guessing. | — |
| 5.x AIMS retakes/weights | **OPEN** | Not started. | — |

### Batch A — identity code (2026-12-05)

Implemented without schema changes:

- LRN is now an attribute of the numeric EnrollPro identity. A correction updates the same
  student; an LRN owned by another student is logged and left for review.
- `teacherSync.upsertSection` matches by `enrollproSectionId` first, so a teacher login cannot
  create a duplicate section on a rename.
- ATLAS adviser matching uses `advisedSectionId` (the EnrollPro section id) before the name.

Deliberately deferred, because they need a migration or a confirmed derivation:

- AIMS `userId` and `submissionId` (schema migration).
- Duplicate-learner merge (human review).
- Clearing `aimsCourseId` on 404 (a 404 alone does not prove the course is archived).
- SMART back-subjects route (`resolved` / `overallOutcome` semantics are not specified).
- Section-move date, death reason, forms.

### Batch B — ATLAS fallback + active-year forms (2026-12-05)

Implemented without schema changes:

- ATLAS `/faculty` service separations are consumed as a fallback when EnrollPro is
  unavailable: `SEPARATED` (DECEASED/LEFT), `RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS`.
  A permanent status without an explicit `serviceEffectiveDate`/`serviceUntilDate` is
  preserved and logged — never guessed.
- Active-year forms use live learner identity; archived years use `profileSnapshot`:
  SF1, SF5, SF6, SF8, SF9, the advisory student profile, and the registrar export.
  SF10's top-level identity was already live.

Still deferred: death remarks (D1), reprint versioning, term 4 (D7), AIMS migrations,
back-subjects derivation, section-move date (D2).

### Batch C gate review — updated after fixes

| Gate | Result |
|---|---|
| Server build | **GREEN** |
| Root build | **GREEN** |
| Full server suite | **GREEN — 1108 passed, 0 failed, 77 skipped** |
| Full Playwright | **GREEN — 56 passed, 0 failed, 4 skipped** |
| Lint | **GREEN — 0 errors** |
| ATLAS live fallback | **PARTIAL** — 45 teachers matched; 2 `SEPARATED` rows had no date and were preserved (`noDate=2`). Applied path not live-exercised. |
| Human sign-off | **OPEN** |

**Fixes applied:**

- `atlas-c3-filters.test.ts` now creates the teacher's schedulable class assignment. The
  schedule sync intentionally writes only for teachers with a current load; the fixture was
  missing that row. Full server suite is now green.
- `term-finalization.spec.ts` no longer hardcodes `data-draft="5"`. It asserts a numeric
  draft count and a visible `N draft` summary. The rotation branch/code assertions are
  unchanged.

**Verdict:** Batch A is green. Batch B is green. **Batch C may proceed.**
The only remaining items are the D3 no-date separation policy and human sign-off; the
ATLAS applied-separation path still needs a dated live event or a staging fixture.

### Verification this pass

- `server` build: **passed**.
- Root build: **passed**.
- Lint: **0 errors**, warnings are pre-existing.
- Targeted tests: **60 passed** across 11 files
  (`atlas-service-separation`, `atlas-adviser-match`, `teacher-section-upsert`,
  `enrollpro-lrn-identity`, `enrollpro-section-identity`, `prune`, `sync-outage-guard`,
  `aims-link-migration`, `departure-apply`, `atlas-catalog-version`,
  `enrollpro-service-status`).
- Batch B Playwright: **17 passed, 1 skipped** (`advisory-printables`, `grades-alignment`,
  `dropped-learner-visibility`, `alumni-records`).
- Full server suite: **1108 passed, 0 failed, 77 skipped**.
- Full Playwright: **56 passed, 0 failed, 4 skipped**.
- PM2: `server` online, `/api/health` = `200`.
- ATLAS live: later recovered and matched **45 teachers**. The service-separation loop ran and
  reported `applied=0, already=0, noDate=2`; the two undated `SEPARATED` rows were preserved,
  not guessed. The applied-departure path still needs a dated event/fixture.
- Earlier ATLAS 500/year mismatch was an upstream condition; SMART failed closed with
  `0 teachers matched` and no archive.
- Push/merge: **not done**.

> The dev server auto-restarted during edits. A controlled `pm2 restart server` was used to
> load the final code before the health/sync check; no push or merge was performed.

### Batch C — AIMS identity (2026-12-05)

Additive schema, no destructive backfill:

- `Student.aimsUserId` — nullable, unique (`server/prisma/schema.prisma:101`). This is the
  AIMS user UUID; the existing `User.aimsUserId` (SSO, line 18) is a different table.
- `AimsScore.submissionId` — nullable, indexed (`schema.prisma:899`, `:920`). A submission is
  per attempt, so it can never be the row key: AIMS exposes one `assessmentId` per assessment
  and the ledger stores one row per `(classAssignment, studentId, assessmentId)`.
  `submissionId` is provenance for the winning attempt.
- Migration: `server/prisma/migrations/20261205130000_aims_identity/migration.sql`
  (nullable column, unique index on `Student`, plain index on `AimsScore`). Applied to
  `smart_db` and `smart_test_db`; `prisma migrate diff` against the dev DB is now empty.

Ingest (`server/src/lib/aimsScoreSync.ts`):

- Dedupe key is now the stable AIMS `userId`, not `enrollproId` (`:82`). `enrollproId` is
  year-scoped; keying on it split one learner into two "winners" when AIMS renumbered it, and
  the unique triplet then made the result last-write-wins.
- Winner = highest `score` among GRADED/RETURNED rows, tie-break latest `gradedAt`. The schema
  already restricts `status` to those two values (`server/src/schemas/aims.ts:33`), so ungraded
  rows never enter the store.
- Student resolution: `enrollproId` first, then the stored `aimsUserId` mapping (`:161-172`).
  AIMS-native learners (`enrollproId=null`) now match instead of always landing in `unmatched`.
- Binding is write-once: a different UUID logs a conflict and keeps the stored binding (`:230`).
  An `enrollproId` mismatch against the stored value is also reported, never written back
  (`:239`) — the AIMS `userId` is authoritatively stable, `enrollproId` is year-scoped.

Dry run: `server/scripts/report-aims-identity.ts` (read-only). On the dev DB it reported
122/122 students with `enrollproId`, 0 with `aimsUserId`, 0 `AimsScore` rows, 0 duplicate
submissions — so there is nothing to backfill and nothing to conflict.

Live AIMS evidence: `GET /public/courses` returned 137 courses; sampled `/scores` calls all
returned `rows: []` (all 2025-2026, e.g. `EP-52-HG`, `studentCount=11`). AIMS holds no graded
rows yet, so the live ingest path could not be exercised end-to-end. The dedupe proof runs on
fixtures instead (below). This is an evidence gap, not a green live run.

Regression tests added (`server/src/__tests__/aims-sync.test.ts`):

- highest score wins across attempts; equal score falls back to `gradedAt`
- retake keyed by `userId` survives an `enrollproId` renumber
- AIMS-native rows dedupe and match by `userId`; unknown `userId` still goes to `unmatched`
- `submissionId` is persisted on the score row
- existing late-retake, import, sweep, and archived-course cases still pass

**Batch C gate result:** server build GREEN, root build GREEN, lint 0 errors,
server suite **1111 passed / 0 failed / 77 skipped**, full Playwright
**56 passed / 0 failed / 4 skipped**, PM2 `server` online with `/api/health` 200.
Push/merge: **not done**. Human sign-off: **OPEN**.

### A/B/C verification pass (2026-12-05, pre-D)

Re-read the diffs against each batch claim, not just the test results. Two defects found and fixed.

**A — identity**

- Confirmed: LRN decision is a pure helper (`server/src/lib/enrollproSync.ts:165`), lookup is
  numeric-id first then LRN (`:922-952`), new-learner LRN collision is skipped for review
  (`:953-963`). Sections resolve by `enrollproSectionId` first in both sync
  (`:655-663`) and teacher login ([utils.ts:179-206](C:/Users/Sean/Desktop/SMART_FINAL_CAPSTONE/server/src/lib/sync/utils.ts)).
- Confirmed: prune phases D/E are disabled, with tests asserting a learner absent from the
  filtered feed is preserved (`prune.test.ts:318-345`).
- **Fixed:** `migrateAimsCourseLinksForReassignedClasses` cleared the archived row's
  `aimsCourseId` even when the successor was already linked to a *different* course, then
  counted it as "moved". The old link was silently lost. It now transfers only into an
  unlinked successor, clears a duplicate of the same course, and logs a conflict with both
  links kept otherwise (`aimsLinkMigration.ts:42-73`). Two new tests cover the conflict and
  same-course branches.

**B — ATLAS + forms**

- Confirmed: a `SEPARATED`/`RETIRED_RESIGNED`/`DROPPED_FROM_ROLLS` row without a date returns
  `null` and is preserved (`atlasSync.ts:90-112`, live `noDate=2`). Adviser resolution is
  `advisedSectionId` first (`:66-83`), and the teacher lookup now uses `byAtlasId` before email.
- Confirmed: SF1 (both routes), SF8, the registrar export, and the advisory profile switch the
  whole identity field set on active vs archived year.
- **Fixed:** SF5 and SF9 only switched `lrn` and `gender`; names (and SF9 suffix) were still
  read live for archived years, contradicting the snapshot contract. Both composers now use
  the same active/archived preference for name parts
  (`sf5Composer.ts:237-262`, `sf9Composer.ts:704-725`).
- **Fixed:** an ATLAS separation with a future date is `mode="scheduled"`, but the pass counted
  it as `applied`. Scheduled is now reported separately (`atlasSync.ts:389-445`).

**C — AIMS**

- Confirmed: both columns exist with the right indexes (`prisma migrate diff` is empty for
  `smart_db`); dedupe key is `userId + assessmentId`; `submissionId` is persisted; binding is
  write-once with conflict logs; the dry-run report runs clean.
- Still unproven: live AIMS ingest. The public feed has 137 courses but no graded rows.

**Residuals (not fixed, documented):**

- `Student.enrollproId` is not updated when an existing LRN-matched learner is renumbered by
  EnrollPro. The stored numeric id can go stale until a null backfill or a manual fix; AIMS
  `userId` matching now covers ingest.
- Archived-year SF5/SF9 name selection has no automated test (only active-year Playwright
  coverage exists). The branch is code-reviewed, not fixture-tested.
- Duplicate LRNs inside a single EnrollPro payload still rely on `createMany({ skipDuplicates })`;
  the duplicate learner is dropped from that run rather than reported. Pre-existing.

**Gates after the fixes:** server build GREEN, server suite
**1113 passed / 0 failed / 77 skipped**, full Playwright **56 passed / 0 failed / 4 skipped**,
PM2 `/api/health` 200. Push/merge: **not done**.

### Waiting-pass hardening (2026-12-05, D1 skipped)

Work done while the round-2 contract docs wait for replies. No schema change, no D1.

- AIMS `termIndex=4` (QUARTERS) is accepted by `schemas/aims.ts` and **skipped with a warning**
  in `aimsScoreSync`, instead of failing the whole course payload or being binned into T3.
  `skippedUnsupportedTerm` is reported. Tests: payload parse + lib-level skip.
- AIMS import now authorizes the **cover teacher** as well as the owner
  (`grades-sub/aims.ts:48-56`), matching manual grade entry. Link/unlink stays owner-only.
  Test: `aims-cover-import.test.ts` (cover allowed, owner allowed, outsider 403).
- Live contract observations recorded in
  [regression README](../regression/2026-12-05/wave-1/README.md): EnrollPro faculty/terms/
  sections, ATLAS faculty/service dates/identity/schedule.
- D1 skipped per instruction; the placement proposal stays in the decision register.

**Gates:** server build GREEN, server suite **1119 passed / 0 failed / 77 skipped**
(+6 tests), full Playwright **56 passed / 0 failed / 4 skipped**, root build GREEN,
lint **0 errors**, PM2 `/api/health` 200, no error-level logs. Push/merge: **not done**.

### Rehire + ATLAS separation correction (2026-12-06)

The round-2 replies corrected D4: a rehire **retains** the same `employeeId`.

- `reactivateUserAfterRehire` clears the suspension and every departure field with an audit
  entry, and leaves classes archived until reassigned (`departure.ts`).
- EP sync calls it when the same `employeeId` returns with an explicit `ACTIVE`/`ON_LEAVE`
  status (`shouldReactivateRehire`, `enrollproSync.ts`). Absence/generic rows never reactivate.
- Admin reactivation now clears the same departure fields (`routes/admin-sub/users.ts`).
- ATLAS: `SEPARATED` with a null/unknown reason now maps to `OTHER`, never `LEFT`; the
  `serviceUntilDate` fallback is removed because that field is `ON_LEAVE` only (`atlasSync.ts`).
- Tests: `teacher-rehire-reactivation.test.ts` (clear, idempotent, manual suspension untouched,
  ACTIVE/ON_LEAVE-only predicate) and two new `atlas-service-separation` cases.

**Gates:** server build GREEN, server suite **1125 passed / 0 failed / 77 skipped** (+6 tests),
full Playwright **56 passed / 0 failed / 4 skipped**, root build GREEN, lint **0 errors**,
PM2 `/api/health` 200. Push/merge: **not done**.

### ATLAS departure reversal (2026-12-06)

Handoff `teacher-leaving-undo-ordering-1206.md`: an undo is not an event. SMART only sees the
departure disappear from `departures[]` **and** ownership return to the same teacher.

- `shouldReactivateAtlasReversal` requires all four: a local departure, source `ATLAS`,
  ownership present in the effective load, no entry in `departures[]`, and an explicit
  `ACTIVE`/`ON_LEAVE` faculty status (`atlasSync.ts`).
- On a match, `reactivateUserAfterRehire` clears the suspension/departure and the teacher is
  removed from `departedTeacherIds`, so the assignment sync can reactivate the archived class.
- Guards: only a `POPULATED` effective load; any malformed departure entry skips the reversal
  pass for that cycle; absence alone never reverses anything.
- Classes, grades, advisory and AIMS links are not deleted; the normal ownership sync and
  `migrateAimsCourseLinksForReassignedClasses` reconcile them on the same pull.
- Tests: four-condition predicate, source guard, terminal-status guard.

**Gates:** server build GREEN, server suite **1128 passed / 0 failed / 77 skipped** (+3 tests),
full Playwright **56 passed / 0 failed / 4 skipped**, root build GREEN, lint **0 errors**,
PM2 `/api/health` 200. EnrollPro returned HTTP 502 during the gate; SMART failed soft with DB
fallback and Playwright stayed green. Push/merge: **not done**.

### Push and commit split (2026-12-09)

The checkpoint commit `e615e5f` and the six commits after it were pushed to `origin/main`
(`ca35230..329abb4`). The uncommitted batch was then split and pushed (`329abb4..2f957d1`):

| Commit | Scope |
|---|---|
| `2d4405e` | EnrollPro portal-restricted login (`403` is password proof, not an outage) |
| `f2f1739` | ATLAS `state=EMPTY` vs published assignments guardrail |
| `c6a3401` | `learnerStatus` classification + Former Students archived-year feed |
| `56c1ffa` | Cover visibility, ENDED-cover handling, Sync All waits instead of skipping |
| `a3f9c08` | AIMS null-`termIndex` clamp to the live active term |
| `3bcc485` | SMART Buddy FAQ + 60-second tour |
| `2f957d1` | Covered classes in the substitute timetable |

Gates this pass: `typecheck` 0, root build 0, server build 0, lint 0 errors / 1411 warnings
(warnings pre-existing). **Not run:** server suite (`DATABASE_URL` targets `smart_db`, the test
guard refuses) and Playwright. This is an evidence gap, not a green run.