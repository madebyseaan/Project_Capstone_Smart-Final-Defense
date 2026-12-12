# FIX-07a — Retired vs resigned fidelity

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-12 by the orchestrator session |
| Base | current `main` HEAD (must include `a90da22`) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | reasons/labels only — no schema, no sync ownership change |

> ATLAS now distinguishes retirement from resignation. SMART currently collapses both to
> "Resigned". This fix records and displays the distinction. It must not change *when* a departure
> is recorded, nor any assignment, grade, or form.

## 0. Priority order

1. **ANTI-REGRESSION** — DECEASED precedence, the missing-date guard, and old `RESIGNED` records stay identical.
2. **Playwright** — one read-only admin spec (dropdown options present; no submit).
3. **Gates** — full server suite 0 failed.
4. **PM2** — restart, health, logs.
5. **NO GUESSING** — the matrix below is the contract; unknown values stay `OTHER`.

## 1. Objective

ATLAS sends `facultyStatusReason` (`RETIRED` / `RESIGNED` / null) and `facultyStatusLabel`
(`Retired` / `Resigned` / `Retired / Resigned`) on `/faculty`; a departure `reason` may now be
`RETIRED`. SMART must store and show the distinction instead of "Resigned".

Live fact (2026-12-12): one `RETIRED_RESIGNED` row has `serviceReason: null`,
`facultyStatusReason: null`, `facultyStatusLabel: "Retired / Resigned"`.

## 2. Acceptance criteria

1. `DepartureReason` adds `RETIRED` and `RETIRED_OR_RESIGNED`.
2. `mapAtlasServiceSeparation` uses this precedence:

   | Input | Result |
   |---|---|
   | `serviceReason === "DECEASED"` | `DECEASED` (unchanged, highest) |
   | `facultyStatusReason === "RETIRED"` | `RETIRED` |
   | `facultyStatusReason === "RESIGNED"` | `RESIGNED` |
   | `serviceReason === "LEFT"` | `LEFT` |
   | `facultyStatusLabel` contains "Retired / Resigned" | `RETIRED_OR_RESIGNED` |
   | status `RETIRED_RESIGNED`, nothing else | `RETIRED_OR_RESIGNED` (not `RESIGNED`) |
   | status `SEPARATED` with no reason | `OTHER` (never `LEFT`) |
   | status `DROPPED_FROM_ROLLS` | `OTHER` (unchanged) |

3. A missing/invalid `serviceEffectiveDate` still returns `null` (no departure).
4. `normalizeDepartureReason` accepts `RETIRED` and `RETIRED_OR_RESIGNED`; unknown → `OTHER`.
5. Labels: `Retired`, `Retired / Resigned`; existing labels unchanged.
6. Admin manual departure select offers both new options; existing options unchanged.
7. Existing `RESIGNED`/`LEFT`/`DECEASED` rows, tests, and UI behavior are unchanged.

## 3. Non-goals

- No schema change (`User.departureReason` is a string).
- No change to the rehire/reactivation logic.
- No change to assignment archiving, grades, AIMS links, or forms.
- No change to the effective-date guard or the separation status set.
- No new EnrollPro/ATLAS calls beyond the existing faculty fetch.

## 4. Allowed files

| File | Change |
|---|---|
| `server/src/lib/atlasDepartures.ts` | union + `normalizeDepartureReason` |
| `server/src/lib/atlasSync.ts` | `mapAtlasServiceSeparation` precedence |
| `server/src/lib/departure.ts` | `reasonLabel` (export it if needed for the test) |
| `src/pages/admin/TeacherDepartures.tsx` | two new options |
| `server/src/__tests__/atlas-service-separation.test.ts` | extend matrix |
| `server/src/__tests__/retired-reason.test.ts` | **new** (normalize + labels), or extend an existing departure test |
| `e2e/teacher-departures-retired.spec.ts` | **new**, read-only |
| `docs/regression/2026-12-12/fix-07a/*` | evidence |

Any other file = **STOP**.

## 5. Invariants

