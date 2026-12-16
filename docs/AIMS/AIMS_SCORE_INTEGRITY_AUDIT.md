# AIMS Score Integrity — Audit & Remediation Plan

Status: **proposed — no code changes in this document**
Date: 2026-12-11
Scope: AIMS → SMART score staging, import into the class-record ledger, drift/resync, provenance

---

## 1. Reported symptom

> Imported AIMS scores, removed them, then re-fetching/importing does not bring them back.

Reproduced in code. Three removal paths permanently block re-import:

| Path | UI action | Code |
|---|---|---|
| A | remove the last WW/PT column | `executeRemoveTask` — `src/pages/teacher/components/classRecordActions.ts:563` |
| B | delete a learner's grade row | `DELETE /grade/:gradeId` — `server/src/routes/grades-sub/classes.ts:1149` |
| C | clear a single cell to blank/0 | `POST /grade/batch` — `server/src/routes/grades-sub/classes.ts:924` |

Only the bulk “Clear scores” button resets the staging stamp
(`classes.ts:1298-1313`). Everything else leaves it set.

---

## 2. How the pipeline works today

```
AIMS API ──► processAimsCourseData          (lib/aimsScoreSync.ts)
                 │  upsert AimsScore per (class, student, assessment)
                 │  importedAt  = null  on create
                 │  importedAt  = preserved on update
                 │  stale sweep deletes non-imported rows only
                 ▼
            AimsScore  (staging table, @@unique class+student+assessment)
                 │
      POST /aims-import
                 │  filter: importedAt == null            ← the bug
                 │  allocate free WW/PT columns
                 │  write Grade.writtenWorkScores / perfTaskScores / QA
                 │  stamp importedAt + imported* snapshots
                 ▼
              Grade ledger (isAims: true, assessmentId, per column)
```

Two independent facts are stored about the same import:

1. `AimsScore.importedAt` — “this staging row was imported at some point”.
2. `Grade.*Scores[i].isAims + assessmentId` — “this ledger cell came from AIMS”.

Nothing keeps them in sync. That is the whole class of bugs below.

---

## 3. Root cause

`importAimsScoresToGrades` decides what to import from the **stamp**, not from
the **ledger**:

```ts
// server/src/lib/aimsImport.ts:275
const nonImported = studentScores.filter(s => s.importedAt == null);
if (nonImported.length === 0) {
  alreadyImportedSkipped += studentScores.length;
  continue;
}
```

If the ledger item was deleted but the stamp survived, the function concludes
“already imported” and writes nothing. Because the drift check also requires the
stamp (`lib/aimsResync.ts:135`) and then requires the ledger item to exist
(`aimsResync.ts:197`), the score vanishes from every surface at once:
no import, no drift notice, no badge.

---

## 4. Findings

Severity: **P0** = data loss / blocked workflow, **P1** = wrong state shown,
**P2** = robustness/audit.

### P0

**F1 — `importedAt` is never invalidated by ordinary ledger edits**
`classes.ts:924-1005` (batch save), `classes.ts:1149` (grade delete),
`classRecordActions.ts:563-642` (column remove) all leave the stamp intact.
Only `classes.ts:1298-1313` resets it.
*Impact:* the reported dead end; re-import cannot restore a deleted score.

**F2 — allocation can overflow the DepEd column caps and silently lose scores**
`aimsImport.ts:295-333` (`place`, `overflow = maxLenOf(key)`) has no clamp to
`MAX_WW_COLUMNS = 5` / `MAX_PT_COLUMNS = 3` (`lib/assessmentColumns.ts:8-9`),
while every batch save truncates to those caps (`classes.ts:928-933`).
*Impact:* a class with 6+ WW AIMS assessments gets items written past index 4,
invisible in the UI (`useAssessmentMeta.ts:45,54` cap the count at 5/3), then
deleted on the next save — with `importedAt` stamped, so unrecoverable.

