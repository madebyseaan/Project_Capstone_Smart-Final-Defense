# REPORT — Teacher cover visibility (Phase 1A), 2026-11-30

| Field | Value |
|---|---|
| Branch | `feat/teacher-cover-visibility` |
| Tested HEAD | `adb2720` (this report is the only later commit) |
| Base | `af0eb15` (plan + autonomous brief) |
| Workspace | isolated worktree `C:\Users\Sean\AppData\Local\Temp\opencode\cover-wt-2026-11-30` |
| Sandbox DB | `smart_test_db` only |
| Live DB | `smart_db` — SELECT only |

## Commits

| SHA | Task | Subject |
|---|---|---|
| `e6085a2` | preflight | chore(atlas): allow the deliberate require in the cover probe |
| `ef088f0` | T1 | feat(atlas): tolerant coveredBy adapter and cover columns |
| `a1aec7b` | T2 | feat(atlas): apply coveredBy during the effective-load sync |
| `1d9ace4` | T3 | feat(api): expose cover on class list and class record |
| `f16f770` | T4 | feat(teacher): show temporary cover to the owner and admin |
| `adb2720` | T6 | chore(sim): add a cover fixture beside the reassignment one |

T5 is intentionally absent (see "Phase 1B" below).

## Files changed

New:
- `server/src/lib/atlasCover.ts` — `parseCoveredBy` / `readCoveredBy`, `applyAtlasCovers`, `toCoverPayload`.
- `server/prisma/migrations/20261130140000_class_assignment_cover/migration.sql`
- `server/src/__tests__/atlas-cover-adapter.test.ts` (G1)
- `server/src/__tests__/atlas-cover-sync.test.ts` (G3)
- `server/src/__tests__/atlas-cover-api.test.ts` (G4)
- `src/components/CoverStatus.tsx`

Modified:
- `server/prisma/schema.prisma` — five nullable `ClassAssignment` columns + `coverTeacher` relation/index.
- `server/src/schemas/atlas.ts` — keeps `coveredBy` (unknown) and `role` (pass-through) instead of stripping them.
- `server/src/lib/sync/httpClient.ts` — effective-assignment type carries the two raw fields.
- `server/src/lib/atlasSync.ts` — cover applied after ownership upserts, once per sync.
- `server/src/routes/grades-sub/classes.ts`, `server/src/routes/admin-sub/classAssignments.ts` — additive `cover`.
- `src/lib/api.ts`, `src/pages/teacher/hooks/useClassRecord.ts` — types.
- `src/pages/teacher/ClassRecordsList.tsx`, `src/pages/teacher/ClassRecordView.tsx`, `src/pages/teacher/components/MobileClassRecordsView.tsx`, `src/pages/admin/ClassAssignments.tsx` — Phase 1A UI.
- `server/scripts/simulate-teacher-handoff.ts` — cover fixture + sandbox admin, reassignment scenario unchanged.
- `server/scripts/probe-atlas-cover.ts` — inline lint suppression only.

## Tests added

| File | Tests | Covers |
|---|---|---|
| `atlas-cover-adapter.test.ts` | 11 | null/undefined, `{}`, full object, alias sets, numeric-string id, name-only rejection, bad dates, extra keys, log-once, hostile input never throws |
| `atlas-cover-sync.test.ts` | 9 | apply, idempotent `updatedAt`, log line, date change, malformed keeps previous, unknown faculty keeps previous, null clears, idempotent clear, never archives/deletes grades/touches locks |
| `atlas-cover-api.test.ts` | 3 | class list `cover` + legacy `null`, class record `cover` + legacy `null`, no key removal |

23 new tests. Full suite: **874 passed / 77 skipped** (baseline 851/77 + 23). Lint: **0 errors**.

## Gate results

### G0 — Preflight: PASS (with one recorded correction)

- Branch created at `af0eb15` in a clean worktree. The primary checkout had another
  session's uncommitted `enrollproPublish` work, so the run was isolated instead of
  stashing or committing it.
