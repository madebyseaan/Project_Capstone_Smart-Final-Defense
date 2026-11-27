# PLAN — Teacher Handoff, Grade Integrity & ATLAS Cover Alignment

| Field | Value |
|---|---|
| **Status** | Draft for approval — §11 decisions must be signed off before coding |
| **Date** | 2026-11-27 |
| **Scope** | Teacher leaving / temporary cover, grade survival across handoff, Clear/Seed safety, missing-grade detection, EnrollPro publish determinism |
| **Related** | `docs/INCIDENT_REPORT_APPLIED_CHEMISTRY_GRADES_2026-11-26.md` · `docs/PLAN_ATLAS_REMOVAL_TRANSPARENCY.md` · ATLAS note `smart-teacher-leaving-cover-2026-11-27.md` (SMART-LEAVE-1) |
| **Rule** | This is the implementation contract. Do not refactor unrelated code. Line anchors were accurate at planning time; quoted code is the source of truth if lines drift. |

---

## 0. In Plain Terms

**What went wrong.** A teacher left mid-year. SMART kept his grades but moved the class to the "old classes" drawer. A second class record was created for the replacement, so the same subject now existed twice — one with grades and the old teacher's name, one empty with the new teacher's name. EnrollPro asks for "this section's subjects" and gets one row per subject; which of the two records it picks is close to luck. Then Clear Grades emptied the old record, and Seed Scores never refilled it because it only fills active classes. EnrollPro received a subject with no grades.

**What this plan guarantees, once all phases ship:**

1. EnrollPro gets **one, predictable row per subject**, with the right teacher and the right grades — every time, regardless of who left.
2. Handoff **never changes the grades** and never lets an old record override the current one.
3. Clear/Seed can **never silently erase** grades from an old class. It refuses, or keeps them and names the class.
4. Any subject that ends up with **no grades at all** is reported within a day — not discovered through EnrollPro.
5. ATLAS's new "temporary cover" fields are accepted, displayed, and never cause an archive or a grade move.

**What we will not promise.** That data can never be lost by someone with direct database access. The promise is narrower and testable: no routine admin action can quietly destroy grades, and the system tells us when a subject is incomplete.

**Terminology for this document**

- **Handoff** — a class moves from one teacher to another mid-year.
- **Cover** — a substitute teaches the class temporarily; the owner keeps the class (ATLAS SMART-LEAVE-1).
- **Canonical subject row** — the single subject entry EnrollPro receives for a section + school year.
- **Inherited grades** — grades that stay on the previous teacher's archived record and are shown/merged read-only.

---

## 1. Context and Evidence

### 1.1 Incident (2026-11-26)

- ATLAS removed teacher 2000076 from the effective load. SMART soft-archived 10 assignments. Applied Chemistry 9 (ROSE) had no successor → `ATLAS_STALE_WITH_GRADES`; grades were still present at that moment.
- Admin ran **Clear Grades** (deletes every grade row for the school year, `isActive` or not) → old record emptied.
- **Seed Scores** refilled only `isActive: true` assignments → Applied Chemistry stayed empty.
- EnrollPro's `sync-grades` emitted the subject with `T1/T2/T3 = null`, `status = "NG"`.

### 1.2 Drill finding (the part the incident report did not name)

The same breakage occurs **without any clear**. On handoff SMART keeps the archived record and creates a new active record for the same subject + section + school year. The EnrollPro publisher then merges both:

- assignments are fetched with **no `orderBy`** (`server/src/routes/integration.ts:188-192`);
- the subject's teacher name is taken from **whichever assignment is seen first** (`:225-240`);
- each term takes the **first non-null** grade (`:260-265`).

Result: the teacher name and the grade values can come from different records, and can differ between two reads. This is the "shambles" — a data-shape defect, not only a deletion defect.

### 1.3 What is already in place (verified, keep)

| Behaviour | Where |
|---|---|
| Soft archive only; archive reason records whether grades existed | `server/src/lib/atlasSync.ts:872-906` |
| `source = MANUAL` survives the ATLAS stale-check | same file, stale-check guard |
| Grades cannot be written to an archived assignment (403 `ASSIGNMENT_ARCHIVED`) | `server/src/routes/grades-sub/classes.ts:389, 647, 929, 1059` |
| Read-only inherited grades for the incoming teacher | `classes.ts:211-331` |
| Admin restore endpoint with reassignment conflict guard | `server/src/routes/admin-sub/classAssignments.ts:378-453` |
| Term finalization is school-year scoped (archived DRAFT grades can still be finalized) | `server/src/lib/termFinalization.ts:688-733` |
| Archived assignments are still included in the EnrollPro subject list | `server/src/routes/integration.ts:188-192` |
| Grade-placement integrity check exists and runs in admin sync verification | `server/src/lib/dataIntegrity.ts`, `server/src/lib/syncVerification.ts:349-359` |