1. DECEASED always wins over retired/resigned.
2. No date → no departure (preserve + log).
3. Unknown `facultyStatusReason`/`serviceReason` values never become `LEFT` or `RETIRED`.
4. `RETIRED_RESIGNED` with no distinguishing data becomes `RETIRED_OR_RESIGNED`, not `RESIGNED`.
5. Old rows keep the value already stored; this fix does not backfill.
6. No `.env` edit, no schema, no push.

## 6. Steps

### 6.1 Types

`atlasDepartures.ts`:

```ts
export type DepartureReason =
  | "RETIRED"
  | "RETIRED_OR_RESIGNED"
  | "RESIGNED"
  | "LEFT"
  | "DECEASED"
  | "TRANSFERRED"
  | "OTHER";
```

`normalizeDepartureReason`: accept `RESIGNED`, `LEFT`, `RETIRED`, `RETIRED_OR_RESIGNED`; everything
else → `OTHER`.

### 6.2 ATLAS mapping

In `mapAtlasServiceSeparation`, build the reason in the precedence order from §2. Use
`faculty.facultyStatusReason` and `faculty.facultyStatusLabel` (add both to the faculty type if the
local interface does not already carry them; they are additive).

Normalize the label with `String(label ?? "").trim().toLowerCase() === "retired / resigned"` (allow
slashes with or without spaces: `/retired\s*\/\s*resigned/i`).

### 6.3 Labels

`departure.ts` `reasonLabel`:

```ts
if (value === "RETIRED") return "Retired";
if (value === "RETIRED_OR_RESIGNED") return "Retired / Resigned";
```

### 6.4 Admin UI

Add `<option value="RETIRED">Retired</option>` and
`<option value="RETIRED_OR_RESIGNED">Retired / Resigned</option>` next to the existing reasons.
No other UI change.

### 6.5 Tests

`atlas-service-separation.test.ts` matrix:

| Case | Expected |
|---|---|
| status RETIRED_RESIGNED + facultyStatusReason RETIRED | RETIRED |
| + RESIGNED | RESIGNED |
| + null + label "Retired / Resigned" | RETIRED_OR_RESIGNED |
| + null + no label | RETIRED_OR_RESIGNED |
| + serviceReason DECEASED | DECEASED |
| + serviceReason LEFT (no statusReason) | LEFT |
| SEPARATED + null | OTHER |
| DROPPED_FROM_ROLLS | OTHER |
| missing date (all of the above) | null |

`retired-reason.test.ts`:

- normalize accepts both new values and still maps unknown to OTHER;
- `reasonLabel` returns both labels and the old ones.

Playwright `teacher-departures-retired.spec.ts` (read-only):

- login as admin, open Teacher Departures;
- assert the reason select contains "Retired" and "Retired / Resigned";
- do not submit; no console/API problems.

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
pnpm -C server test
```

Pass: full suite **0 failed** (baseline 1243 passed / 77 skipped), lint 0 errors.

```powershell
pnpm exec playwright test e2e/teacher-departures-retired.spec.ts
```

## 8. PM2

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 200 --nostream
```

Pass: online, health 200, restarts +1, no new error lines. Save `pm2-status.txt` (`.log` is gitignored).

## 9. Evidence

`docs/regression/2026-12-12/fix-07a/`: `gates.txt`, `server-suite.txt`, `playwright.txt`,
`pm2-status.txt`, `notes.md` (the matrix result + the live row's new label).

## 10. Rollback

`git revert <head_sha>` — no schema.

## 11. Output to paste back

```
FIX-07a REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
matrix: cases passed / failed
labels: Retired / Retired-Resigned / old labels
admin_ui: options present (spec result)
gates: typecheck / server_build / root_build / lint / server_suite
playwright: spec / result
pm2: status / health / restarts / new error lines
unknowns:
notes:
```

## 12. Stop conditions

- DECEASED precedence changes.
- A missing-date separation starts recording.
- An unknown reason becomes LEFT or RETIRED.
- A schema change is attempted.
- Any gate red.
