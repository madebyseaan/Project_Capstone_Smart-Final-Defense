# RUNBOOK — Real School-Year Rollover (2026-11-30)

| Field | Value |
|---|---|
| **Date** | 2026-11-29 (rehearsal) → 2026-11-30 (real run) |
| **Scope** | EnrollPro advances its active year → SMART archives 2023-2024 and activates 2024-2025 |
| **Proof** | `docs/PLAN_HARDCODED_FIXES_2026-11-29.md` §16, evidence `rollover-rehearsal-2026-11-29/` |
| **Related** | `ENROLLPRO_REMEDIAL_CONTRACT.md`, `docs/RUNBOOK_SUBJECT_CLASSIFICATION_DUAL_READ.md` |

> The rehearsal proved the code path on `smart_test_db` with data copied from
> `smart_db`. `smart_db` was read-only: every row count matches the frozen
> baseline and `Grade.max(updatedAt)` is unchanged. Timestamps on other tables
> moved when the server restarted for the post-run checks — the app's own sync
> touches them every ~5 minutes — so compare **row counts**, not `updatedAt`,
> unless the server is stopped.

---

## 1. What must be true before EnrollPro advances

The automatic archive runs inside `ensureSchoolYearFromEnrollPro()` the first
time EnrollPro announces a **new** active year. It refuses to archive when any
of these is true:

| Blocker | Source | Fix before the rollover |
|---|---|---|
| Unfinalized section (draft grades or missing promotion status) | `listUnfinalizedSections(yearLabel)` | Registrar → EOSY → finalize every section |
| Snapshot gap (FINALIZED grades without `EOSY_FINALIZE` snapshots) | `findSnapshotGapSections(yearLabel)` | Re-run EOSY finalize for the named sections |
| `CONDITIONALLY_PROMOTED` learner with a `PENDING` remedial row | `getRemedialRolloverBlock(yearLabel)` | Complete or reconcile the remedial rows |

Smart_db state on 2026-11-29 (verified read-only):

- 2023-2024: 12 sections, 61 enrollments (all with `promotionStatus`), 234 class
  assignments, 1,950 grades (all `FINALIZED`), 1,950 `EOSY_FINALIZE` snapshots.
- 0 remedial rows.
- Therefore the archive is expected to succeed on the first sync after EnrollPro
  advances. Do not "help" it.

### 1.1 Commands (read-only)

```powershell
# 1) The three archive blockers for the OUTGOING year (read-only; exit 0 = clear)
cd server
pnpm exec ts-node --transpile-only scripts/rollover-preflight.ts --year 2023-2024

# 2) Exactly one ACTIVE year, and which one
node -e "const {Client}=require('./node_modules/pg'); const u=new URL(require('fs').readFileSync('.env','utf8').match(/^DATABASE_URL=(.*)$/m)[1]); const c=new Client({connectionString:u.toString()}); c.connect().then(()=>c.query('SELECT label,status FROM \"SchoolYear\" ORDER BY label')).then(r=>{console.table(r.rows);return c.end()})"
```

`rollover-preflight.ts` prints the same three blockers `archiveYearInTx()`
enforces, plus section/enrollment/grade counts and the ACTIVE-year list. It
performs no writes. On 2026-11-29 it returned **CLEAR** for 2023-2024:

```
sections=12 enrollments=61 withPromotionStatus=61 assignments=234
grades=1950 finalized=1950 archived=0
unfinalizedSections=0 snapshotGaps=0 remedialBlock=no
```

If it prints any non-empty `unfinalized`/`gaps`/`remedial`, fix it and re-run
until all three are empty.

---

## 2. Exact step order for 2026-11-30

1. **Take a backup** (do not skip):
   ```powershell
   cd server
   pnpm run db:backup
   ```
   Confirm the file appears under `server/backups/`.
2. **Confirm the blockers are clear** with §1.1. Record the output.
3. **Record the baseline** (Grade count, `max(updatedAt)`, per-year counts):
   ```powershell
   node -e "const {Client}=require('./node_modules/pg'); const u=new URL(require('fs').readFileSync('.env','utf8').match(/^DATABASE_URL=(.*)$/m)[1]); const c=new Client({connectionString:u.toString()}); c.connect().then(()=>c.query('SELECT (SELECT count(*) FROM \"Grade\") AS grades,(SELECT max(\"updatedAt\") FROM \"Grade\") AS max_grade_update')).then(r=>{console.table(r.rows);return c.end()})"
   ```
