# FIX-07b — ATLAS teaching-load change history (read-only)

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-16 by the orchestrator session |
| Base | current `main` HEAD (must include FIX-07a2) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Plan | `docs/fixes/2026-12-12/ATLAS_LOAD_HISTORY_PLAN.md` |
| Contract | `docs/handoffs/2026-12-12/SMART-NOTE-LOAD-HISTORY-01.md` |

> **Read-only history.** The effective load stays the ownership authority. This pass stores and
> explains ATLAS ownership changes; it **never** creates, updates, or deletes a ClassAssignment,
> Grade, Enrollment, ScheduleEntry, or Cover. Approved decisions: persisted tables, backfill from
> id 0, admin history page, no reconciliation.

## 0. Priority order

1. **ANTI-REGRESSION** — zero ownership/grade/form writes; the sync still succeeds when ATLAS is down; existing effective-load behavior unchanged.
2. **Playwright** — read-only admin history spec with an intercepted payload.
3. **Gates** — full server suite **0 failed**.
4. **PM2** — restart, health, logs.
5. **NO GUESSING** — mapping traps §4 and the live probes in the plan are facts; unresolved rows are stored as unresolved, never dropped or guessed.

## 1. Facts already verified (do not re-derive)

- Endpoint: `GET /api/v1/faculty-assignments/assignment-changes?schoolId=<id>&schoolYearId=<id>&limit=200&order=asc[&since=<cursor>]` via the existing `atlasGet` helper (`server/src/lib/sync/httpClient.ts:285`).
- Response: `{ source:{schoolId,schoolYearId,contractVersion:3}, rows, nextCursor, paging:{cursorField:"id",dedupeBy:"id",holdBackSeconds:150} }`. `order=asc` only (lowercase); `since` is **exclusive** (since=19 returns id 20); `nextCursor:null` at the end.
- Live: 20 rows (ids 1..20, 2026-12-09..12-11), 15 unique classes, all `MANUAL`.
- **Mapping traps:**
  - `sectionExternalId` → `Section.enrollproSectionId` + `schoolYearLabel` (row 73 → TULIP). `sectionId` is the same EP id in the sample; the `AtlasCrosswalk` SECTION ids are 3559+ and must NOT be used.
  - ATLAS `subjectCode` is the **base** code (`AP`, `FIL`, `SCI_BIO`); SMART classes use grade-suffixed codes (`AP9`, `FIL8`, `SCI_BIO8`). Resolve `${subjectCode}${gradeDigit(section.gradeLevel)}` first; the SUBJECT crosswalk points at base subjects and must only be a last resort.
  - `facultyId` is the ATLAS faculty id; resolve via `/faculty` `id`→`employeeId`→`Teacher.employeeId` (same as `AtlasFacultyIndex.byAtlasId` / `byExternalId`), never by name. `facultyId: null` = removed (no teacher).
- Live consistency: 14/15 latest classes match the active assignment; 1 (`MABINI`/`FIL7`) has **no active class** → that row must be stored as a discrepancy, not acted on.

## 2. Schema (additive; hand-written migration + `migrate deploy`)

```prisma
model AtlasAssignmentChange {
  id                 String   @id @default(cuid())
  schoolId           Int
  schoolYearId       Int
  atlasChangeId      Int
  schoolYearLabel    String
  subjectCode        String
  subjectId          String?
  sectionExternalId  Int?
  sectionId          String?
  previousFacultyId  String?
  facultyId          String?
  previousAtlasId    Int?
  facultyAtlasId     Int?
  reason             String
  category           String
  changedAt          DateTime
  changedBy          String?
  changedByName      String?
  batchKey           String?
  resolved           Boolean  @default(false)
  discrepancy        String?
  createdAt          DateTime @default(now())

  @@unique([schoolId, schoolYearId, atlasChangeId])
  @@index([schoolYearLabel, changedAt])
  @@index([sectionId])
  @@index([facultyId])
}

model AtlasAssignmentChangeCursor {
  id            String    @id @default(cuid())
  schoolId      Int
  schoolYearId  Int
  cursor        String    @default("0")
  lastChangeAt  DateTime?
  lastPolledAt  DateTime?
  createdAt     DateTime  @default(now())
  updatedAt     DateTime  @updatedAt

  @@unique([schoolId, schoolYearId])
}
```

Write `migration.sql` by hand (two CREATE TABLE + indexes); `migrate dev` will offer a reset because
of pre-existing history drift. Apply with `migrate deploy` to `smart_db` and `smart_test_db`, then
`prisma generate`. Record before/after row counts for both tables (0 → N).

## 3. Sync pass (`server/src/lib/atlasAssignmentChanges.ts`)

- `syncAtlasAssignmentChanges(opts?: { schoolId?, schoolYearId?, schoolYearLabel? })`.
- Resolve the active school year the same way `atlasSync` does (EnrollPro year id, ATLAS year id,
  school label). Load/upsert the cursor row for `(schoolId, schoolYearId)`; start at its `cursor`.