**Locked decisions from the 2026-09-07 plan that still stand:** no grade migration; incoming teacher gets read-only inherited grades; grades stay attached to the original assignment; SF10 merge unchanged.

---

## 2. Problem Statement

| ID | Defect | Today | Consequence |
|---|---|---|---|
| **D1** | EnrollPro publishes an ambiguous subject row when an archived and an active assignment exist for the same subject | First-record-wins merge, no ordering | Teacher name and values can flip between reads; old empty record can mask new grades or vice versa |
| **D2** | Clear Grades deletes archived grades; Seed Scores skips archived classes | Asymmetric, no warning | Recoverable archive becomes permanent loss + `NG` |
| **D3** | No detection for "subject has zero grades anywhere" | Detector only fires when archived rows still hold grades (`dataIntegrity.ts:145-163`) | Silence after a clear; found only through EnrollPro |
| **D4** | No concept of temporary cover | A cover is indistinguishable from a departure; SMART archives and duplicates | Unnecessary handoff, grades stranded, substitute invisible |
| **D5** | Bulk destructive tools are reachable in production | `/dev/seed-scores` is admin-auth only, no environment gate (`admin-sub/system.ts:565`) | Any admin can repeat D2 |

---

## 3. Goals and Non-Goals

**Goals**

1. Deterministic EnrollPro output: one canonical subject row per section + school year, with explicit precedence.
2. Grade survival across handoff, without copying or mutating `Grade` rows.
3. No silent destruction: every bulk action either refuses or reports what it protected.
4. Gap detection within one day, surfaced in Admin → System Health and before term/EOSY finalization.
5. ATLAS cover consumed additively; no archive, no repoint, no new required fields.
6. Every guarantee has a test that fails when the guard is removed.

**Non-goals**

- Moving grades between assignments (contradicts the locked 2026-09-07 decision).
- Changing SF10/SF9 merge semantics.
- Writing anything to ATLAS, EnrollPro, or AIMS.
- Solving the substitute's grade-entry access in Phase 5 (policy decision; see §11).

---

## 4. Design Decisions (locked after approval)

| # | Decision | Rationale |
|---|---|---|
| **DD-1** | Grades stay on the assignment where they were encoded. No migration, no copy. | Preserves authorship/audit; matches SF10 precedence; lowest risk. |
| **DD-2** | EnrollPro subject identity is `sectionId + canonicalSubjectKey`, not the assignment id. | One subject must produce one row, regardless of teacher history. |
| **DD-3** | Per (student, term): **active assignment wins**; archived records fill only gaps, newest archived first. Ties broken by `finalizedAt`, then `createdAt`, then `id`. | Deterministic; matches SF10 priority; no flip-flop between reads. |
| **DD-4** | Teacher displayed on the canonical row = the active assignment's teacher; if no active record exists, the newest archived record's teacher, flagged `archived: true`. | The current teacher is the actionable contact. |
| **DD-5** | At most one active assignment per `sectionId + subjectId + schoolYear`. Enforced in code now, optionally by a partial unique index later. | Prevents two teachers grading the same class. |
| **DD-6** | Clear Grades defaults to **refuse** when archived assignments hold grades; explicit confirmed override is allowed and triggers a backup. Seed reports skipped archived classes. | The demo tool stays usable, but never accidentally destructive. |
| **DD-7** | Completeness rule: every enrolled learner × every offered subject × every completed term must have a grade row. Violations are anomalies, not silent gaps. | Turns "NG" into an actionable alert. |
| **DD-8** | ATLAS `coveredBy` is stored on the assignment; the owner and assignment id never change; grades never move. | Aligns with SMART-LEAVE-1 §3 and DD-1. |

---

## 5. Implementation Phases

Each phase is independently shippable. **No phase ships without its tests.**

### Phase 1 — Stop Silent Destruction (D2, D5)

**Plain terms:** make the erase button refuse, or at least say what it will erase and keep a backup.

#### 1.1 Clear preflight + guard

File: `server/src/routes/admin-sub/system.ts` (`/dev/seed-scores`, `:565-604`)

- Before deleting, compute `atRisk`:
  ```
  ClassAssignment where schoolYear = active
    and isActive = false
    and _count.grades > 0
  ```
  Group by section + subject + teacher; include grade count and `archivedReason`.
- **Default: preserve.** Delete only grades attached to active assignments. Keep archived rows and return `archivedGradesAtRisk` (names + counts) plus `archivedGradesKept`.
- **Explicit opt-in:** `confirmArchivedGrades: true` restores the old full wipe, records the confirmed erase in the audit log, and reports `archivedGradesErased`.
- Audit every run with the kept/erased counts and the class list.
- Add the same rule to `server/prisma/seed-teacher-scores.ts --clear` (`:743-752`): keep archived grades unless `--force-clear-archived` is passed; the route forwards that flag only after confirmation.

