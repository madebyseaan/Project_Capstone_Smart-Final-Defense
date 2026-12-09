# FIX-02 — Unassigned learners (sectionless terminal rows)

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-09 by the orchestrator session |
| Base | current `main` HEAD at session start (record it; do not assume) |
| Owner | workhorse session |
| Checker | orchestrator session — the workhorse does **not** self-approve |
| Approved decisions | D-A = placeholder section (Option B); D-B = hard-fail term writes (later fix) |

> The workhorse implements this document exactly. If something is not covered here, stop and
> report it instead of inventing a solution.

## 0. Priority order (non-negotiable)

1. **ANTI-REGRESSION** — first priority. No sectioned learner, grade, form, or count changes.
2. **Playwright checks if needed** — required here for Former Students (`e2e/alumni-records.spec.ts`).
3. **Gates** — typecheck, builds, lint, server suite, data check.
4. **PM2 log check** — restart, health, scan for new errors.
5. **NO GUESSING** — every claim cites `file:line`, an endpoint payload, a DB query, or a log line.
   Unknown means `UNKNOWN` + what is missing. Read-only subsystem APIs are allowed; writes are not.

## 1. Objective

A learner who leaves before EnrollPro sections them (`status = TRANSFERRED_OUT | DROPPED`,
`section = null`) must exist in SMART with a real enrollment, appear in Former Students, and
never create a section with a blank name.

Storage: one hidden placeholder section per school year + grade level, named `UNASSIGNED`,
flagged `isPlaceholder = true`, with no adviser and no class assignments.

## 2. Acceptance criteria

1. Live learner `202500000011` (LRN, Grade 8) has a **2026-2027 enrollment** with status
   `TRANSFERRED`, in the `UNASSIGNED` / `GRADE_8` section.
2. `Section` rows with a blank/whitespace name: still **0**.
3. Placeholder has `isPlaceholder = true`, `adviserId = null`, `enrollproSectionId = null`.
4. No placeholder appears in any section picker/list (8 sites in §7.7).
5. The placeholder survives `prune` (verify after two sync cycles).
6. Running the sync twice creates no duplicate student, section, or enrollment.
7. Sectioned learners are unchanged: 2026-2027 stays 122 enrolled + the 1 new terminal row = 123.
8. SF9/SF10 print `—` where they would print `UNASSIGNED`.

## 3. Non-goals

- Do **not** make `Enrollment.sectionId` nullable or touch `@@unique([studentId, sectionId, schoolYear])`.
- Do **not** change grade math, weights, locks, finalization, attendance, or term logic.
- Do **not** add a UI page. Former Students already reads enrollments.
- Do **not** write to EnrollPro, ATLAS, or AIMS.
- Do **not** refactor unrelated files.

## 4. Preconditions

- Working tree clean; record `git rev-parse HEAD`.
- Backup already exists: `server/backups/smart_db_2026-12-09T12-45-01.dump`.
- Baseline evidence: `docs/regression/2026-12-09/fix-02/before-counts.md` (re-read, never overwrite).
- Never edit `.env` or `.env.*`. Use an inline `DATABASE_URL` for tests only.
- Never run `prisma migrate reset`, `db push --force-reset`, or any destructive reset.
- Commit locally. **Do not push.** The checker pushes after verification.

## 5. Allowed files (exact)

| File | Allowed change |
|---|---|
| `server/prisma/schema.prisma` | add `isPlaceholder Boolean @default(false)` to `Section` only |
| `server/prisma/migrations/<ts>_section_placeholder/migration.sql` | the additive column |
| `server/src/lib/sync/placeholderSection.ts` | **new** helper |
| `server/src/lib/enrollproSync.ts` | sectionless routing |
| `server/src/lib/enrollproLifecycleStatus.ts` | authority precedence |
| `server/src/lib/prune.ts` | exclude placeholders from Phase C |
| `server/src/lib/sectionVisibility.ts` | **new** optional filter helper |
| `server/src/lib/sf10.ts`, `server/src/lib/sf9Composer.ts` | placeholder renders `—` |
| `server/src/routes/admin-sub/classAssignments.ts` | add `isPlaceholder: false` |
| `server/src/routes/grades-sub/dashboard.ts` | add `isPlaceholder: false` |
| `server/src/routes/registrar/eosy.ts` | add `isPlaceholder: false` |
| `server/src/routes/registrar/exports.ts` | add `isPlaceholder: false` |
| `server/src/routes/registrar/forms.ts` | add `isPlaceholder: false` |
| `server/src/routes/registrar/main.ts` | add `isPlaceholder: false` (3 sites; leave the distinct-years query) |
| `server/src/__tests__/enrollpro-placeholder-section.test.ts` | **new** |
| `server/src/__tests__/enrollpro-lifecycle-status.test.ts` | extend |
| `server/src/__tests__/prune-placeholder.test.ts` | **new** |
| `docs/regression/2026-12-09/fix-02/*` | evidence |