**F3 — the two provenance sources can disagree in both directions**
`importAimsScoresToGrades` dedupes against the ledger (`aimsImport.ts:282-292`)
but filters by the stamp (`aimsImport.ts:275`). A row with `importedAt = null`
whose ledger item still exists is protected only by the dedupe; a row with the
stamp set whose item is gone is blocked forever.

**F14 — ragged rows + positional column removal delete different columns**
AIMS import only writes rows for learners with staged scores; learners without
a row keep a shorter array. `executeRemoveTask` splices `length - 1` per learner
(`classRecordActions.ts:599-605`), so “remove last column” deletes the AIMS
column for some learners and a **manual score** for others.
*Fix:* import pads every editable row to the class width, and removal pads to
the class width before cutting the same index.

### P1

**F4 — “imported” progress is counted per assessment, not per learner**
`AimsLinkedPanel.tsx:159-169` marks an assessment imported if **any** row has
`importedAt`. One learner imported ⇒ the whole assessment shows as done.
`ClassRecordHeroTools.tsx:59` inherits the same rule.

**F5 — QA skipped as “occupied” is pending forever**
`aimsImport.ts:344-358` leaves `importedAt = null` when the teacher already has
a term-assessment score. Any counter derived from the stamp therefore reports a
permanent pending assessment.
*Regression introduced by the new `Import AIMS scores` toolbar label —
this must be fixed with F6, otherwise the button never returns to
`AIMS: <code>`.*

**F6 — `GET /aims-scores` only echoes the stamp**
`aims.ts:225` returns `importedAt` verbatim, so the client cannot tell
“imported and still in the ledger” from “imported then deleted”. This is why
every disclosure surface lies after a manual removal.

**F7 — term move duplicates the score instead of moving it**
Sync re-bins a row by `gradedAt` and overwrites `AimsScore.term`
(`aimsScoreSync.ts:318-331`). The ledger item stays in the old term, the dedupe
check reads only the current term's grade (`aimsImport.ts:282-292`), so
importing in the new term creates a second ledger item. Drift reports
`term_moved` (`aimsResync.ts:174-193`) but nothing removes the stale item.

**F8 — `clearScores` leaves stale drift baselines**
`classes.ts:1306-1313` clears `importedAt` but not
`importedPointsEarned / importedMaxPoints / importedAttemptNumber / importedTerm`.
`aimsResync.ts:202-226` then treats the old snapshot as a real baseline.

**F9 — import does not stamp `lastEditedByUserId`**
`aimsImport.ts:377-402` upserts the grade without the acting user, so the
row-level “last edited by” is null for AIMS writes.

**F10 — misleading skip counts**
`aimsImport.ts:277` counts rows, not assessments; the toast in
`AimsLinkedPanel.tsx:62-73` reports “N already imported” for a handful of rows.
`aimsImport.ts:96-98` returns an empty result with no reason when there is no
staging data at all.

### P2

**F11 — no mutual exclusion on import**
Allocation is computed before the transaction (`aimsImport.ts:243`) from a
snapshot. Two tabs (or owner + cover teacher) can interleave with a concurrent
batch save; expected column indices drift and items can land on top of teacher
columns.

**F12 — silent no-op when staging is empty**
`aims.ts` import route returns `savedCount: 0` with no differentiation from
“everything already imported”.

**F13 — `isAims` column marking is derived from “any student”**
`ClassRecordTable.tsx:159-187` flags a column as AIMS if any learner's item has
`isAims` at that index. After partial deletions a teacher column can render as
AIMS. Cosmetic, but it feeds the confusion.

---

## 5. Design decision — the ledger is the source of truth

Proposed invariant:

> An AIMS assessment counts as **imported for a learner** iff that learner's
> ledger for the term still contains the assessment: a WW/PT item with
> `isAims === true && assessmentId === id` (and a non-zero score), or a QA with
> `qaSource === "AIMS" && qaAssessmentId === id`.
>
> `AimsScore.importedAt` becomes a **provenance/audit marker only**. It is never
> the authority for “can I import this again”.