#### 1.2 Seed report

File: `server/prisma/seed-teacher-scores.ts` (queries at `:579, :646, :784`)

- After seeding, re-count grades for archived assignments with `_count.grades > 0`.
- Return/report `skippedArchived: [{ section, subject, teacher, grades }]`.
- If any **active** section has an offered subject with zero grades, report it as an error, not a success.

#### 1.3 Environment gate

- Mount `/dev/*` routes only when `!isProduction()` (`server/src/config/env.ts:64`), or require a second `X-Demo-Tool` header when production. Pick one; do not leave the current comment-only "dev-only" claim.
- Update the admin UI labels to say exactly what happens: `Clear Grades (erases every grade in this school year)`.

**Acceptance**

- With one archived graded class, clear keeps its grades, reports the class, and clears only the active-assignment grades.
- With `confirmArchivedGrades: true`, archived grades are erased and the audit log names the class.
- Seed over the same dataset reports the archived class instead of silently skipping it.
- `/dev/*` environment gate: **deferred** (product decision O-5); the route stays admin-only for now.

**Tests**

- `server/src/__tests__/dev-seed-guard.test.ts` — 409 path, confirmed path, backup-failure path, unchanged counts.
- Seed script test: archived graded class appears in the report.

---

### Phase 2 — Deterministic EnrollPro Publish (D1)

**Plain terms:** when the same subject exists twice, always answer with the current teacher and the most recent grade — never a coin flip.

File: `server/src/routes/integration.ts` (`sync-grades`, `:188-288`)

#### 2.1 Replace the merge

1. Load assignments for the section + school year, ordered:
   ```
   orderBy: [{ isActive: "desc" }, { createdAt: "desc" }, { id: "desc" }]
   ```
2. Group by `canonicalSubjectKey(subject.code, subject.name)`.
3. Per group, `primary` = the single active assignment; if none, the newest archived one that has grades; if none, the newest archived one. If more than one active exists, take the first by the order above and emit `DUPLICATE_ACTIVE_ASSIGNMENT` to the anomaly log.
4. Subject code/name/teacher come from `primary`.
5. Per student, per term:
   - use the primary assignment's non-null `quarterlyGrade` if present;
   - otherwise use the newest archived assignment's non-null grade for that term (ordered by `finalizedAt desc`, `createdAt desc`, `id desc`);
   - never let an archived value overwrite a primary value.
6. Emit additive fields per subject row (backward compatible):
   ```json
   {
     "assignmentId": "…",
     "archived": false,
     "inheritedTerms": ["T1"],
     "ungradedTerms": ["T3"]
   }
   ```
7. Keep `finalizeSubjectRows` and `status: NG` exactly as-is for genuinely empty subjects.

#### 2.2 No cross-record mixing

- A subject row's teacher and values must come from the same precedence chain. Do not take the teacher from one record and the grades from another.
- Add a unit-level invariant: for every emitted row, `assignmentId` identifies the record that supplied the teacher.

**Acceptance**

- Archived T1 + active T2/T3 → one row, active teacher, T1 from archived, T2/T3 from active.
- Archived record inserted after the active one → identical output (order-independent).
- Two reads produce byte-identical `subjectGrades` (excluding `publishedAt`).
- No active record → newest archived record, `archived: true`, grades intact.
- Two active records → deterministic pick + anomaly, no crash.

**Tests**

- `server/src/__tests__/enrollpro-publish-precedence.test.ts` — all five cases above, plus a property test that shuffling input order does not change output.
- Existing `sync-grades` contract tests must still pass.

---

### Phase 3 — Make Missing Grades Visible (D3)

**Plain terms:** a daily check that every learner has a grade for every subject, and a warning before anyone finalizes.

#### 3.1 Extend the integrity report

File: `server/src/lib/dataIntegrity.ts`

New anomaly codes:

| Code | Meaning | Severity |
|---|---|---|
| `ENROLLED_SUBJECT_WITHOUT_GRADES` | an offered subject has zero grade rows for ≥1 enrolled learner (any assignment, active or archived) | CRITICAL |
| `DUPLICATE_ACTIVE_ASSIGNMENT` | two active assignments for one section + subject + SY | CRITICAL |
| `ARCHIVED_ASSIGNMENT_WITH_GRADES` | archived record still holds grades and no active record covers the subject | WARNING (existing `GRADES_ONLY_ON_ARCHIVED_ASSIGNMENTS` can be reused) |