Any other file = **STOP** and report.

## 6. Invariants — must never

1. Create a `Section` whose trimmed name is empty.
2. Change `Enrollment.sectionId` nullability or any unique key.
3. Set a terminal learner's enrollment to `ENROLLED`.
4. Show or act on a placeholder in a picker, roster, EOSY list, form list, or export.
5. Delete the placeholder in `prune` (a cascade would delete the enrollment).
6. Change `schoolYear` scoping or add `isActive`/`isArchived` filters to historical queries.
7. Add any schema change other than `Section.isPlaceholder`.
8. Write to an external system, edit `.env`, push, or force-anything.

## 7. Steps

### 7.1 Schema + migration

```powershell
cd server
pnpm exec prisma migrate dev --name section_placeholder --create-only
# inspect the generated migration.sql — it must be exactly one additive column
pnpm exec prisma migrate deploy
pnpm exec prisma generate
```

If Prisma reports drift or asks to reset: **STOP**, paste the output, do nothing else.

Apply the same migration to the test DB:

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$testUrl = $u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1'
$env:DATABASE_URL = $testUrl
pnpm -C server exec prisma migrate deploy
```

### 7.2 Placeholder helper

`server/src/lib/sync/placeholderSection.ts`:

- `export const PLACEHOLDER_SECTION_NAME = "UNASSIGNED";`
- `export async function getPlaceholderSection(schoolYear: string, gradeLevel: GradeLevel): Promise<string>`
  upserts on `name_gradeLevel_schoolYear`, forces `isPlaceholder: true`, returns the id.
- No adviser, no `enrollproSectionId`, no class assignments.

### 7.3 Sectionless routing in `enrollproSync.ts`

Replace `resolveSectionlessLearnerAction(sectionName)` with
`resolveSectionlessLearnerAction(status, sectionName)` returning:

| Input | Result |
|---|---|
| non-empty section name | `'section'` |
| empty section + terminal (`TRANSFERRED`/`DROPPED`/`GRADUATED`) | `'placeholder'` |
| empty section + non-terminal | `'hold'` |

- `'placeholder'` → `resolvedSectionId = await getPlaceholderSection(...)`, then continue through the
  normal student create/update path and the enrollment upsert.
- `'hold'` → current behavior (warn + count + skip).
- Keep a defense-in-depth guard that refuses a blank section name before any upsert.

### 7.4 Lifecycle authority (`enrollproLifecycleStatus.ts`)

Authoritative order: `status`, `enrollmentStatus`, `eosyStatus`.
`learnerStatus` / `learner.learnerStatus` is consulted **only** when the authoritative fields are
empty or report `ARCHIVED`. A terminal value in `learnerStatus` must never override an active
`status`. Keep `TRANSFERRING_OUT` → `TRANSFERRED`.

### 7.5 Prune guard (`prune.ts`)

Phase C must select `where: { schoolYear: activeYearLabel, isPlaceholder: false }`.
The placeholder must never enter `staleSections`, the circuit-breaker count, or a delete.

### 7.6 Form display

Where SF9/SF10 print the learner's section name, render `—` for a placeholder. If a composer does
not print the section, report `N/A` for it instead of changing it.

### 7.7 Section list filters

Add `isPlaceholder: false` to the where clause at each site (find by `prisma.section.findMany`):

- `server/src/routes/admin-sub/classAssignments.ts` (~171)
- `server/src/routes/grades-sub/dashboard.ts` (~186)
- `server/src/routes/registrar/eosy.ts` (~88)
- `server/src/routes/registrar/exports.ts` (~581)
- `server/src/routes/registrar/forms.ts` (~258)
- `server/src/routes/registrar/main.ts` (~119, ~818, ~2253)
- Leave `main.ts` distinct-school-years (~675) and `integration.ts` (~645) unchanged.

## 8. Tests

| File | Cases |
|---|---|
| `enrollpro-placeholder-section.test.ts` | create twice → 1 row/same id; sectionless TRANSFERRED → placeholder enrollment; sectionless DROPPED → placeholder enrollment; sectionless ENROLLED → held; second run → no duplicate |
| `enrollpro-lifecycle-status.test.ts` | OFFICIALLY_ENROLLED + stale learnerStatus TRANSFERRED_OUT → ENROLLED; ARCHIVED + learnerStatus TRANSFERRED_OUT → TRANSFERRED; TRANSFERRING_OUT → TRANSFERRED; eosyStatus TRANSFERRED_OUT + ARCHIVED → TRANSFERRED |
| `prune-placeholder.test.ts` | placeholder in the active year with a terminal enrollment is never stale; a real orphan section still is |

Integration tests use `smart_test_db` and a unique LRN/SY prefix; clean up in `afterAll`.

## 9. Gates

```powershell
pnpm run typecheck
pnpm -C server run build
pnpm run build
pnpm run lint
```

Pass: typecheck 0 · both builds 0 · lint **0 errors** (warnings must not exceed the 1411 baseline).

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$testUrl = $u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1'
$env:DATABASE_URL = $testUrl
pnpm -C server test
pnpm -C server run data:check
```

