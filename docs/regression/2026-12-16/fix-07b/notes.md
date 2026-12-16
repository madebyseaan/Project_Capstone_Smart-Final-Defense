# FIX-07b — notes (ATLAS teaching-load change history, read-only)

## Implementation summary

- Additive schema + hand-written migration `20261216120000_atlas_assignment_changes`
  (`AtlasAssignmentChange`, `AtlasAssignmentChangeCursor`); applied with `prisma migrate deploy`
  to `smart_db` and `smart_test_db`, then `prisma generate`.
- `server/src/lib/atlasAssignmentChanges.ts`:
  - resolves active scope like `atlasSync` (EnrollPro year id/label + ATLAS year id) when no
    overrides are passed;
  - per-`(schoolId, schoolYearId)` cursor upsert default `"0"`, `since=<cursor>&limit=200&order=asc`;
  - page loop capped at 20; reads `paging.holdBackSeconds` from the response (live: 150);
  - cursor advances only after the page is committed (`createMany({ skipDuplicates: true })`);
  - fetch errors are warned and never thrown; cursor stays at the last committed page;
  - gap check: first row id `> Number(cursor) + 1` writes an `ATLAS_LOAD_HISTORY` WARNING audit
    with `CURSOR_GAP` and both ids, then continues without resetting the cursor;
  - mapping: `sectionExternalId` (fallback `sectionId`) -> `Section.enrollproSectionId` +
    schoolYear label; `${subjectCode}${gradeDigit}` first, exact code only when missing;
    faculty via `/faculty` id -> employeeId -> `Teacher.employeeId`, externalId fallback, never
    by name; `facultyId: null` = removal; unresolved rows stored with `resolved=false` and
    `UNRESOLVED_*`;
  - discrepancy detection is read-only against active `ClassAssignment` (`findMany` / no writes):
    `TEACHER_MISMATCH`, `ACTIVE_AFTER_REMOVAL`, `NO_ACTIVE_CLASS`, or null; unknown
    reason/category stored verbatim;
  - audits: one WARNING summary per poll that fetched rows, plus one WARNING per discrepancy
    row on first insert only (replay does not duplicate audits);
  - returns `{ fetched, stored, duplicates, discrepancies, cursor, pages, gap, holdBackSeconds }`
    and logs `[AtlasLoadHistory] ...`.
- `syncCoordinator.ts`: fail-soft hook after the `runAtlasSync()` block; optional
  `UnifiedSyncResult.atlas.loadHistory`; skipped when ATLAS/EnrollPro offline or rollover blocked.
- Route `GET /api/admin/teaching-load/history` (`routes/admin-sub/loadHistory.ts`, registered next
  to `departure`): `ADMIN` + `REGISTRAR`, default active school year, default limit 50 (max 200),
  filters `schoolYear/sectionId/subjectCode/teacherId/reason/category/page/limit`, ordered
  `changedAt desc, atlasChangeId desc`, resolves section/subject/teacher names; unknown filters
  return an empty list.
- Admin page `/admin/load-history` (`LoadHistory.tsx`, route + nav item): read-only table with
  Changed at / Section / Subject / From -> To / Reason / Category / Discrepancy badge / Batch,
  filters (school year, section, teacher, reason), empty state, raw ATLAS ids shown when
  unresolved. Semantic tokens only; no mutating controls.

## Live dry run (smart_db, live ATLAS)

The dev server (`ts-node-dev --respawn`) picked up the new hook as soon as the module was added
and ran the first backfill at `2026-12-16T14:42:23Z`:

```text
[AtlasLoadHistory] schoolId=1 schoolYearId=5 schoolYear=2026-2027 pages=1 fetched=36 stored=36 duplicates=0 discrepancies=12 cursor=36 gap=false holdBackSeconds=150
```

Controlled live dry-run via `syncAtlasAssignmentChanges()` with before/after counts:

| Measure | Before | After |
|---|---:|---:|
| `ClassAssignment` total | 789 | 789 |
| `ClassAssignment` active | 128 | 128 |
| `AtlasAssignmentChange` | 36 | 36 |
| `AtlasAssignmentChangeCursor` | 1 | 1 |

- Controlled run summary: `{ pages:1, fetched:0, stored:0, duplicates:0, discrepancies:0, cursor:"36", gap:false, holdBackSeconds:150 }`
  (feed unchanged since backfill).
- Cursor row: `schoolId=1`, `schoolYearId=5`, `cursor="36"`,
  `lastChangeAt=2026-12-15T01:35:21.924Z`, `lastPolledAt=2026-12-16T14:50:37.507Z`.
- Live feed total: **36** rows (ids 1..36). The doc's 20-row figure was the 2026-12-12 probe
  snapshot; the feed has grown since (last change 2026-12-15).

### Discrepancy counts (live, stored 36 rows)

| Discrepancy | Count |
|---|---:|
| `null` (consistent with active assignment) | 24 |
| `TEACHER_MISMATCH` | 12 |
| `ACTIVE_AFTER_REMOVAL` | 0 |
| `NO_ACTIVE_CLASS` | 0 |
| `UNRESOLVED_*` | 0 |

- All 36 rows `resolved=true`.
- The plan's `MABINI / FIL7` `NO_ACTIVE_CLASS` no longer applies: `FIL7` for `MABINI` now has an
  active `ClassAssignment` (and row 20 matches it), so the history row is consistent.
- The 12 `TEACHER_MISMATCH` rows are historical feed entries whose teacher differs from the
  currently active owner (detection compares each stored row to today's active class, as
  specified). No reconciliation was performed.

### Read-only proof

- New module only reads `classAssignment` via `findMany`; no create/update/delete/upsert on
  `ClassAssignment`, `Grade`, `Enrollment`, `ScheduleEntry`, or `Cover`.
- Live `ClassAssignment` count unchanged before/after the controlled sync: 789 -> 789
  (active 128 -> 128).
- Tests assert the test-year `ClassAssignment` count is unchanged before/after the sync loop.

## Gates

- `pnpm run typecheck`: exit 0
- `pnpm -C server run build`: exit 0
- `pnpm run build`: exit 0
- `pnpm run lint`: exit 0 (0 errors; baseline warnings only)
- Full server suite on `smart_test_db`: 170 passed | 14 skipped (184 files);
  1336 passed | 77 skipped (1413 tests); 0 failed.
- Playwright `e2e/admin-load-history.spec.ts`: 1 passed (intercepted 3-row fixture; table,
  discrepancy badge, removal, batch key, no mutating buttons, no console/API problems).
- PM2: server restarted, health 200, `[AtlasLoadHistory]` summary line in logs, 0 new error lines.