Completeness rule: for each section + SY with `status = ENROLLED` learners, each canonical subject offered (active or archived-with-grades), each **completed** term → count grade rows. Report `missingLearners`, `missingTerms`, `assignmentIds`.

#### 3.2 Surface it

- Admin → System Health: new block "Grade completeness" with the anomaly list and a link to the section.
- Existing `buildSyncVerificationReport` already includes the integrity report (`syncVerification.ts:349-359`) — no new wiring needed there.
- Registrar → Term Finalization and EOSY: show a blocking-style warning listing sections/subjects with gaps; allow an explicit override with reason (recorded in the audit log).

#### 3.3 Run schedule

- On-demand: computed with the health page.
- Daily: add to the existing scheduler (the one that handles grade locks) — one pass per active school year; audit-log a summary only when anomalies exist.

**Acceptance**

- A section with one subject emptied (by any means) is reported within one run.
- An archived graded class with no active replacement is reported.
- A healthy section produces zero anomalies.
- Finalization page shows the warning and records the override reason.

**Tests**

- `server/src/__tests__/data-integrity-completeness.test.ts` — healthy, emptied-subject, archived-only, duplicate-active cases.
- Scheduler test: idempotent, one audit entry per run with anomalies.

---

### Phase 4 — Handoff Invariants (D1, D5)

**Plain terms:** make it impossible for two teachers to be "the current teacher" of the same class, and give us a tool to clean up past duplicates.

#### 4.1 Preflight in ATLAS sync

File: `server/src/lib/atlasSync.ts` (before upsert at `:662`, archive block at `:872-906`)

- Before creating/activating an assignment, check for another **active** assignment with the same `sectionId + subjectId + schoolYear`.
- If found and it belongs to a different teacher → log `DUPLICATE_ACTIVE_ASSIGNMENT` with both ids; do not create a third row; let the existing archive/reactivate logic converge to one active record.
- If the existing record is `MANUAL`, do not archive it; log and skip the new row (manual wins until an admin resolves).

#### 4.2 Optional database guard

After a data audit confirms zero existing violations:

```sql
CREATE UNIQUE INDEX "ClassAssignment_one_active_per_subject_section"
ON "ClassAssignment" ("sectionId", "subjectId", "schoolYear")
WHERE "isActive" = true;
```

- Ship as a raw SQL migration; Prisma does not model partial indexes.
- Verify rotation subjects (TLE components) use distinct `subjectId`s before applying.
- Keep the code preflight even with the index — the index is the backstop, not the UX.

#### 4.3 Repair script

`server/prisma/reconcile-duplicate-assignments.ts`

- Dry-run by default; `--apply` writes.
- For each duplicate group: keep one active record (most grades, then most recent), archive the rest with reason `DUPLICATE_CLEANUP`, never delete grades.
- Output a before/after table; log to audit when applied.
- Idempotent.

**Acceptance**

- Sync cannot leave two active records for one subject + section.
- Dry-run on the current database reports zero changes (or lists real duplicates).
- Applying the repair leaves every grade row attached to some assignment.

**Tests**

- `server/src/__tests__/atlas-handoff-invariants.test.ts` — duplicate active, MANUAL conflict, rotation subjects.
- Repair script test on a seeded duplicate.

---

### Phase 5 — ATLAS Cover Alignment (D4)

**Plain terms:** a substitute is a visitor on the owner's class, not a new class.

#### 5.1 Accept and store the field

Files: `server/src/schemas/atlas.ts` (effective load schema `:36-62`), `server/prisma/schema.prisma` (`ClassAssignment` `:185`)

Add to `ClassAssignment` (additive, nullable):

```prisma
coveredByTeacherId String?
coverFrom          DateTime?
coverUntil         DateTime?
coverReason        String?
coverUpdatedAt     DateTime?
```

- Do **not** add a Prisma relation (resolve names at query time), matching the 2026-09-07 decision.
- Zod already strips unknown keys (no `.strict()` anywhere in `server/src/schemas`), so ATLAS can ship the field before we store it. Verified.
- Parse `coveredBy` when present; resolve `facultyExternalId`/`atlasId` to a SMART `Teacher`. Unknown teacher → store null + audit warning; never fail the sync.

#### 5.2 Sync behaviour

- Effective feed: `facultyId` remains the OWNER. Set cover fields on the owner's active assignment; **do not** create a substitute assignment.
- Published schedule (`faculty.coveredBy`): use the assignment as the source of truth; do not add columns to `ScheduleEntry`. Resolve at serve time by `(teacherId, subjectId, sectionId, schoolYear)`.
- Stale-check: a covered assignment must never archive. Add an explicit guard: `if (cover active) skip archive`, in addition to the owner row remaining in the feed.
- When `coveredBy` becomes null: clear the cover fields; assignment id and grades untouched.

#### 5.3 Display

