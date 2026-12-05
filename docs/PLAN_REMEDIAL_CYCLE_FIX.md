# PLAN — Remedial Cycle Fix (enrollment-gated, year-safe)

**Status:** proposal · **Owner:** registrar module · **Files touched:** `RemedialTracker.tsx`, `routes/registrar/remedial.ts`, `lib/remedial.ts`, `lib/promotion.ts`, `lib/rollover.ts`, enrollment sync hooks, 3 test files
**Goal:** a CP learner appears on Remedial Tracker **only after they are enrolled in the new SY**, the registrar works the cycle there, and the cycle resolves cleanly every year — with no regression to SF5/SF9/SF10, EOSY, or the EnrollPro rollover contract.

---

## 0. Verified behaviour today (not a guess — read from code + live DB)

### 0.1 Live data (dev DB, 2026-12-05)
| Fact | Value |
|---|---|
| `CONDITIONALLY_PROMOTED` enrollments, any SY | **0** |
| Remedial rows | **6**, all `COMPLETED`, all stamped `2024-2025` |
| Owner enrollments of those rows | `2024-2025`, `isArchived = true`, now `PROMOTED` |
| `2025-2026` enrollments | 122, all `promotionStatus = null` |
| EnrollPro `/remedial/pending` | **6** learners, all CP, `schoolYear = 2025-2026` |
| EnrollPro EOSY SY 2025-2026 | 113 PROMOTED · 3 RETAINED · **6 CP** |

Those 6 were completed **Dec 2–3, 2026** by the seed script (`prisma/seed-teacher-scores.ts:1209` completes remedial unless `--keep-remedial-pending`). So the tracker is not crashing — it has nothing pending to show.

### 0.2 Why the two systems disagree
1. Completions are never pushed to EnrollPro (`docs/ENROLLPRO_REMEDIAL_CONTRACT.md:16`). EnrollPro's `academicStatus` stays CP forever.
2. SMART stamps CP + remedial rows on the **failed year**, the tracker defaults to the **active year** ([remedial.ts:43-53](server/src/routes/registrar/remedial.ts)), so any still-open prior-year cycle is invisible on first load.
3. `GET /pending` requires `remedialClasses: { some: { status: "PENDING" } }` ([remedial.ts:49-52](server/src/routes/registrar/remedial.ts)) — a CP learner with zero rows is invisible (`backfillMissingRemedialRows` is not wired to anything).
4. EnrollPro failure is swallowed into `{ data: [], total: 0 }` ([enrollproClient.ts:1315](server/src/lib/enrollproClient.ts)) and the sync reads `.items` ([remedial.ts:247](server/src/lib/remedial.ts)) → any outage renders as "0 students".
5. The page auto-syncs when the list is empty ([RemedialTracker.tsx:87-104](src/pages/registrar/RemedialTracker.tsx)) — that path re-tags the **current-year** enrollment and is the resurrection bug in §0.3.

### 0.3 The load-bearing conflict
`archiveYearInTx` refuses to archive a year while a CP learner still has a PENDING row ([rollover.ts:183-198](server/src/lib/rollover.ts)). New-SY activation goes through that same path ([schoolYearResolver.ts:159-178](server/src/lib/schoolYearResolver.ts)).

**Consequence:** a cycle that must be conducted *in the new SY* can never be reached — the new SY cannot activate until the cycle is closed. Today that is only avoided because remedial is completed (or seeded completed) before rollover.

---

## 1. Your flow, written as a state machine

```
EOSY(X)                     → decision stored on enrollment(X): PROMOTED | CP | RETAINED
                              CP also creates cycle rows (one per failed learning area), stamp X
rollover X → X+1            → archive X. Blocked only by cycles that are still *unclaimed*
enrollment(X+1) created     → learner is now "enrolled in new SY"; open cycle from X is carried
                              (DEFERRED) and becomes visible on Remedial Tracker
registrar on tracker        → enters RCM + conducted dates, Save & Complete
complete                    → rows COMPLETED, cycle-owner enrollment(X) → PROMOTED | RETAINED
                              learner leaves the Pending list, appears in History
EOSY(X+1)                   → fresh independent cycle; same rules next year
```

Non-negotiable rules this encodes:
- **R1** Not enrolled in the new SY → **not listed** on the tracker.
- **R2** Enrolled in the new SY with an open prior-year cycle → **listed**, with the cycle year shown.
- **R3** A cycle is never lost when a year rolls over.
- **R4** A completed subject is never re-opened by a later sync.
- **R5** SF10 for year X keeps its remedial rows even after the cycle is carried/deferred.
- **R6** Nothing silently returns 0 when EnrollPro is down.

