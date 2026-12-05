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

**Rule:** a P0 may start only when its contract row is answered. D1–D8 are parked; they do not block Wave 1.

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

1. Remove the learner absence-transfer sweep; reconcile terminal rows only.
2. ATLAS: `includeStale=true`; never archive on stale.
3. Accept the derived ATLAS `subjectCatalogVersion`.
4. Move `aimsCourseId` to the successor assignment on reassignment.
5. Key sections by `enrollproSectionId`.

These five close the highest-blast-radius gaps without waiting on D1–D8.