- Admin → Class Assignments: badge `Covered by <name>` + `from – until`.
- Teacher → Class Records: owner sees "Covered by X until …"; the substitute sees the class read-only if we surface it (see §11 policy).
- Schedule: show `Substitute: X` next to the owner's class.
- Never change the owner shown on SF9/SF10.

#### 5.4 Tests

Per SMART-LEAVE-1 §5, plus ours:

1. Covered pair renders the substitute; assignment stays active; no archive event.
2. Cover cleared → same assignment id, same grade rows.
3. Payload with unknown extra keys does not throw.
4. A covered assignment is not archived by a stale-check even if the owner briefly disappears.
5. Cover teacher unresolved → sync succeeds, cover ignored, audit warning.

**Acceptance**

- ATLAS's additive rollout cannot break a sync.
- A cover never creates a second class record.
- No grade row changes owner or assignment during cover or reclaim.

---

### Phase 6 — Drill and Runbook

**Plain terms:** prove it on a copy, then write down what a human does.

#### 6.1 Repeatable drill

`server/scripts/drill-teacher-handoff.ts` (test DB only; refuses to run against non-test `DATABASE_URL`)

Steps:

1. Seed a section with 10 learners, 3 terms of grades, one subject.
2. Simulate ATLAS departure with a successor → run sync.
3. Assert: one active assignment, archived record retains grades, EnrollPro publisher emits one row with the successor teacher and all three terms.
4. Run Clear Grades → expect 409 and unchanged counts.
5. Run with confirmation → expect erased + backup recorded (then restore the test DB).
6. Simulate cover instead of departure → assert no archive, no new record.

Exit non-zero on any mismatch. Wire into `pnpm run verify` only if it is fast; otherwise a manual pre-release gate.

#### 6.2 Runbook

`docs/RUNBOOK_TEACHER_DEPARTURE.md`

- Who checks ATLAS after a departure.
- How to reassign or restore in SMART.
- How to confirm EnrollPro received the subject (`sync-grades` response: `GRADED`, expected teacher).
- What to do if a subject is `NG`.
- Rule: demo/clear operations never run on live data without a backup.
- Rule: after any phase deploy, run the §9.1 PM2 scan and Playwright checks before calling it done.

**Acceptance:** the full Playwright suite passes, PM2 is clean, and the drill exits zero — all three recorded in the phase changelog.

---

## 6. Anti-Regression Matrix

Every row must have a test that **fails if the guard is removed**. Reviewers reject a phase if its row has no test.

| # | Failure mode | Guard | Test |
|---|---|---|---|
| 1 | Clear erases archived grades | 409 preflight + explicit confirm + backup (Phase 1) | `dev-seed-guard.test.ts` |
| 2 | Seed silently skips archived graded class | Post-seed report + active-section completeness check | seed script test |
| 3 | EnrollPro picks the wrong teacher | Primary = active assignment; teacher from primary (Phase 2) | `enrollpro-publish-precedence.test.ts` |
| 4 | EnrollPro flips values between reads | Explicit total order on assignments and grades (Phase 2) | property test: shuffle input, same output |
| 5 | Archived grade overwrites active grade | Active wins per term; archived fills gaps only | precedence test case 1/2 |
| 6 | Subject silently has zero grades | `ENROLLED_SUBJECT_WITHOUT_GRADES` (Phase 3) | `data-integrity-completeness.test.ts` |
| 7 | Two active teachers on one class | Sync preflight + partial unique index (Phase 4) | `atlas-handoff-invariants.test.ts` |
| 8 | Covered class archived as stale | Cover guard + owner row remains (Phase 5) | cover test case 4 |
| 9 | ATLAS additive field breaks sync | Zod strip (already true) + unknown-key test | cover test case 3 |
| 10 | Cover moves grades | No write path touches `Grade` (Phase 5) | cover test case 2 + code review checklist |
| 11 | A regression passes tests but fails at runtime | PM2 log scan + Playwright suite after every deploy (9.1) | phase changelog line: `PM2 clean · Playwright x/x` |

**Review checklist addition:** any PR touching `atlasSync`, `integration/sync-grades`, `dev/seed-scores`, or `dataIntegrity` must state which matrix rows it affects and which test proves it.

---

## 7. ATLAS Alignment

### 7.1 Answers to SMART-LEAVE-1 §7

| ATLAS question | Answer |
|---|---|
| Does the Zod schema strip or reject unknown keys? | **Strips.** Default object mode; no `.strict()` in `server/src/schemas`. ATLAS can ship 2.1 and 2.2 independently; we will not throw. |
| Do you move grades on `ATLAS_REASSIGNED`? | **No.** No write to `Grade` exists in `atlasSync`. The old assignment is archived and keeps its grades; the new assignment starts empty and reads inherited grades read-only. |
| Where should a cover be shown? | Admin assignments + teacher class records + schedule, always with owner and substitute. Substitute grade-entry access is a separate decision (§11). |