Why this rule:

- It matches what the teacher sees. If the score is not in the ledger, it is not
  imported.
- It makes re-import naturally idempotent: the dedupe (`isAims` + `assessmentId`)
  already prevents duplicates when the item is present.
- It fixes the reported bug plus F5/F6 without a schema migration.
- It keeps the existing drift/resync design, which already edits ledger items by
  `assessmentId` (`aimsResync.ts:99, 434`).

“Non-zero score” is deliberate: a cleared cell is a 0/blank placeholder, so
re-import restores it. A genuine AIMS 0 simply re-imports as 0 — harmless.

Rejected alternatives:

- *Reset `importedAt` in every write path* — five call sites today, more later;
  one missed path reintroduces the bug.
- *Drop `importedAt` and derive everything* — loses the audit/provenance
  snapshot the resync diff depends on.
- *Block ledger deletion of AIMS cells* — hostile; teachers must be able to
  correct their own record.

---

## 6. Phased plan

### Phase 0 — stop the bleeding (small, ships first)

1. `ClassRecordHeroTools.tsx` — compute pending count from the server payload
   (Phase 1) **and** exclude QA rows already skipped as occupied. Until Phase 1
   lands, count only WW/PT `importedAt == null`.
2. `aimsImport.ts` — clamp allocation to `MAX_WW_COLUMNS` / `MAX_PT_COLUMNS`;
   return `skipped.overCapacity` and do **not** stamp rows that could not be
   placed.
3. `AimsLinkedPanel.tsx` — surface over-capacity as a blocking warning instead
   of a success toast.

**Acceptance:** a 7-WW-assessment course imports 5 and reports “2 did not fit —
WW is capped at 5”; the badge never claims “all imported”.

### Phase 1 — ledger-derived import state (the actual fix)

1. New `server/src/lib/aimsLedgerState.ts` (pure, unit-testable):
   - `ledgerAimsEntries(grade): Map<assessmentId, "WW" | "PT" | "QA">`
   - `isAssessmentInLedger(grade, assessmentId): boolean`
   - `pendingAssessments(rows, grades): { assessmentId, studentsMissing }[]`
2. `aimsImport.ts` — replace `importedAt == null` with
   `!isAssessmentInLedger(studentGrade, s.assessmentId)`.
   Keep stamping `importedAt` after a successful write.
3. `routes/grades-sub/aims.ts` `GET /aims-scores` — load `Grade` rows for
   `classAssignmentId + term` and derive each row's `importedAt` from the ledger.
   Add to the payload:
   - `pendingAssessmentCount` (distinct assessments with ≥ 1 learner missing),
   - `assessmentCapacity: { ww: 5, pt: 3 }`,
   - `overCapacityAssessmentIds`.
   No writes in the GET.
4. `AimsLinkedPanel` / `ClassRecordHeroTools` / `useAimsData` — read the
   server-derived values; delete the client-side `importedAt` scans.
5. Tests (`server/src/__tests__/aims-import-state.test.ts`):
   - import → `DELETE /grade/:id` → import restores the column
   - import → remove last WW column → import restores it
   - import → set cell to 0 → import restores the AIMS value
   - import twice without changes → no duplicate columns, `savedCount = 0`
   - QA occupied → not counted as pending, teacher QA preserved
   - over-capacity → reported, not silently dropped

**Acceptance:** all six cases pass; the toolbar returns to `AIMS: <code>` once
every importable assessment is represented in the ledger.

### Phase 2 — state hygiene

1. `clearScores` also nulls `importedPointsEarned / importedMaxPoints /
   importedAttemptNumber / importedTerm` (F8).
2. `aimsImport` sets `lastEditedByUserId` (F9).
3. Fix `alreadyImportedSkipped` to count assessments; add
   `reason: "no_staging_rows"` to the empty result (F10/F12).
