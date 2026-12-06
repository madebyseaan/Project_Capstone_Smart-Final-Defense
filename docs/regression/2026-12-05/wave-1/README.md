# Wave 1 — implementation evidence (2026-12-05)

| Field | Value |
|---|---|
| Scope | Wave 1 partial + AIMS link migration |
| Status | **UNCOMMITTED — no push, no merge** |
| Plan | [REALIGNMENT_PLAN_2026-12-05.md](../../handoffs/REALIGNMENT_PLAN_2026-12-05.md) |
| Screenshot | [implementation-summary.png](implementation-summary.png) |

## Changed files

| File | Change |
|---|---|
| `server/src/lib/enrollproSync.ts` | Removed absence-based `TRANSFERRED` sweep; id-first section match/orphan cleanup; LRN upsert by numeric `enrollproId`; AIMS link safety net |
| `server/src/lib/sync/utils.ts` | `dropStaleEnrollments` no-op; `upsertSection` id-first |
| `server/src/lib/teacherSync.ts` | Passes the EnrollPro section id to `upsertSection` |
| `server/src/lib/prune.ts` | Phases D/E disabled; Phase C id-first; teacher roster includes inactive |
| `server/src/lib/atlasSync.ts` | AIMS link migration post-pass; adviser match by `advisedSectionId`; ATLAS `SEPARATED` fallback |
| `server/src/lib/schoolYearResolver.ts` | `isActiveSchoolYearLabel` for form identity selection |
| `server/src/routes/registrar/forms.ts` | SF1/SF8 live identity for active year, snapshot for archived |
| `server/src/routes/registrar/exports.ts` | Same active/archived identity rule |
| `server/src/lib/sf5Composer.ts`, `sf6Composer.ts`, `sf9Composer.ts`, `advisoryStudentGrades.ts` | Live identity for active year; snapshot for archived |
| `server/src/lib/departure.ts` | Moves `aimsCourseId` to the successor on departure |
| `server/src/lib/aimsLinkMigration.ts` | New idempotent reassignment migration |
| `server/src/schemas/atlasSubject.ts` | Accepts the derived `c<count>-<12hex>` catalog version |
| `server/src/__tests__/*` | 3 new test files; 5 updated |
| `docs/handoffs/REALIGNMENT_PLAN_2026-12-05.md` | Implementation log + Batch A status |

## Verification

| Gate | Result |
|---|---|
| `pnpm -C server run build` | **passed** |
| `pnpm run build` (root) | **passed** |
| `pnpm run lint` | **0 errors** (warnings pre-existing) |
| Targeted Vitest | **60 passed** across 11 files |
| Full server suite | **1108 passed, 0 failed, 77 skipped** |
| Batch A Playwright | **6 passed** (`portals`, `sync-partial`) |
| Batch B Playwright | **17 passed, 1 skipped** (`advisory-printables`, `grades-alignment`, `dropped-learner-visibility`, `alumni-records`) |
| `pnpm -C server run data:check` | **OK** — no stranded grade placement |
| PM2 `server` | **online** after controlled restart |
| `/api/health` | **200** |
| Post-restart sync cycle | **completed** (EnrollPro 122 learners, ATLAS 45 teachers) |
| Post-restart error log | **no new errors** |
| Full Playwright | **56 passed, 0 failed, 4 skipped** |
| Push / merge | **not done** |

The former Playwright failure was a test bug: `assertRotationRow` hardcoded
`data-draft="5"` while the seed had finalized the Science grades. The spec now asserts a
numeric draft count and a visible `N draft` summary; the rotation branch/code assertions are
unchanged. Read-only audit for the record: AGUINALDO Science has 99 grades, all FINALIZED,
0 DRAFT (dev seed at 07:38Z).

## Regression guards added