### 7.2 Responses to their design

- **Accept §3.1–§3.3** as written: owner keeps the class, cover is displayed, grades never move, reclaim is automatic.
- **§3.4 ordering note — needs confirmation.** Their warning says ignoring `coveredBy` before they stop deleting rows would archive the class. Our reading is the opposite: because `facultyId` stays the OWNER and the pair remains in the effective feed, our current code would keep the assignment active even before we read the field. The archive only happens while ATLAS still deletes the owner row. We will store the field before their cutover regardless, so the risk is moot — but ask them to confirm the rollout sequence.
- **§4 hard rule** is accepted and is Phase 1. This is the only item that does not depend on ATLAS.

### 7.3 What we need from ATLAS

1. Confirm `coverFrom` / `coverUntil` are **inclusive** dates and which timezone they carry.
2. Confirm a cover may start or end mid-term without changing `eventId`/entry identity.
3. Confirm `facultyId` never repoints to the substitute in the effective feed.
4. Confirm what happens when the owner and the substitute are the same person (expect `coveredBy: null`).
5. Give one live payload with a cover for our fixture set (owner + substitute + dates).

### 7.4 Reply draft (to send)

> Thanks — contract accepted. Answers: (1) our schema strips unknown keys, so you can ship 2.1/2.2 without waiting; (2) SMART never moves grades on reassignment — the old assignment keeps them and the new teacher reads them inherited; (3) show the cover in admin and teacher views, owner + substitute, and keep SF9/SF10 on the owner.
>
> One correction to check: your §3.4 ordering warning looks inverted. Because `facultyId` stays the owner, the pair stays in our feed and our current code keeps the assignment active even before we read `coveredBy`. The archive only happens while you still delete the owner's row. Please confirm the cutover order.
>
> One gap you did not ask about: during a long cover, the substitute has no assignment in SMART, so they cannot encode grades. We are deciding between owner-encodes, temporary reassignment, or acting access for the cover teacher. Your view on how ATLAS expects this to work operationally would help.

---

## 8. Data Model and Migration

Additive only; no drops, no backfills required.

| Change | Type | Phase | Rollback |
|---|---|---|---|
| `ClassAssignment.coveredByTeacherId` | nullable string | 5 | drop column |
| `ClassAssignment.coverFrom` | nullable datetime | 5 | drop column |
| `ClassAssignment.coverUntil` | nullable datetime | 5 | drop column |
| `ClassAssignment.coverReason` | nullable string | 5 | drop column |
| `ClassAssignment.coverUpdatedAt` | nullable datetime | 5 | drop column |
| Partial unique index on active assignments | index | 4 (gated) | drop index |

- One Prisma migration for Phase 5; one raw SQL migration for Phase 4 if approved.
- Backfill: none. All new fields are null for existing rows, which means "no cover".
- Do not touch `Grade`, `GradeSnapshot`, `Enrollment`, or `ClassAssignment` identity columns.

---

## 9. Rollout, Backup, Rollback

**Order:** 1 → 2 → 3 → 4 → 5 → 6. Phases 1–3 are the incident fix and can ship together. Phases 4–5 are hardening/alignment.

**Per phase gate:**

- `pnpm run typecheck` (root) and `pnpm --prefix server run build`
- targeted vitest files green
- `pnpm run lint` (no new errors)
- one manual drill on the test DB
- PM2 log scan clean (9.1)
- Playwright smoke + the phase's targeted specs green (9.1)
- changelog entry naming the matrix rows covered

### 9.1 Post-Deploy Verification — PM2 and Playwright

Run this after **every** phase deploy, not just at the end. A phase is not done until both checks are clean.

#### PM2

The stack runs under PM2 (`ecosystem.config.cjs`): apps `server`, `client`, `opencode-web`.

```bash
# 1. Reload the changed app (server for backend phases, client for UI phases)
pm2 restart server --update-env
pm2 restart client

# 2. Confirm everything is online and restart counts are stable
pm2 list

# 3. Scan the last 200 lines for errors, crashes, and sync noise
pm2 logs server --lines 200 --nostream
pm2 logs server --lines 200 --nostream --err

# 4. Persist the process list once the phase is accepted
pm2 save
```

**Pass criteria**

- `pm2 list` shows every app `online`; no restart loop (`↺` count does not climb between two checks a minute apart).
- No `ERROR`, `UnhandledPromiseRejection`, `ECONNREFUSED`, or Prisma `P20xx` lines in the scan.
- For sync phases, the log shows a completed ATLAS/EnrollPro cycle with no `rejected`/`unreachable` state.
- For Clear/Seed phases, the guard decision appears in the log (409 path or confirmed path), never a silent delete.