- Loop (max 20 pages): `atlasGet('/faculty-assignments/assignment-changes?...&since=<cursor>&limit=200&order=asc')`.
  - On fetch error: log warning, leave cursor at the last committed page, return partial summary; never throw into the sync.
  - Read `paging.holdBackSeconds` from the response (store the value in `lastPolledAt`/summary; do not hard-code 150).
  - **Gap check:** if the first row id of a page is `> Number(cursor) + 1`, write an AuditLog warning `CURSOR_GAP` (include both ids) and continue (never auto-reset the cursor).
  - Map rows (§4), `createMany({ skipDuplicates: true })` (or per-row upsert) on `(schoolId,schoolYearId,atlasChangeId)`.
  - After the page is committed, update cursor to `nextCursor ?? lastRow.id` and `lastPolledAt`/`lastChangeAt`.
  - Stop when `nextCursor` is null/empty.
- **Discrepancy detection** for resolved rows: find the active `ClassAssignment` for
  `(sectionId, subjectId, schoolYear)` (no writes):
  - feed `facultyId` == active.teacherId → `discrepancy: null`
  - feed `facultyId` != active.teacherId → `TEACHER_MISMATCH`
  - feed `facultyId` null and active exists → `ACTIVE_AFTER_REMOVAL`
  - feed `facultyId` non-null and no active class → `NO_ACTIVE_CLASS`
  - mapping failed → `UNRESOLVED_SECTION` / `UNRESOLVED_SUBJECT` / `UNRESOLVED_TEACHER`, `resolved=false`
- Audits: one `AuditLog` (SYSTEM actor `Atlas Load History`, WARNING) per `batchKey` summarizing
  rows in the page with that key? Simpler: one per poll summary (page range, stored count,
  discrepancy count) + one per discrepancy row (dedupe by `atlasChangeId` — only on first insert).
  Do not audit on replay of an already-stored row.
- Return summary `{ fetched, stored, duplicates, discrepancies, cursor, pages, gap }` and log
  `[AtlasLoadHistory] ...`.
- **Hook:** call it from `syncCoordinator.ts` after the `runAtlasSync()` block (around line 456),
  inside its own try/catch, fail-soft. Add optional `loadHistory` to `UnifiedSyncResult.atlas`
  only if it does not break existing consumers (additive).
- Backfill: cursor starts `"0"` → 20 rows on the first run.

## 4. Mapping rules (exact)

1. **Section:** `sectionExternalId` → `prisma.section.findFirst({ where: { enrollproSectionId, schoolYear: schoolYearLabel } })`; fallback: `sectionId` as the EP id; else `UNRESOLVED_SECTION`.
2. **Subject:** `subjectCode.toUpperCase() + gradeDigit(section.gradeLevel)` (e.g. AP + GRADE_9 → `AP9`) → `prisma.subject.findUnique({ where: { code } })`; if missing, try exact `subjectCode`; if still missing, `UNRESOLVED_SUBJECT`. Never fall back to the base subject when a grade-suffixed one exists.
3. **Teachers:** build `byAtlasId` / `byExternalId` from the faculty feed the sync already fetches (or reuse `AtlasFacultyIndex` helpers). `facultyId` → byAtlasId; fallback `facultyExternalId` → byExternalId; `null` stays `null` for `facultyId` (removal) and for `previousFacultyId` (new assignment). Never match by name.
4. Store both raw ATLAS ids (`facultyAtlasId`, `previousAtlasId`) and resolved SMART ids; `resolved` = section + subject + (facultyId null OR teacher resolved).
5. Unknown `reason`/`category` strings are stored exactly as sent.

## 5. Read API + admin UI (read-only)

- New route file `server/src/routes/admin-sub/loadHistory.ts` (registered in `routes/admin.ts` next to `departure`):
  `GET /api/admin/teaching-load/history?schoolYear=&sectionId=&subjectCode=&teacherId=&reason=&category=&page=&limit=`
  - `authenticateToken` + `authorizeRoles("ADMIN", "REGISTRAR")`; default school year = active; default limit 50 (max 200); order `changedAt desc, atlasChangeId desc`.
  - Returns `{ rows, total, page, limit }`; each row includes the subject/section/teacher names (resolve relations/ids) + `reason`, `category`, `changedAt`, `changedByName`, `batchKey`, `discrepancy`, `resolved`.
  - Filters validate lightly; unknown filters → empty list, not 500.
- Frontend:
  - `src/pages/admin/LoadHistory.tsx` (+ route in `src/App.tsx` `/admin/load-history`, nav item in `src/layouts/AdminLayout.tsx`).
  - A table with columns: Changed at · Section · Subject · From → To · Reason · Category · Discrepancy badge · Batch. Filters: school year, section, teacher, reason. Empty state when no rows.
  - Semantic tokens only (no raw palette). Read-only — no buttons that modify anything.
  - `src/lib/api.ts`: `adminApi.getTeachingLoadHistory(params)` + types.
  - If a section/teacher id is unresolved, show the raw ATLAS id as text, not "undefined".

## 6. Tests