---

## 2. Where today's code breaks each rule

| Rule | Today | Symptom |
|---|---|---|
| R1 | `GET /pending` filters by `schoolYear` only, no enrollment gate | After rollover, a carried learner is hidden even though they are enrolled |
| R2 | Prior-year rows are filtered out by the active-SY default | Registrar sees 0 until they manually switch SY (and even then the row reads as the old grade/sec) |
| R3 | Rollover **blocks** on open rows instead of carrying them | Deadlock: new SY cannot activate until remedial done in… the new SY that cannot activate |
| R4 | `existingCompleted` is checked on the *current-year* enrollment ([remedial.ts:326-332](server/src/lib/remedial.ts)) | "Sync from EnrollPro" re-flags a resolved learner and recreates passed subjects |
| R5 | Rows stay on the failed year ✅ (must be preserved) | — |
| R6 | Client swallows all errors; UI shows a green 0 | Outage looks like "no CP students" |

---

## 3. Decision D1 — how the cycle survives rollover

| Option | Mechanism | Pros | Cons |
|---|---|---|---|
| **A. Keep as-is** | Must complete before rollover | Contract unchanged, zero risk | Contradicts your flow; new SY can't activate first |
| **B. Auto-carry on enrollment** *(recommended)* | On creation of an enrollment in SY > cycle year, flip that learner's open cycle rows `PENDING → DEFERRED`. Guard counts only PENDING. | Matches your flow exactly; no deadlock; enrolled learners unblock rollover; learners **not** re-enrolled still block (correct — an unresolved learner must not vanish) | Rollover-contract doc must be updated; needs a hook at the two enrollment-upsert sites |
| **C. Explicit "Defer to next SY" action** | Registrar clicks Defer on Rollover Status | No hooks, fully auditable | Extra manual step at year end; still deadlocks if forgotten |

**Recommendation: B + C as the escape hatch.** Auto-carry covers normal learners (they re-enroll via EnrollPro BOSY sync). C covers transferees/dropouts who will never re-enroll — registrar explicitly releases them, audited.

`status` is an unconstrained `String` in the schema ([schema.prisma:952](server/prisma/schema.prisma)), so `DEFERRED` needs **no migration**.

---

## 4. Target design

### 4.1 Data ownership (unchanged)
`RemedialClass` keeps `enrollmentId` = the **failed-year** enrollment and `schoolYear` = the **failed year**. This is what SF10 reads ([sf10.ts:159-169](server/src/lib/sf10.ts)) and what the rollover guard reads. **Do not move rows across enrollments.**

Only the *status* changes: `PENDING` (unclaimed, blocks rollover) → `DEFERRED` (learner re-enrolled, carried) → `COMPLETED`.

### 4.2 New invariant set (write these into the code comments + tests)
- I1. A never-conducted `PENDING` row may only exist on an enrollment for a year that has not yet been rolled over, **and** whose learner is not enrolled in a later SY.
- I2. `DEFERRED`/`COMPLETED` rows never block rollover.
- I3. A row is `COMPLETED` only with `remedialMark`, `conductedFrom`, `conductedTo`, `outcome`, `recomputedGrade`.
- I4. At most one open cycle per (student, failed SY). Re-running EOSY or sync is idempotent.
- I5. Carry-forward never touches rows with remedial data already entered.

### 4.3 Backend changes