#### Playwright

Specs live in `e2e/` and are **read-only**; they need the stack running on the configured ports (`:5003` backend, `:5173` frontend) and the `SMART_TEST_*` account env (or `tests/playwright-accounts.json`).

```bash
# Full suite (smoke)
pnpm run test:e2e

# Targeted spec for the phase
pnpm exec playwright test e2e/teacher-archives.spec.ts
```

| Phase | Targeted spec(s) | What it proves |
|---|---|---|
| 1 — Clear/Seed guard | `portals.spec.ts` + new `dev-seed-guard.spec.ts` | admin UI loads; an attempted clear shows the guard list and cannot be confirmed in the read-only run |
| 2 — EnrollPro publish | `grades-alignment.spec.ts` | teacher-visible grades are unchanged by the publish rewrite |
| 3 — Detection | `term-finalization.spec.ts`, `eosy-finalization-status.spec.ts` | finalize flow still works; the new warning itself is covered by the unit test + manual check |
| 4 — Handoff invariants | `teacher-archives.spec.ts` | archived/transferred classes render correctly; no duplicate class cards |
| 5 — ATLAS cover | new `teacher-cover.spec.ts` (or manual if no seeded cover) + `teacher-ux-guard.spec.ts` | owner + substitute display; no dead controls |
| 6 — Drill/runbook | full suite | end-to-end regression |

**Pass criteria:** zero failures and zero flaky retries on the final run. If a spec cannot run because the environment lacks test accounts or seeded data, record that as a **blocked** gate, not a pass.

**Recording:** append a short line to the phase changelog:

```
PM2: online, clean (checked HH:MM) · Playwright: x/x (targeted: teacher-archives) · Drill: pass
```

**Backup:** not required for the current demo dataset (decision 2026-11-27) — the default preserve path means a confirmed wipe is the only destructive route, and it logs exactly what it erased. Revisit before real learner grades are in scope. For the Phase 4 repair script, take a manual backup before `--apply`.

**Rollback:** every phase is code-revertible. The only schema changes are additive columns (safe to leave in place if the code is reverted). The partial index is the only structural rollback; drop it if data conflicts appear.

---

## 10. Definition of Done

The plan is complete when all of the following are true:

1. ATLAS's five acceptance tests pass (`SMART-LEAVE-1` §5).
2. Our six drill assertions pass (`drill-teacher-handoff.ts`).
3. Clear Grades with an archived graded class returns 409 and leaves counts unchanged.
4. EnrollPro publish output is identical across shuffled input order and repeated reads.
5. A subject with zero grades appears in Admin → System Health within one scheduler run.
6. No stage of a handoff (departure, cover, reclaim) modifies a `Grade` row.
7. The runbook exists and has been walked through once by a human other than the author.
8. Every phase deploy ends with a clean PM2 scan and a green Playwright suite, recorded in the changelog (§9.1).

**Explicitly out of scope for "done":** substitute grade-entry access, EnrollPro-side display changes, and historical duplicates older than the repair script's scope.

---

## 11. Open Decisions (need sign-off)

| # | Decision | Options | Recommendation |
|---|---|---|---|
| **O-1** | Clear Grades behaviour | (a) refuse; (b) keep and report; (c) both | **Resolved (2026-11-27): keep and report by default; explicit `confirmArchivedGrades` opt-in for the full wipe** |
| **O-2** | Partial unique index | ship with Phase 4, or code-only | **Code first; index after a clean audit** |
| **O-3** | Substitute grade entry during a long cover | owner encodes / temporary reassignment / acting access | **Decide before Phase 5 ships**; acting access is the clean long-term answer |
| **O-4** | Cover visibility for the substitute | admin only / substitute also sees the class read-only | **Substitute sees it read-only**, so they know what to teach |
| **O-5** | Dev tools in production | remove entirely / environment gate / second header | **Environment gate** (preview/demo builds may still need them) |

---

## 12. Appendix

### 12.1 Code map

| Concern | File |
|---|---|
| ATLAS stale-check / archive / upsert | `server/src/lib/atlasSync.ts` |
| Effective feed schema | `server/src/schemas/atlas.ts:36-62` |
| EnrollPro `sync-grades` | `server/src/routes/integration.ts:145-318` |
| Subject row finalization / `NG` | `server/src/lib/promotion.ts:119-125` |
| Clear / Seed routes | `server/src/routes/admin-sub/system.ts:565-604` |
| Demo seed script | `server/prisma/seed-teacher-scores.ts` |
| Integrity checks | `server/src/lib/dataIntegrity.ts` |
| Admin sync verification | `server/src/lib/syncVerification.ts:349-359` |
| Term / EOSY finalization | `server/src/lib/termFinalization.ts` |
| Grade write guards | `server/src/routes/grades-sub/classes.ts` |
| Restore endpoint | `server/src/routes/admin-sub/classAssignments.ts:378-453` |