- `enrollpro-section-identity.test.ts` — a rename with the same EnrollPro id is not an orphan.
- `enrollpro-lrn-identity.test.ts` — LRN correction is applied unless another student owns it.
- `teacher-section-upsert.test.ts` — teacher-login section upsert is rename-safe.
- `atlas-adviser-match.test.ts` — adviser matches by `advisedSectionId` first.
- `atlas-service-separation.test.ts` — ATLAS `SEPARATED`/DECEASED mapping; missing date is not guessed.
- `aims-link-migration.test.ts` — link moves to the successor; second run is a no-op.
- `departure-apply.test.ts` — departure moves the AIMS link and clears the archived row.
- `atlas-catalog-version.test.ts` — derived hash accepted; malformed values rejected.
- `sync-outage-guard.test.ts` — a non-empty but filtered roster still drops nothing.
- `prune.test.ts` — stale students are preserved; a renamed section with the same
  EnrollPro id is not deleted.

## Batch C gate review

| Gate | Batch A | Batch B | Batch C |
|---|---|---|---|
| Server/root build | GREEN | GREEN | GREEN |
| Targeted Vitest (60) | GREEN | GREEN | GREEN |
| Playwright targeted | GREEN | GREEN | GREEN |
| Full Playwright | GREEN — 56 passed, 0 failed, 4 skipped | GREEN | GREEN — 56 passed, 0 failed, 4 skipped |
| Full server suite | GREEN — 1108 passed, 0 failed, 77 skipped | GREEN | GREEN — 1113 passed, 0 failed, 77 skipped |
| Live ATLAS fallback | n/a | PARTIAL — 45 teachers matched; 2 `SEPARATED` rows had no date and were preserved; applied path not live-exercised | n/a |
| Live AIMS ingest | n/a | n/a | NOT EXERCISED — 137 courses returned, every sampled `/scores` had `rows: []` (no graded work in AIMS) |

The 2 server failures were a missing schedulable `ClassAssignment` in the test fixture; fixed.
The Playwright failure was a hardcoded `data-draft="5"`; fixed to assert a numeric count.
**Batch C is cleared to proceed.** Remaining: D3 no-date policy and human sign-off.

### Batch C — AIMS identity

- `Student.aimsUserId` (nullable, unique) and `AimsScore.submissionId` (nullable, indexed) added
  by `server/prisma/migrations/20261205130000_aims_identity/migration.sql`; applied to both DBs.
- Retake dedupe is keyed by the stable AIMS `userId` and keeps the highest GRADED/RETURNED score
  (tie-break latest `gradedAt`). `submissionId` records which attempt won.
- AIMS-native learners (`enrollproId=null`) now resolve by `aimsUserId`; an unknown id still goes
  to `unmatched`. Binding is write-once — a different UUID logs a conflict, and an `enrollproId`
  mismatch is reported rather than written back.
- `server/scripts/report-aims-identity.ts` is the read-only dry run. Dev DB: 122 students, all
  with `enrollproId`, 0 `aimsUserId`, 0 score rows, 0 duplicate submissions.
- No live ingest run: AIMS has no graded rows (all sampled courses empty).

### A/B/C verification pass (pre-D)

Two defects were found by re-reading the diffs, then fixed:

- `migrateAimsCourseLinksForReassignedClasses` dropped an archived AIMS link when the
  successor already pointed at a different course, and counted it as moved. Now: transfer
  only into an unlinked successor, dedupe an identical link, log a conflict otherwise.
  Two tests added (`aims-link-migration.test.ts`).
- SF5 and SF9 printed live names for archived years. Both now use the archived
  `profileSnapshot` for name parts, including the SF9 suffix.

Also corrected: ATLAS separations with a future date are reported as `scheduled`, not `applied`.



## Live contract observation (2026-12-05)

Read-only GETs; nothing written to EnrollPro, ATLAS, or AIMS.

**EnrollPro**
- 46 faculty rows (`includeInactive=true`): `ACTIVE` 40, `ON_LEAVE` 3, `RETIRED_RESIGNED` 3.
  `serviceReason` null on all. No `SEPARATED`, `TRANSFERRED`, or `DROPPED_FROM_ROLLS` rows.
- Non-active rows missing `serviceEffectiveDate`: 0.
- `portalActive`: true 22 / false 24, including 18 `ACTIVE` teachers with `false`. Not usable
  as a login gate; SMART does not use it.
- `/default/smart/students`: 122 rows, **no numeric learner id** → `/learners` is the identity
  source.