- First full verify on `smart_test_db` = 845 passed / 83 skipped, one suite
  (`grading-profiles-admin`) failing on a unique key: stale `GradingProfile` rows for
  `2026-2027` left by an earlier interrupted test run. The three stale rows were
  removed from the test DB; the suite then passed.
- The repo shipped with one pre-existing lint **error** (`require()` in
  `server/scripts/probe-atlas-cover.ts`, a file from this plan's evidence tooling),
  so "0 lint errors" was not reachable at baseline. Fixed in `e6085a2` (inline
  suppression with the reason). This is the only non-feature preflight change.
- After that: **851 passed / 77 skipped / 0 lint errors**, matching the plan baseline.
- `smart_db` snapshot with PM2 `server` stopped: 34 base tables (the plan's "17" was
  stale), 3,030 grades, 91 enrollments, 24 sections, 346 class assignments,
  61 students, 45 teachers. `/api/health` was 200 before the stop and again at G6.

### G1 — Adapter: PASS

`parseCoveredBy` is total: every input returns `null` or a `CoverInput`, including a
Proxy whose `get`/`ownKeys` throw. Unrecognised non-null objects log
`[AtlasCover] unrecognised coveredBy keys: …` exactly once per process (tested) and
are flagged so the sync keeps the previous cover. Names are never used for resolution.

### G2 — Schema/migration: PASS

- Migration written and applied to `smart_test_db` only.
- `prisma migrate diff --from-schema prisma/schema.prisma --to-config-datasource --exit-code`
  → `No difference detected`, exit 0.
- `smart_db` was never migrated (`_prisma_migrations` untouched, no cover columns).
- Note: `migrate deploy` is not usable against the sandbox because `smart_test_db`
  was provisioned by `db push` and has no `_prisma_migrations` table. The migration
  file was applied statement-by-statement by a tool that refuses non-`_test` targets.

### G3 — Sync: PASS

Cover is read only from the effective feed. Idempotency is proven on `updatedAt` and
`coverSyncedAt`. Malformed and unknown-faculty objects keep the previous cover. `null`
clears all five columns in one update. The assignment stays active, `teacherId` never
moves, grades are untouched, and lock counts are unchanged. One
`[AtlasCover] covers=1 cleared=0` line per apply (apply runs once per POPULATED sync).

### G4 — API: PASS

`GET /api/grades/my-classes` and `GET /api/grades/class-record/:id` add
`cover: { teacherName, from, until } | null`; the admin list adds the same object.
Legacy rows assert `cover === null` and the pre-existing key set is still present.

### G5 — UI + Playwright: PASS

Sandbox: server `:5004` (`DATABASE_URL=smart_test_db`, EnrollPro/ATLAS at a dead port),
client `:5174`. Fixture: `server/scripts/simulate-teacher-handoff.ts` (cover class
`SIM-ROSE-COVER` for Roberto Alcantara covered by Maria Santos; reassigned class for
Maria with `ATLAS_REASSIGNED`).

| Check | Result |
|---|---|
| Owner `/teacher/classes` | `ON LEAVE` + `Covered by Maria Santos · until 15 Dec` |
| Owner `/teacher/records/:id` | `role=status` banner: "You are on leave. Maria Santos is covering this class until 15 Dec." |
| Admin `/admin/assignments` | Cover cell renders `Maria Santos · until 15 Dec` |
| Substitute | No cover badge/banner (Phase 1B unobserved); reassignment still says "inherited" |
| Dark mode | Badge 18.49:1, badge line 19.04:1 (≥ 4.5:1) |
| 1366×900 | `scrollWidth === clientWidth` on every page |
| 375×667 | `scrollWidth === clientWidth`; 0 tap targets under 44px |
| Console | 0 JS errors / pageerrors on every page |

Before/after are byte-identical outside the cover elements. "Before" was captured on
the same stack with the five cover columns cleared — equivalent to `main`, which has
no cover UI code at all.

Environmental noise (identical before and after, not caused by this change):
`POST /api/advisory/sync` → 400, `POST /api/integration/media/photo-urls` → 502
(EnrollPro intentionally offline), and aborted SSE reconnects. These are network
responses, not JS errors; they are listed in `g5-results*.json`.

### G6 — Anti-regression: PASS

- `pnpm run verify` → 874 passed / 77 skipped, 0 lint errors, both builds green.
- No new dependency (`package.json`, `pnpm-lock.yaml` untouched).
- Banned-pattern scan over added UI lines: 0 hits (raw palette, inline color,
  `font-black`/`font-light`, `space-y-8`).
- `smart_db` before G6 restart: **identical** on all 34 tables.
- PM2 `server` restarted (health 200); 3 new stderr lines, all pre-existing
  CONFIG/AtlasClassification warnings, 0 error-level entries.
- Post-restart the live server did its normal job: `RefreshToken` 169 → 170 and
  `SyncHistory` 1078 → 1080. No grade, enrollment, section, student, teacher,
  assignment or lock row moved.

### G7 — Report/rollback: PASS

- Rollback SQL tested inside a transaction that was rolled back: all five columns
  dropped cleanly, then restored; the test DB still has all five.

## Phase 1B — not implemented (T5)

No `role: "COVER"` row has ever been observed. The 2026-11-30 probe found
`role: "OWNER"` on all 128 assignments and `coveredBy: null` on all 128, and this
run's fixture does not fabricate an ATLAS cover row either. Per §2/§T5 the substitute
UI stays unbuilt: a cover teacher still sees no class in `/teacher/classes` (they are
not the owner), and the reassigned-teacher view continues to say "inherited from".
Phase 2 (cover teachers writing grades or attendance) was not started.

## Rollback

1. `git revert adb2720 f16f770 1d9ace4 a1aec7b ef088f0` (reverse order) and deploy.
2. The columns are nullable and additive — leaving them in place is safe and loses
   nothing; nothing reads them once the code is reverted.
3. To remove them: `ALTER TABLE "ClassAssignment" DROP CONSTRAINT IF EXISTS
   "ClassAssignment_coverTeacherId_fkey"; DROP INDEX IF EXISTS
   "ClassAssignment_coverTeacherId_idx"; ALTER TABLE "ClassAssignment" DROP COLUMN
   IF EXISTS "coverSyncedAt", DROP COLUMN IF EXISTS "coverSource", DROP COLUMN IF
   EXISTS "coverUntil", DROP COLUMN IF EXISTS "coverFrom", DROP COLUMN IF EXISTS
   "coverTeacherId";` (tested, see G7).
4. Re-run `pnpm run verify`.

No grade, lock, archive, or enrollment data is written by this feature, so rollback
never needs a restore.

## Known limitations

- No ATLAS dev feed was available; the adapter is exercised against aliases and
  `null` only, exactly as §3 requires. A non-null production shape will be logged
  (never guessed) on first sight.
- The plan's `/admin/class-assignments` route is `/admin/assignments` in this app.
- `smart_db` is not migrated. The migration must be applied deliberately after the
  rollover, not by this run.

## Cover UI — result

Branch: feat/teacher-cover-visibility · HEAD adb2720

| Gate | Result |
|---|---|
| G0 baseline | pass (851/77/0 after clearing stale test rows + one pre-existing lint fix) |
| G1 adapter | pass |
| G2 migration | pass |
| G3 sync | pass |
| G4 API | pass |
| G5 Playwright | pass |
| G6 anti-regression | pass |

Tests: 874 passed / 77 skipped · lint: 0 errors
smart_db: 3,030 grades / 91 enrollments / 24 sections / 346 assignments → unchanged; only RefreshToken 169→170 and SyncHistory 1078→1080 after the G6 restart

### Screenshots

![Owner class records](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-classes.png)
![Owner class record banner](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-record.png)
![Admin cover column](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-admin-cover.png)
![Dark mode](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-dark.png)
![Mobile 375px](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-owner-375.png)
![Substitute (no cover UI, Phase 1B unobserved)](C:/Users/Sean/AppData/Local/Temp/opencode/cover-ui-2026-11-30/after-sub-classes.png)

### Not done
- Phase 1B (no `role: "COVER"` row observed) — documented above.
- `smart_db` migration — deliberately not applied.
- G5 "before" is the same stack with covers cleared, not a separate `main` checkout.
