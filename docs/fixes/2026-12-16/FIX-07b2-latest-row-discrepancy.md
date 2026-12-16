# FIX-07b2 — Discrepancy only on the latest row per class

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-16 by the orchestrator session |
| Base | `1d933fc` (local, unpushed) + the audit docs on top |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | one lib + its tests; no schema, no UI, no route change |

## 0. Why

FIX-07b compares **every** stored change row to the *current* active ClassAssignment. Verified live:

- 36 rows stored, **12 flagged `TEACHER_MISMATCH`**;
- **all 12 are superseded** (a later row exists for the same `sectionId + subjectId`);
- the **latest** row per class matches the active assignment **19/19**;
- 0 genuine current mismatches.

The admin page renders any non-null discrepancy as a destructive badge → 12 false alarms on normal
history. Fix: only the **latest** row of a class can be a discrepancy; superseded rows are `null`.

## 1. Definition

- Scope key: `(schoolYearLabel, sectionId, subjectId)` for rows with a resolved section + subject.
- **Latest** = highest `atlasChangeId` (tie-break `changedAt`, then `id`).
- Latest row: `classifyAssignmentChangeDiscrepancy(...)` exactly as today (`TEACHER_MISMATCH`,
  `ACTIVE_AFTER_REMOVAL`, `NO_ACTIVE_CLASS`, or `null`).
- Every earlier resolved row of the same class: `discrepancy = null` (superseded — not an alarm).
- Rows with unresolved section/subject keep their `UNRESOLVED_*` value (never superseded).
- Active assignment snapshot = the current active `ClassAssignment` for `(sectionId, subjectId, schoolYearLabel)`.
  If several active rows exist for the pair, the existing query rule stays (do not invent a new one —
  reuse the exact lookup the current code uses for `activeAssignments`).

## 2. Implementation

1. Keep `classifyAssignmentChangeDiscrepancy` unchanged.
2. Add a recompute step in `server/src/lib/atlasAssignmentChanges.ts`:
   `recomputeClassDiscrepancies(schoolYearLabel: string): Promise<{ updated: number }>`
   - load all stored rows for the year ordered by `sectionId, subjectId, atlasChangeId asc`;
   - group resolved rows by `sectionId|subjectId`; for each group: classify only the last row
     against the active assignment; set `discrepancy` on the last row and `null` on the earlier rows;
   - update only rows whose `discrepancy` actually changes (one `updateMany` per value/group or
     per-row update; 36 rows is fine);
   - return the count of changed rows.
3. Call `recomputeClassDiscrepancies` at the end of `syncAtlasAssignmentChanges` (after the last page
   is committed and the cursor advanced). This also self-heals the existing 12 rows on the next sync.
   - Keep the per-row classification during page insert (or set null there) — the recompute is the
     authority after the page.
   - Do not change cursor, replay, gap, fail-soft, mapping, route, UI, or schema.
4. Do **not** change the Playwright fixture/spec — the badge still exists for genuine mismatches.

## 3. Tests

Extend `server/src/__tests__/atlas-assignment-changes.test.ts` (test DB):

1. **Chain:** 3 rows for one class (ids 1→teacher A, 2→teacher B, 3→teacher C, active = C):
   - after the sync/recompute: rows 1 and 2 have `discrepancy = null`; row 3 `null` (match).
2. **Genuine mismatch:** same chain but active = D → only row 3 is `TEACHER_MISMATCH`; rows 1–2 null.
3. **Self-heal:** start from the current failure shape (old rows flagged `TEACHER_MISMATCH`, latest
   matching) → recompute clears the old flags; only a genuine latest mismatch stays.
4. **Removal:** latest row `facultyId = null` with an active class → `ACTIVE_AFTER_REMOVAL` on the
   latest only.
5. **Unresolved untouched:** an unresolved row keeps `UNRESOLVED_*` after recompute.
6. Existing mapping / cursor / gap / replay tests stay green.

## 4. Allowed files

| File | Change |
|---|---|
| `server/src/lib/atlasAssignmentChanges.ts` | recompute + call at end of poll |
| `server/src/__tests__/atlas-assignment-changes.test.ts` | new cases |
| `docs/regression/2026-12-16/fix-07b2/*` | evidence |

Any other file = **STOP**.

## 5. Invariants

1. Still read-only: no ClassAssignment/Grade/Enrollment/Schedule/Cover writes.
2. Unresolved rows unchanged; superseded resolved rows become `null`.
3. Only the latest resolved row per class can hold a discrepancy.
4. No schema, no route, no UI, no Playwright fixture change.
5. No `.env`, no push.

## 6. Gates

```powershell
pnpm run typecheck
pnpm -C server run build
pnpm run lint
```

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm -C server test        # 0 failed; baseline 1336 passed / 77 skipped
```

Playwright: **N/A** — no UI change (the existing `admin-load-history` spec still passes).

## 7. PM2 + live proof

`pm2 restart server` → health 200 → wait for one sync → read-only DB probe:

- total rows 36 (or current feed total);
- `discrepancy` non-null count = **0** (or only genuine latest mismatches);
- latest row per class vs active: 19/19 match;
- `ClassAssignment` count unchanged (789 total / 128 active).

Save the counts in `docs/regression/2026-12-16/fix-07b2/notes.md`.

## 8. Output to paste back

```
FIX-07b2 REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
latest_only: chain / genuine mismatch / self-heal / removal / unresolved results
gates: typecheck / server_build / lint / server_suite
playwright: N/A reason
pm2: status / health / new error lines
live: total rows / non-null discrepancies / latest-match / ClassAssignment counts
unknowns:
notes:
```

## 9. Stop conditions

- Superseded rows still carry a discrepancy.
- A genuine latest mismatch is hidden.
- Any write to ownership/grades appears.
- Any gate red.