4. **Wait for EnrollPro to advance.** SMART polls every 5 minutes. Do not edit
   `.env`, do not set `currentSchoolYear`, do not trigger the ATLAS sync by hand.
5. **Watch the first sync cycle** in the server log:
   ```powershell
   pm2 logs server --lines 200
   ```
   Expected, in order:
   - `[SchoolYearResolver] Created SchoolYear ... (externalId=..., label=2024-2025)`
   - `[Rollover] 2023-2024 fully finalized — archived cleanly. 2024-2025 activated.`
   - `[TeacherArchive] Queued N teacher archive(s) for 2023-2024.`
   - `[SyncCoordinator] ✔ Sync cycle #... complete ...`
6. **Verify the invariants** (§3). If any fails, go to §4 immediately.
7. **Post-rollover checks in the UI:**
   - Admin → School Years: 2023-2024 `ARCHIVED`, 2024-2025 `ACTIVE`.
   - Registrar → School Forms → 2023-2024: SF9/SF10 still render (historical
     queries must not depend on `isActive`).
   - Admin → System Health: database online, no classification errors.
   - Registrar → EOSY: the new year starts empty; do not finalize anything.

---

## 3. What to watch (and the pass condition)

| Signal | Pass condition |
|---|---|
| `SchoolYear` rows | 2023-2024 `ARCHIVED`, 2024-2025 `ACTIVE`, exactly one `ACTIVE` row |
| 2023-2024 dates | `startDate`/`endDate` unchanged (smart_db currently has both `NULL`; if non-null, compare) |
| `Grade` total | unchanged (3,030 on 2026-11-29) |
| Per-subject grade distribution | unchanged (24 subjects) |
| 2023-2024 grades | every row `isArchived = true`, `archivedReason` starts with `Rollover:` |
| 2023-2024 sections | all `status = COMPLETED`, `archivedAt` set |
| 2023-2024 class assignments | all `isActive = false`, `archivedAt` set |
| Locks | `YearGradeLock(2023-2024).isLocked = true`; `TermGradeLock` rows unchanged |
| Settings | `SystemSettings.schoolYearId` → 2024-2025; `currentSchoolYear = "2024-2025"` |
| Writes to 2023-2024 | grade edits return `ARCHIVED` (existing row) / `YEAR_LOCKED` (new row) |
| Audit log | entries `School Year Rollover: 2023-2024 → 2024-2025` |
| Teacher archives | `TeacherYearArchive` rows for 2023-2024 reach `COMPLETE` (42 expected) |

Read-only verification query:

```sql
SELECT s.label, s.status, s."archivedAt",
       (SELECT count(*) FROM "Grade" g JOIN "ClassAssignment" ca ON ca.id=g."classAssignmentId" WHERE ca."schoolYear"=s.label) AS grades,
       (SELECT count(*) FROM "Section" x WHERE x."schoolYear"=s.label AND x.status='COMPLETED') AS completed_sections,
       (SELECT count(*) FROM "ClassAssignment" ca WHERE ca."schoolYear"=s.label AND ca."isActive") AS active_assignments
FROM "SchoolYear" s ORDER BY s.label;
```

---

## 4. How to abort safely

### 4.1 Abort BEFORE the sync runs

```powershell
pm2 stop server     # EnrollPro keeps its own data; SMART simply stops polling
```

Inspect the blockers, fix them, then `pm2 start server`. No SMART data has
changed.

### 4.2 The sync refused (blocked) — recover

The resolver already reverted `SystemSettings` to 2023-2024 and unlocked it.
Signs in the log:

- `Rollover archive failed: N learner(s) still have pending remedial classes…`
- `Rollover blocked: 2023-2024 has N unfinalized section(s)…`
- `[SchoolYearResolver] Reverted active year (FK + label) to 2023-2024`

Then:

1. Fix the blocker (remedial / EOSY / snapshot gap).
2. **Check for a stray ACTIVE year.** A blocked run still creates the incoming
   `SchoolYear` row with `status = ACTIVE`. This is a real defect found by the
   rehearsal (see §5.1).
   ```sql
   SELECT label, status FROM "SchoolYear" ORDER BY label;
   ```
   If 2024-2025 is `ACTIVE` while 2023-2024 is also `ACTIVE`, verify 2024-2025
   has no sections/enrollments/assignments and delete it (or leave it; the next
   `ensureSchoolYearFromEnrollPro` reuses it by label/externalId). Then retry on
   the next sync.