**`lib/remedial.ts`**
1. `const OPEN_STATUSES = ["PENDING", "DEFERRED"]`.
2. New `carryForwardRemedialCycles(prismaOrTx, { studentId, newSchoolYear })`:
   - find rows where `enrollment.studentId = studentId`, `status = "PENDING"`, `enrollment.schoolYear < newSchoolYear`, `isArchived` either way;
   - update to `DEFERRED`, stamp nothing else (row's own `schoolYear` is the cycle year);
   - audit once per batch, never per row.
3. `syncBackSubjectsFromEnrollPro` fixes:
   - resolve completion by **student + cycle year + subject**, not current enrollment;
   - create missing rows on the **prior-year** enrollment; if that enrollment is absent → push to `needsAttention[]`, never skip silently;
   - never touch `DEFERRED`/`COMPLETED` rows;
   - return `{ fetched, matched, resolvedInSmart, carried, created, needsAttention, studentsNotFound, error? }`.
4. `completeRemedial`:
   - accept an enrollment whose status is `null` **as long as** it has open rows in the student's cycle (removes the CP-only guard for the carry case, keeps it for manual create);
   - operate on the **cycle-owner** enrollment for status write-back (unchanged historical semantics for SF5);
   - reject with a typed error when rows span two cycles (require `cycleSchoolYear`).
5. `reconcileRemedialRows`: treat `DEFERRED` as actionable while the learner is enrolled in a later SY; never delete `DEFERRED` rows with data.

**`lib/promotion.ts` (`finalizeSectionEosy`)**
6. On re-finalize, clear never-conducted `PENDING` **and `DEFERRED`** rows when the new decision is not CP (today only `PENDING`, [promotion.ts:681-689](server/src/lib/promotion.ts)); keep any row with data.
7. Keep creating rows at EOSY — do **not** defer creation, or the existing contract tests and SF10 timing break.

**`lib/rollover.ts`**
8. Guard counts `PENDING` only; `DEFERRED` are reported as `deferredCount` + student list in the result and on Rollover Status.
9. New `deferRemedialCycles({ schoolYear, actor, studentIds? })` for option C; audited.

**`routes/registrar/remedial.ts`**
10. `GET /pending` rewritten as a two-level query:
    ```ts
    where: {
      schoolYear: S, status: "ENROLLED",
      student: { remedialClasses: { some: { status: { in: ["PENDING","DEFERRED"] } } } }
    }
    ```
    Response row: `enrollmentId` (current SY identity), `cycleEnrollmentId`, `cycleSchoolYear`, `currentSchoolYear`, `promotionStatus` (cycle-owner), `remedialClasses[]`.
    Pagination stays per-enrollment. `meta` gains `pendingSubjects` and `cycles` counts computed server-side.
11. `GET /history` unchanged (status-agnostic, already correct).
12. `POST /:cycleEnrollmentId/complete` gains optional `cycleSchoolYear` in the body.
13. `GET /rollover-block` returns `{ blocked, count, students, deferredCount, deferredStudents }`; `blocked` still true only for PENDING (contract-compatible).
14. Sync route returns a real `503` + message when EnrollPro is unreachable (no empty-success).

**Enrollment hooks**
15. Call `carryForwardRemedialCycles` after upsert in `lib/sync/utils.ts:130` and `lib/enrollproSync.ts:936` (inside the same transaction where possible).

### 4.4 Frontend changes (`RemedialTracker.tsx` + components)

16. **Remove the empty-list auto-sync** ([RemedialTracker.tsx:87-104](src/pages/registrar/RemedialTracker.tsx)). Sync is explicit, always shows the result breakdown, and never mutates on page load.
17. Types: `RemedialStudent` gains `cycleEnrollmentId`, `cycleSchoolYear`; expansion key becomes `${enrollmentId}::${cycleSchoolYear}`.
18. Table:
    - LRN · Learner · **Current grade/section** (from the current enrollment) · Failed subjects · **Cycle** (`SY 2024-2025` chip) · Status.
    - "Carried" vs "Pending" badge distinguishes `DEFERRED` from `PENDING`.
19. Stats from `meta` (server truth), not from the 500-row client list.
20. Sync modal shows: `EnrollPro CP: N · matched: M · already resolved here: R · new rows: C · needs setup: K · not found: L`. This is the anti-silent-0 surface.
21. Empty state explains the two legitimate zero cases: "no learner is enrolled in SY X with an open remedial cycle" vs "EnrollPro unreachable".
22. SY selector default stays active SY; because the query is learner-based, prior-year cycles now appear there.
23. Optional (recommended): a count-only chip "N learner(s) CP but not yet enrolled in SY X" — collapsed by default, satisfying R1 without hiding the fact.

---

## 5. Anti-regression matrix

### 5.1 Existing tests — do they change?
| Test | Effect |
|---|---|
| `remedial-reconcile.test.ts` (EOSY creates/clears rows) | **Passes unchanged** — row creation at EOSY is preserved. One added case for `DEFERRED` cleanup on re-finalize. |
| `remedial-reconcile.test.ts` (reconcile deletes archived orphans) | **Passes unchanged** — that fixture has no later enrollment. |
| `rollover-remedial-guard.test.ts` | **Passes unchanged** — PENDING still blocks. |
| `remedial-guard.test.ts` (manual create) | **Passes unchanged**. |
| `promotion.test.ts` | Unchanged. |

### 5.2 New tests (permanent, must fail if the fix is reverted)
| # | Test | Asserts |
|---|---|---|
| T1 | CP cycle + **no** later enrollment | `GET /pending` for SY+1 returns 0; rollover still blocked |
| T2 | Cycle + enrollment in SY+1 | learner listed under SY+1, `cycleSchoolYear` = SY, `cycleEnrollmentId` = failed-year enrollment |
| T3 | Carry-forward is idempotent | run hook twice → status `DEFERRED`, no duplicate rows, no status churn |
| T4 | Sync twice | second run creates 0 rows, `resolvedInSmart` counts the completed cycle, no CP re-tag |
| T5 | Completed cycle is never resurrected | learner completed in SY, EnrollPro still reports CP → sync leaves rows `COMPLETED`, learner absent from Pending |
| T6 | SF10 regression | SF10 for SY still returns the remedial row after the cycle was carried and completed |
| T7 | Completion write-back | cycle-owner enrollment CP→PROMOTED; current-year enrollment untouched; audit row written |
| T8 | Re-finalize EOSY after grade correction | never-conducted `DEFERRED` rows cleared; conducted `DEFERRED` rows kept |
| T9 | Reconcile | `DEFERRED` rows of an enrolled learner survive; of a never-re-enrolled learner are flagged, not silently deleted |
| T10 | Rollover block report | `blocked:false` with `deferredCount>0` when every open cycle is carried |
| T11 | EnrollPro down | sync route → 503, UI shows error, no empty success |
| T12 | Rotation merge | one canonical TLE/Science row even when carried across years |

### 5.3 Golden checks
- `pnpm run verify` (root): typecheck + build + server build + lint + server tests.
- `cd server && pnpm run build && pnpm test` (needs the test DB guard).
- Seed matrix: `--remedial-per-grade --keep-remedial-pending` must still block rollover; default seed must archive cleanly.
- Manual QA script in §7.

---

## 6. Data migration / backfill

No schema migration required (`status` is a string).

One-off idempotent script `server/prisma/backfill-deferred-remedial.ts`:
1. For each student with `PENDING` rows on an archived year **and** an `ENROLLED` enrollment in a later SY → set rows `DEFERRED`; print the list.
2. Report (never auto-delete) `PENDING` rows for learners with no later enrollment — registrar decides via option C.
3. Dry-run by default; `--apply` to write; audit entry per batch.

Run on the dev DB: expected 0 changes (all 6 are `COMPLETED`).

---

## 7. Manual QA (must all pass before merge)

1. Student CP in SY N, not enrolled in N+1 → Pending list empty for N+1, rollover blocked with name + subject.
2. Enroll that student in N+1 (sync) → appears under N+1 with `Cycle SY N`, `DEFERRED` badge, current grade/section.
3. Enter RCM 60/100 boundaries + dates → Save & Complete → CP→PROMOTED, row COMPLETED, disappears from Pending, appears in History, certificate prints.
4. Repeat step 2's sync → still 0 pending, no duplicate rows.
5. Rollover N→N+1 after step 2 (before completion) → archive succeeds, `deferredCount` shown, audit logged.
6. SF10 for SY N shows the remedial row before and after completion.
7. Kill EnrollPro → tracker shows an error state, not 0; sync reports the failure.
8. Learner with 3+ failures → RETAINED path unaffected; Grade 10 CP → JHS_COMPLETER path unaffected.

---

## 8. Delivery order

| PR | Scope | Why this order |
|---|---|---|
| **1** | `DEFERRED` constant, carry-forward helper + enrollment hooks, guard split, completion write-back, reconcile/EOSY adjustments, T1–T4, T7–T10 | Pure backend, no UI change, existing tests stay green |
| **2** | `/pending` learner-based query + response shape + sync result/error propagation, T5, T11, T12 | Contract the UI consumes |
| **3** | `RemedialTracker.tsx` + `RemedialStudentRow.tsx` + `RemedialHistoryTable.tsx` + sync modal, remove auto-sync, cycle column, server stats | UI on a stable contract |
| **4** | Backfill script + `docs/ENROLLPRO_REMEDIAL_CONTRACT.md` update + `AGENTS.md` gotcha | Comms + data hygiene |

Rollback: PRs 1–2 are additive (new status, new response fields). Reverting PR 3 restores the old page against a backend that still returns the old fields (keep both shapes for one release: `enrollmentId` stays the row identity).

---

## 9. Open questions — need your call

1. **D1:** Auto-carry on enrollment (B) or explicit Defer (C)? *Recommend B + C.*
2. **D2:** On a passed remedial, should the failed year's stored status flip `CP → PROMOTED` (SF5 "Action Taken" shows Promoted) or stay `CP` as the historical decision? *Recommend flip — current behaviour, keeps SF5 correct.*
3. **D3:** For CP learners not yet enrolled in the new SY — fully hidden (your rule) or a count-only chip? *Recommend count-only chip so a lost learner is never invisible.*
4. **D4:** When a learner has two open cycles (failed in two consecutive years), show both rows or only the oldest? *Recommend both, one row each, cycle column disambiguates.*