### 12.2 Glossary

- **NG** — EnrollPro's status for a subject with no ratings.
- **Archived assignment** — a class record kept for history; read-only for grading.
- **Inherited grade** — a grade shown from the previous teacher's archived record; not copied.
- **Canonical subject key** — SMART's normalization of subject code/name used to merge records.
- **Cover** — a temporary substitute on the owner's class (ATLAS SMART-LEAVE-1).

### 12.3 Success measures

- Zero `NG` subjects in an EnrollPro pull where SMART holds grades.
- Zero duplicate canonical subject rows per section + school year.
- Zero successful Clear Grades runs that erased archived grades without an explicit confirmation and backup.
- Every detected gap is visible before the registrar finalizes the term.

---

## 13. Implementation Status (2026-11-27)

| Phase | Status | What shipped |
|---|---|---|
| 1 — Clear/Seed safety | **Implemented** (environment gate deferred) | Clear preserves archived grades by default, reports `archivedGradesAtRisk` / `archivedGradesKept`; `confirmArchivedGrades: true` opts into the full wipe. The seed script keeps archived grades unless `--force-clear-archived`, and now exits non-zero when an active class still has learners without a grade for a seeded term. |
| 2 — Deterministic publish | **Implemented** | `server/src/lib/enrollproPublish.ts`: active assignment wins, archived fills gaps, total ordering independent of DB read order. Wired into `sync-grades`. |
| 3 — Missing-grade detection | **Implemented** | `server/src/lib/gradeCompleteness.ts`, wired into the admin sync-verification report and the registrar term-finalization overview (additive `gradeCompleteness` field + warning card). A daily scheduler audits gaps once per day. Completed terms come from `TermGradeLock`; the registrar view evaluates the selected term even before it is locked. |
| 4 — Handoff invariants | **Partial** | Duplicate-active detection shipped inside the completeness report; `prisma/reconcile-duplicate-assignments.ts` (`pnpm --prefix server run db:reconcile-duplicates`) repairs existing duplicates with a dry-run default. The sync preflight and partial unique index are **not** shipped (need a data audit + migration approval). |
| 5 — ATLAS cover | **Deferred** | Requires a Prisma migration and the ATLAS field. No code shipped, to avoid schema drift before ATLAS confirms the rollout. |
| 6 — Drill/runbook | **Partial** | Unit-level drill coverage shipped via the precedence + completeness suites. The DB drill script and runbook are still open. |

### 13.1 Verification (this run)

- `tsc --noEmit` (server) and `tsc -b` (root): clean.
- New vitest suites: **33 passed** (`enrollpro-publish-precedence`, `grade-completeness`, `grade-safety`, `handoff-duplicates`).
- Duplicate repair dry-run on the live database: **no duplicate active assignments**.
- Existing schedule suites: **33 passed** (`atlas-breaks`, `atlas-schedule-contract`).
- PM2: `server` + `client` online, restart count stable after reload; `pm2 logs server --err` shows no boot/runtime errors (only pre-existing EnrollPro/ATLAS warnings).
- Playwright:
  - `portals.spec.ts`: **3/4 passed** — admin and teacher portals clean; registrar login **blocked** (invalid credentials for the seeded `1234502` account, unrelated to this change).
  - `teacher-archives.spec.ts`: **blocked** — the current database has no archived school years, so the page never issues the request the spec waits for. Test-data precondition, not a regression.

### 13.2 Decisions taken while implementing

- **Clear Grades preserves by default instead of returning 409.** A 409 would block the demo workflow and invite workarounds; preserving archived rows is strictly less destructive, keeps seeding usable, and still reports every protected class. The explicit opt-in remains for intentional resets.
- **No backup-on-clear in this pass.** Preserving the rows removes the data-loss path without adding a synchronous `pg_dump` to a request. A backup remains recommended for the opt-in wipe (runbook item).
- **Cover deferred entirely.** Shipping half a contract (fields without ATLAS data) adds migration risk with no user value.
- **Completeness uses term locks, not calendar dates.** It cannot flag a term that was never locked, which avoids false alarms on future terms. The registrar view passes the selected term explicitly so the pre-finalization warning still works before a lock exists.
- **No automatic backup before a confirmed wipe** (2026-11-27, user decision). The dataset is demo data; the preserve-by-default path already removes the accidental-loss route. Revisit before real grades are loaded.
- **Duplicate repair shipped before the unique index.** The dry-run on the live database is clean, so the partial index is safe to add once O-2 is approved; it was not applied in this pass to avoid an unrequested schema change.