Pass: server suite 0 failed · `data:check` OK. Never point tests at `smart_db`.

Playwright (dev stack must be up):

```powershell
pnpm exec playwright test e2e/alumni-records.spec.ts
```

If the stack is down, report `UNKNOWN` with the reason. Do not claim a pass.

## 10. PM2 + live verification

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 250 --nostream
```

Expected:

- `server` online, restart count grows by exactly 1, `/api/health` = 200.
- No `Held learner 202500000011` line after the fix; one line showing the placeholder assignment.
- No new `ERROR` / `Unhandled` / `PrismaClient` lines.
- After two sync cycles, the DB checks are unchanged (no duplicates, placeholder still present).

Live DB checks (read-only): placeholder count = 1; learner `202500000011` has a 2026-2027
`TRANSFERRED` enrollment in `UNASSIGNED`; 2026-2027 totals = 123; blank sections = 0.

## 11. Evidence

Write to `docs/regression/2026-12-09/fix-02/`:

- `after-counts.md` — the same measures as `before-counts.md`
- `gates.txt` — commands + last lines of each gate
- `pm2-server.log` — the 250-line capture
- `playwright.txt`
- `rollback.md` — the exact commands below

## 12. Rollback

Code: `git revert <head_sha>`.
Schema (only if it must be undone):

```sql
DELETE FROM "Enrollment" WHERE "sectionId" IN (SELECT id FROM "Section" WHERE "isPlaceholder" = true);
DELETE FROM "Section" WHERE "isPlaceholder" = true;
ALTER TABLE "Section" DROP COLUMN "isPlaceholder";
```

## 13. Output to paste back (required)

```
FIX-02 REPORT
base_sha:
head_sha:
branch:
allowed_files_only: yes/no  (list any violation)
files_changed:
migration: name / SQL summary / applied_to
gates: typecheck / server_build / root_build / lint / server_suite / data_check
playwright: spec / result
pm2: status / health / restarts / new error lines
live_db: placeholder_count / learner_enrollment / totals / blank_sections / second_cycle
regression: sectioned_rows_unchanged / former_students / hidden_from_lists / prune_survived
unknowns:
notes:
```

## 14. Stop conditions

Stop and report immediately if:

- Prisma reports drift or asks to reset.
- Any gate is red and not fixed within 15 minutes.
- A placeholder appears in a picker, roster, EOSY, form, or export.
- `prune` deletes the placeholder.
- A sectioned learner, grade, or count changes unexpectedly.
- A file outside §5 needs changes.
- A claim cannot be backed by `file:line`, an endpoint payload, a DB row, or a log line.
