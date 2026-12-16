# FIX-07a2 — Enrich an existing departure reason + admin route test

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-16 by the orchestrator session |
| Base | `31160e4` (current `main` HEAD) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | two small items; no schema; no UI change |

> FIX-07a records `RETIRED` / `RETIRED_OR_RESIGNED` for **new** departures. The already-recorded
> teacher still stores `RESIGNED`, because the ATLAS separation loop skips anyone in
> `departedTeacherIds`. This closes that gap and adds the missing route-level test for the
> previously patched admin allow-list.

## 0. Priority order

1. **ANTI-REGRESSION** — never downgrade `DECEASED`/`RETIRED`, never touch dates/state/classes/login while enriching.
2. **Playwright** — N/A: no UI file changes (the admin options spec already exists and passes). State the reason.
3. **Gates** — full server suite 0 failed.
4. **PM2** — restart, health, logs, live DB count.
5. **NO GUESSING** — precedence matrix below is the contract; live count must be queried.

## 1. Objective

1. Add a route test for `POST /teachers/:id/departure` proving the admin allow-list accepts
   `RETIRED` and `RETIRED_OR_RESIGNED` and rejects unknown reasons / non-admins.
2. When ATLAS reports a `SEPARATED`/`RETIRED_RESIGNED`/`DROPPED_FROM_ROLLS` row for a teacher who is
   **already departed**, and the resolved reason is more specific than the stored one, update
   `User.departureReason` / `departureSource = 'ATLAS'` with an audit entry.

Live fact (verified 2026-12-16): there is **1** recorded departure with
`departureReason = "RESIGNED"`. ATLAS live label is `"Retired / Resigned"` with
`facultyStatusReason: null` → expected result after enrichment: **`RETIRED_OR_RESIGNED`**.

## 2. Acceptance criteria

1. Admin POST route:
   - `reason: "RETIRED"` → accepted (not 400), stored reason `RETIRED`;
   - `reason: "RETIRED_OR_RESIGNED"` → accepted;
   - `reason: "BOGUS"` → `400`;
   - non-admin (teacher/registrar) → `403`.
2. Enrichment helper precedence (`shouldEnrichDepartureReason(stored, resolved)`):

   | resolved | stored | enrich? |
   |---|---|---|
   | `DECEASED` | anything except `DECEASED` | yes |
   | `RETIRED` | `null`, `""`, `RESIGNED`, `RETIRED_OR_RESIGNED`, `LEFT`, `OTHER`, `TRANSFERRED` | yes |
   | `RETIRED` | `RETIRED`, `DECEASED` | no |
   | `RETIRED_OR_RESIGNED` | `null`, `""`, `RESIGNED`, `LEFT`, `OTHER`, `TRANSFERRED` | yes |
   | `RETIRED_OR_RESIGNED` | `RETIRED`, `RETIRED_OR_RESIGNED`, `DECEASED` | no |
   | `RESIGNED`, `LEFT`, `OTHER` | any | **no** |

3. In `runAtlasSync`, the separation loop checks already-departed teachers **before**
   `continue`: resolve `resolveAtlasServiceSeparation(faculty)`; if it returns a reason and the helper
   says enrich, update only `departureReason` + `departureSource: 'ATLAS'` and write a WARNING audit
   entry (actor `atlas-sync`, details include previous → new reason). Log `enriched=<n>` in the
   separation summary.
4. Enrichment never changes `departureEffectiveAt`, `departureState`, `status`, `suspendedAt`,
   classes, grades, or login state.
5. A teacher whose ATLAS row has no effective date is not enriched (existing `noDate` path).
6. After restart + a completed ATLAS sync (if online): DB shows the previously `RESIGNED` departure
   as `RETIRED_OR_RESIGNED` (count `RESIGNED` = 0). If ATLAS is offline during the run, record the
   live count as `UNKNOWN` and say so — do not fake it.

## 3. Non-goals

- No backfill beyond the ATLAS enrichment pass (no one-off SQL update).
- No change to the new-departure `recordDeparture` path (FIX-07a already handles it).
- No schema change, no UI change, no auth/ecosystem change.
- Never re-add `DEV_LOGIN_BYPASS_*` or touch `server/src/routes/auth.ts` / `ecosystem.config.cjs`.

## 4. Allowed files