- 12 sections, all unique ids; **0 id overlap** across 2025-2026, 2024-2025, 2023-2024.
- `/integration/v1/school-year`: `termFormat: "TRIMESTER"`, `T1..T3`, `term4` null.

**ATLAS**
- 66 faculty rows: `ACTIVE` 55, `DROPPED_FROM_ROLLS` 5, `ON_LEAVE` 3, `RETIRED_RESIGNED` 3.
  `serviceReason` null on all. No live `SEPARATED`.
- `serviceEffectiveDate`: populated for all 3 `RETIRED_RESIGNED` rows; absent for all 5
  `DROPPED_FROM_ROLLS` rows. `ON_LEAVE` uses `serviceUntilDate` only. `departures[]` carries one
  date (`2026-12-05`). Resign/retired records; dropped is skipped until ATLAS fills the date.
- 18 rows have `externalId <= 0` (placeholders), 19 have no `employeeId`; no duplicates.
- `/faculty/advisers` with `schoolYearId=4` vs `1`: same count and first row → no history.
- `/schedules/published`: 520 entries, 0 missing `section.externalId`.
- `/faculty-assignments/effective`: 125 assignments, all `coveredBy: null`; 1 departure.

These observations drove the round-2 contract docs and the D2/D3 register updates.

## Waiting-pass hardening (2026-12-05)

No partner answers required; no schema change (D1 deliberately skipped).

- `termIndex=4` is accepted by the AIMS payload schema and **skipped with a warning** in the
  sync instead of failing the whole course or being binned into T3. AIMS result now reports
  `skippedUnsupportedTerm`. Tests: payload parse + lib-level skip.
- The AIMS import guard accepts the **cover teacher** as well as the owner (D6). Course
  link/unlink stays owner-only. Test: `aims-cover-import.test.ts`.

## Deliberately not changed

- Duplicate-learner merge (human review; conflicts are logged, not merged).
- Clearing `aimsCourseId` on 404 (needs an archived-course confirmation).
- SMART back-subjects route (`resolved` / `overallOutcome` derivations unconfirmed).
- Section-move effective date (D2; pending EnrollPro).
- Death reason + remarks (D1; decision made, implementation scheduled).
- Reprint versioning.
- `QUARTERS` / term 4 (D7; hold, only the termIndex=4 guard is in).

## Notes

- The main learner sync no longer infers transfer from a filtered feed.
- The section roster drop path is disabled for the same reason.
- Active-year forms use live learner identity; archived years use `profileSnapshot`.
- ATLAS service separations (`SEPARATED`/`RETIRED_RESIGNED`/`DROPPED_FROM_ROLLS`) require an
  explicit effective date. Without one, the teacher is preserved and the event is logged.
- ATLAS returned HTTP 500 / year mismatch during one verification cycle; SMART reported
  `0 teachers matched` and failed closed, with no archive.
- ATLAS `includeStale=true` and the stale-preserve guard were already present and are
  now verified, not reimplemented.
- No schema migration was applied in this pass.

**Correction (2026-12-06):** a rehire retains the same `employeeId`, so SMART reuses the existing
`Teacher` row and reactivates it. Implemented: `reactivateUserAfterRehire` clears the suspension
and departure fields with an audit entry; EP sync triggers it on an explicit `ACTIVE`/`ON_LEAVE`
row; admin reactivation clears the same fields. Classes stay archived until reassigned.
Tests: `teacher-rehire-reactivation.test.ts`.

**ATLAS corrections (2026-12-06):** `SEPARATED` with a null/unknown reason maps to `OTHER`,
never `LEFT`; `serviceUntilDate` is no longer used as a separation date (it is `ON_LEAVE` only).
Tests: `atlas-service-separation.test.ts`.

**ATLAS departure reversal (2026-12-06):** a departure is reversed only when the local
departure is ATLAS-sourced, the effective load shows the same teacher as owner again, the
teacher is absent from `departures[]`, and the faculty status is explicit `ACTIVE`/`ON_LEAVE`.
Absence alone never reverses. The account is reactivated and the class assignment is reactivated
by the normal ownership sync. Tests: four-condition predicate + source/terminal guards.