- **Unit** (`atlas-assignment-changes.test.ts`):
  - `since`/`nextCursor` loop with mocked fetch: page 1 (nextCursor "2"), page 2 (null) → stored 2, cursor advanced; replay same pages → `duplicates`, no new rows.
  - mapping matrix: base+grade (`AP`+G9→`AP9`); exact fallback; unresolved subject/section/teacher; removed (`facultyId:null`) → `resolved` true, teacher null.
  - discrepancy matrix: match / `TEACHER_MISMATCH` / `ACTIVE_AFTER_REMOVAL` / `NO_ACTIVE_CLASS` / unresolved.
  - gap: first row id > cursor+1 → warning + still processed.
  - fetch error: cursor unchanged, no throw.
- **DB integration** (test DB): two pages insert; unique replay; cursor row update; one audit per discrepancy (first insert only).
- **Route test**: admin token → 200 with filters; teacher → 403; unknown filter → empty.
- **Live dry run** (evidence): run `syncAtlasAssignmentChanges` against live ATLAS on `smart_db` → expect **20 rows stored**; report `discrepancies` (at least the MABINI/FIL7 `NO_ACTIVE_CLASS` if still true); **assert ClassAssignment count unchanged before/after** (read-only proof).
- **Playwright** `e2e/admin-load-history.spec.ts` (read-only): login admin, open `/admin/load-history`, intercept `**/api/admin/teaching-load/history**` with a 3-row fixture (one discrepancy, one removal), assert the table renders and the badge shows; no console/API problems. No writes.
- Confirm **zero** modifications to `ClassAssignment` in the whole test run (no writes in the new module).

## 7. Allowed files

| File | Change |
|---|---|
| `server/prisma/schema.prisma`, `server/prisma/migrations/<ts>_atlas_assignment_changes/migration.sql` | 2 additive tables |
| `server/src/lib/atlasAssignmentChanges.ts` | **new** sync/mapping lib |
| `server/src/lib/syncCoordinator.ts` | fail-soft hook after `runAtlasSync` + optional summary field |
| `server/src/routes/admin.ts`, `server/src/routes/admin-sub/loadHistory.ts` | route registration + read API |
| `src/App.tsx`, `src/layouts/AdminLayout.tsx`, `src/pages/admin/LoadHistory.tsx`, `src/lib/api.ts` | page + nav + client |
| `server/src/__tests__/atlas-assignment-changes.test.ts`, `server/src/__tests__/atlas-load-history-route.test.ts` | **new** |
| `e2e/admin-load-history.spec.ts` | **new**, read-only |
| `docs/regression/2026-12-16/fix-07b/*` | evidence |

Any other file = **STOP** (do not touch `auth.ts`, `ecosystem.config.cjs`, `atlasSync.ts`, or any ownership/grade code).

## 8. Invariants

1. **Read-only:** no `classAssignment.create/update/delete`, no grade/enrollment/schedule/cover writes anywhere in the new code.
2. ATLAS error/timeout never fails the sync; cursor stays at the last committed page.
3. `atlasChangeId` is unique per `(schoolId, schoolYearId)`; replay is idempotent.
4. Cursor is per `(schoolId, schoolYearId)`; never reused across years.
5. Subject mapping uses grade-suffixed class subject; never the base subject when a suffixed one exists.
6. `facultyId: null` is a removal, never a guess.
7. No `DEV_LOGIN_BYPASS`, no schema change beyond the two tables, no `.env` edit, no push.

## 9. Gates

```powershell
pnpm run typecheck
pnpm -C server run build
pnpm run build
pnpm run lint
```

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm -C server test        # 0 failed; baseline current main
```

```powershell
pnpm exec playwright test e2e/admin-load-history.spec.ts
```

## 10. PM2 + live

`pm2 restart server`, health 200, 200 log lines with no new errors, `[AtlasLoadHistory]` summary
line, live DB row count = 20 (or current feed total), ClassAssignment count unchanged. Save as
`pm2-status.txt`.

## 11. Evidence

`docs/regression/2026-12-16/fix-07b/`: `migration.sql`, `before-counts.md`, `after-counts.md`,
`gates.txt`, `server-suite.txt`, `playwright.txt`, `pm2-status.txt`, `notes.md` (live dry-run
counts + discrepancies + read-only proof).

## 12. Rollback

`git revert <sha>` (code). Schema:

```sql
DROP TABLE "AtlasAssignmentChange";
DROP TABLE "AtlasAssignmentChangeCursor";
```

## 13. Output to paste back

```
FIX-07b REPORT
base_sha:
head_sha(s):
files_changed:
allowed_files_only: yes/no
migration: name / applied_to / before-after counts
restore/cursor: since loop / dedupe / gap / fetch-error behavior
mapping: base+grade matrix result / unresolved
discrepancies: counts by type (live)
live: rows stored / feed total / ClassAssignment count before-after
gates: typecheck / server_build / root_build / lint / server_suite
playwright: spec / result
pm2: status / health / new error lines
unknowns:
notes:
```

## 14. Stop conditions

- Any write to ClassAssignment/Grade/Enrollment/Schedule/Cover.
- ATLAS failure breaks the sync cycle or advances the cursor past uncommitted rows.
- A base subject is used for a grade-suffixed class.
- Duplicate rows on replay.
- A schema change beyond the two tables, or a reset (`migrate reset`).
- Any gate red.