4. Term move (F7): on sync, when `row.term` changes, clear its provenance and
   remove the stale ledger item from the previous term (or convert it to a plain
   column). Requires a decision — see §8.
5. `ClassRecordTable` AIMS column marking: derive per column from the majority /
   any-non-zero rule rather than a single learner (F13).

### Phase 3 — robustness

1. Import mutex keyed by `classAssignmentId + term` (same pattern as
   `syncCooldowns`), so allocation and writes are serialised (F11).
2. `server/prisma/reconcile-aims-imports.ts` — one-off/repair script: null the
   stamp wherever the ledger no longer holds the assessment. Idempotent, prints a
   per-class report, no writes for consistent rows.
3. Import summary audit row per run (assessments, learners, skips, over-capacity).

---

## 7. Test matrix (strict)

| # | Scenario | Expected |
|---|---|---|
| 1 | Fresh import | columns created, `isAims + assessmentId` set, stamp set |
| 2 | Import again, no change | `savedCount 0`, no duplicate columns |
| 3 | Delete learner grade row, import | score restored |
| 4 | Remove last WW column, import | score restored (any free index) |
| 5 | Clear cell to 0, import | AIMS value restored |
| 6 | Teacher edits imported value, import | value not clobbered; drift flags it |
| 7 | QA already filled by teacher | QA untouched, not pending |
| 8 | More assessments than cap | capped, reported, not stamped |
| 9 | Term moved in AIMS | old item reconciled, new term importable |
| 10 | Finalized / archived / locked term | import refused, no partial writes |
| 11 | Two concurrent imports | single set of columns, no duplicates |

---

## 8. Decisions (approved 2026-12-11)

1. **Cleared cell** → treated as *not imported*; the next import restores the
   AIMS value. A genuine AIMS 0 simply re-imports as 0.
2. **Term move** → the stale ledger item is removed from the previous term and
   that term's stored weights are recomputed. QA term-moves remain a known
   limitation (rare; one QA per term).
3. **Over capacity** → import what fits, report the rest, never stamp the
   remainder so they stay importable after a column is freed.
4. **Removed column** → restored on the next import (in its previous slot when
   the cleared cell is still present).

## 9. Implementation status

| Phase | State | Where |
|---|---|---|
| 0 — caps + honest badge | done | `aimsImport.ts`, `ClassRecordHeroTools.tsx` |
| 1 — ledger-derived state | done | `lib/aimsLedgerState.ts`, `aimsImport.ts`, `GET /aims-scores` |
| 2 — hygiene | done | `clearScores` snapshots, `lastEditedByUserId`, term-move prune, counts |
| 3 — mutex + tests | done | import lock in `routes/grades-sub/aims.ts`, `aims-ledger-state.test.ts`, regression tests |

Invariant enforced: an AIMS assessment is imported for a learner iff their
ledger still holds it (`isAims + assessmentId` with a score, or
`qaSource=AIMS + qaAssessmentId`). `AimsScore.importedAt` is provenance only.

Verification:

- `pnpm run typecheck` ✓
- `pnpm run build` ✓
- `pnpm --prefix server run build` ✓
- `aims-ledger-state.test.ts` — 13 pure tests ✓
- DB-backed regression tests added to `aims-sync.test.ts`, not executed locally
  (the vitest guard requires a `*_test` `DATABASE_URL`).

Known limitations left on purpose: a QA that AIMS moves to another term is not
auto-pruned (rare; one term assessment per term), and a genuine AIMS 0 that the
teacher later clears stays "imported" because the baseline is also 0.

## 10. Out of scope


- Changing the AIMS API contract or write behaviour toward AIMS (read-only).
- Redesigning the ledger column model or raising the 5/3 caps.
- ECR Excel exchange — verified to preserve `isAims` and `assessmentId`
  (`lib/ecrImport.ts:117-118`).