3. Re-run §1.1 before the retry.

### 4.3 The archive already happened and must be undone

`archiveYearInTx` is one transaction and there is no un-archive endpoint.
Rollback is a restore, not a mode change:

1. `pm2 stop server`.
2. Restore the §2.1 backup into `smart_db` with your usual PostgreSQL restore
   tooling (there is no `db:restore` script in this repo; `psql` is not installed
   on this workstation). If the backup is a plain SQL dump, use `pg_restore` from
   the PostgreSQL 18 bin directory against a fresh `smart_db`.
3. Confirm `SystemSettings.schoolYearId` points to 2023-2024 and only one year
   is `ACTIVE`.
4. `pm2 start server`.

Do not hand-edit `Grade.isArchived`, `ClassAssignment.isActive`, or year statuses
to "undo" an archive; the five archive writes must move together.

---

## 5. Findings from the rehearsal that affect tomorrow

### 5.1 Blocked rollover leaves a stray ACTIVE year (defect, not fixed)

`ensureSchoolYearFromEnrollPro()` creates/updates the incoming year with
`status = "ACTIVE"` **before** `handleYearChangeRollover()` runs. When the
archive is refused, the settings revert to the outgoing year, but the new row
stays `ACTIVE`. The rehearsal observed two `ACTIVE` rows after the deliberate
remedial block.

Impact tomorrow: only if a blocker fires. **Clear all blockers first (§1).**
Then the archive commits and exactly one year remains `ACTIVE`.

### 5.2 The migration chain could not build an empty database (fixed 2026-11-30)

`prisma migrate deploy` failed at
`20260829120000_t2_t3_year_term_locks_promotion`:
`type "Term" does not exist`.

The cause was worse than one missing enum. The history was decorative:

- `20260511091431_init_consolidated` creates **14** tables; the schema has **34**.
  No migration ever creates `SchoolYear`, so the very next migration could not run.
- No migration creates the `Term` enum or renames `Grade.quarter`. That was done
  by `quarter_to_term.sql`, which sat next to the migrations but was never one.

The chain is now a single generated baseline, `0_init/`, produced from
`schema.prisma` with `prisma migrate diff --from-empty --to-schema`. Verified on a
throwaway database:

- empty DB + `prisma migrate deploy` → applies cleanly
- `prisma migrate diff --from-schema --to-config-datasource db` → empty (exact match)

**Existing databases need one metadata write before `migrate deploy` will work
again:**

```powershell
cd server
pnpm exec prisma migrate resolve --applied 0_init
```

`smart_db` has **not** been baselined yet. Do not run `migrate deploy` against it
until that command has been run — it would fail on the first `CREATE TYPE` and
roll back, leaving data untouched but the command red. Application startup never
runs migrations, so the running system is unaffected either way.

### 5.3 The live server rewrites `updatedAt` every sync cycle

EnrollPro/ATLAS syncs touch `User`, `Teacher`, `Student`, `Section`, `Subject`,
`Enrollment`, `SystemSettings` (`updatedAt`/`lastEnrollProSync`) every ~5
minutes even when nothing changes. Any anti-regression baseline must be taken
with `pm2 stop server`, or it will drift for reasons unrelated to the operator.

### 5.4 Rollover does not clone sections or assignments

`archiveYearInTx` archives; it never copies. The new year's sections,
assignments, and enrollments arrive from the EnrollPro sync. The rehearsal
asserted that the outgoing year's 12 sections and 234 assignments were preserved
and deactivated, with zero duplicate rows. Expect 2024-2025 to start with 0
sections until the sync populates it.

### 5.5 DUAL shadow mode is additive and read-only

`resolveEffectiveWeightsForClassAssignment()` now returns `shadow` in DUAL:
requested key, found key, profile weights, `missingProfile`, `mismatch`.
Official weights and grades are byte-identical to LEGACY (tested). A profile
from another school year is never borrowed; it is flagged instead. No writes,
no schema change. `SUBJECT_CLASSIFICATION_MODE` is still unset.