| File | Change |
|---|---|
| `server/src/lib/atlasDepartures.ts` | pure `shouldEnrichDepartureReason` (or export from atlasSync if simpler) |
| `server/src/lib/atlasSync.ts` | select `departureReason`, enrichment in the separation loop, audit, summary count |
| `server/src/lib/departure.ts` | optional DB helper `enrichRecordedDepartureReason` if kept out of the loop |
| `server/src/__tests__/departure-enrich.test.ts` | **new** (matrix + DB enrichment + audit) |
| `server/src/__tests__/admin-departure-route.test.ts` | **new** (route test) |
| `docs/regression/2026-12-16/fix-07a2/*` | evidence |

Any other file = **STOP**. (`routes/admin-sub/departure.ts` should need **no** change — if it does,
report why first.)

## 5. Invariants

1. Precedence matrix in §2.2 is exact; `DECEASED` is never downgraded.
2. Enrichment only touches `departureReason` + `departureSource`; everything else stays byte-identical.
3. Only already-departed users are enriched; new departures still go through `recordDeparture`.
4. No audit when nothing changes; one audit per enriched user.
5. Route test uses a dedicated test admin/user/teacher and cleans up; never weakens the role check.
6. No schema, no `.env`, no push.

## 6. Steps

### 6.1 Route test

Follow the existing route-test harness (`server/src/__tests__/departure-apply.test.ts` /
`alumni-dropped-api.test.ts`): express app + the admin departure router + a signed admin token;
create a throwaway teacher user in the test DB, POST with a valid `effectiveDate` and each reason,
then clean up in `afterAll`. Assert:
- `RETIRED` and `RETIRED_OR_RESIGNED` are accepted and the stored `User.departureReason` matches;
- `BOGUS` → 400; teacher/registrar token → 403.

### 6.2 Enrichment

- Extend the `departedRows` select in `atlasSync.ts` with `departureReason: true` and keep a
  `Map<teacherId, { userId, departureReason }>`.
- In the separation loop, replace the early `if (departedTeacherIds.has(smartTeacherId)) continue;`
  with: if departed → `resolveAtlasServiceSeparation(faculty)` → if reason and helper says enrich →
  update the user + audit (then count `enriched++`) → continue.
- Add `enriched=${serviceSeparationsEnriched}` to the existing `[AtlasSync] Service separations:` log.
- Put the matrix in a pure exported helper and test all rows.

### 6.3 Tests

- `departure-enrich.test.ts`: full matrix (pure), one DB case (user with `departureReason: 'RESIGNED'`
  → enrich to `RETIRED_OR_RESIGNED` → audit row written; dates unchanged), and DECEASED no-downgrade.
- `admin-departure-route.test.ts`: cases in §6.1.

## 7. Gates

```powershell
pnpm run typecheck
pnpm -C server run build
pnpm run build
pnpm run lint
```

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm -C server test        # 0 failed; baseline 1296 passed / 77 skipped
```

Playwright: **N/A** — no UI change (state that reason; the existing `teacher-departures-retired` spec
already covers the dropdown).

## 8. PM2 + live check

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 200 --nostream
```

Read-only DB probe after the sync:

```sql
SELECT "departureReason", count(*) FROM "User"
WHERE "departureEffectiveAt" IS NOT NULL GROUP BY 1;
```

Expected: the previously `RESIGNED` row is now `RETIRED_OR_RESIGNED` (or `RETIRED` if ATLAS sends
`facultyStatusReason: RETIRED`); `RESIGNED` count 0. Also confirm logs show
`Service separations: ... enriched=1` and no new error lines.

## 9. Evidence

`docs/regression/2026-12-16/fix-07a2/`: `gates.txt`, `server-suite.txt`, `pm2-status.txt`,
`notes.md` (matrix result, route test result, live departureReason counts).

## 10. Rollback

`git revert <head_sha>` — no schema.

## 11. Output to paste back

```
FIX-07a2 REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
matrix: cases passed / failed
route_test: RETIRED / RETIRED_OR_RESIGNED / BOGUS 400 / roles 403
enrichment: DB case result / audit present / dates unchanged
gates: typecheck / server_build / root_build / lint / server_suite
playwright: N/A reason
pm2: status / health / new error lines / enriched log line
live_counts: departureReason counts after sync
unknowns:
notes:
```

## 12. Stop conditions

- `DECEASED` or `RETIRED` is downgraded.
- Enrichment changes a date, status, suspension, class, or login state.
- A new departure bypasses `recordDeparture` or no audit is written.
- Route test skips role checks or mutates production data.
- Any gate red.
