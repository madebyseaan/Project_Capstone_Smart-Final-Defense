# FIX-06 — Term edge hardening + a clear SF1 template failure

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | `0fba80e` + `05b2b` (must be green first) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | three small server guards, no schema, no UI |

> This is the optional hardening batch from the FIX-03b audit. It closes the three known edges
> without changing the happy path. **EOSY finalization is deliberately not gated here** — that is a
> product decision for after the defense.

## 0. Priority order

1. **ANTI-REGRESSION** — ACTIVE-term behavior is unchanged; no new rejection on a normal write.
2. **Playwright** — N/A: server guards only. State the reason.
3. **Gates** — full server suite 0 failed.
4. **PM2** — restart, health, logs.
5. **NO GUESSING** — the attendance ceiling uses `previousTerm.endDate` from the contract payload.

## 1. Objective

1. **ENDED attendance**: after the last term ends, reject attendance dates later than the final
   term's end date. Use `previousTerm.endDate` from the active-term context; fail closed if absent.
2. **AIMS refresh**: skip AIMS rows whose explicit `termIndex` maps to a term later than the active
   term, and report the skipped count. Today `aims-sync` only checks that *a* term is active.
3. **SF1 export**: when the template file is missing, return `503 SF1_TEMPLATE_MISSING` with the
   expected path instead of a generic `500`. Do **not** generate a fallback workbook.

## 2. Acceptance criteria

1. `assertAttendanceDateWritable`:
   - `ACTIVE` / `BETWEEN_TERMS`: unchanged (upcoming-term start rule).
   - `ENDED` + `previousTerm?.endDate` present: reject `date > endDate` with `FUTURE_TERM`.
   - `ENDED` with no `previousTerm`/`endDate`: reject with `UNVERIFIED` (fail closed).
2. AIMS `processAimsCourseData`:
   - a row with `termIndex` later than the active term is skipped, not written;
   - the result reports `skippedFutureTerm` (additive);
   - `termIndex` earlier/equal or null (clamped) behaves exactly as today.
3. SF1 export:
   - missing `server/School Form 1 (SF 1) School Register.xlsx` → `503` with
     `{ code: "SF1_TEMPLATE_MISSING", message }` naming the expected path;
   - present → unchanged download.
4. No schema, no UI, no form layout change.

## 3. Non-goals

- No EOSY finalization gate (product decision).
- No between-terms grace window.
- No generated SF1 fallback.
- No SF4 generator.
- No change to the AIMS clamp for null `termIndex` (FIX already shipped).

## 4. Allowed files

| File | Change |
|---|---|
| `server/src/lib/termWriteGuard.ts` | ENDED ceiling |
| `server/src/__tests__/term-write-guard.test.ts` | update the ENDED fixture + new case |
| `server/src/lib/aimsScoreSync.ts` | skip future-term rows + counter |
| `server/src/__tests__/aims-sync.test.ts` | extend |
| `server/src/routes/registrar/exports.ts` | template 503 |
| `server/src/__tests__/sf1-exit-inclusion.test.ts` | 503 case (skip if a real template exists) |
| `docs/regression/2026-12-09/fix-06/*` | evidence |

Any other file = **STOP**.

## 5. Invariants

1. A normal ACTIVE-term grade/attendance write is unchanged.
2. The AIMS skip is additive; existing counts keep their names.
3. The 503 body includes no stack, no secrets, only the expected path.
4. The existing export test (with a synthesized fixture) still passes.
5. No `.env`, no schema, no push.

## 6. Steps

### 6.1 Attendance ceiling

In `assertAttendanceDateWritable`, after the existing `upcomingTerm` check:

```ts
if (ctx.termState === "ENDED") {
  const lastEnd = ctx.previousTerm?.endDate ?? null;
  if (!lastEnd) return denial("UNVERIFIED", "The term schedule cannot be verified right now. ...");
  if (dateLabel > lastEnd) {
    return denial("FUTURE_TERM", `The school year ended on ${lastEnd}. Attendance for ${dateLabel} is locked.`);
  }
  return null;
}
```

Remove the old unconditional `ENDED` allow. Update the unit test: the ENDED fixture must include
`previousTerm: { identity: "T3", endDate: "2026-04-08", ... }`; add a case for a date after it.

### 6.2 AIMS future-term skip

- `processAimsCourseData(..., opts?: { activeTerm?: Term | null })` already receives the active term
  for the null-`termIndex` clamp. For each row with an explicit `term`, if
  `TERM_RANK[term] > TERM_RANK[activeTerm]`, skip it and increment `skippedFutureTerm`.
- Add `skippedFutureTerm` to the result type and to the route's response summary.
- Test: active T1 + a T2 row → skipped, no grade; T1 row → imported.

### 6.3 SF1 template 503

Before `workbook.xlsx.readFile(templatePath)`:

```ts
const fs = await import("fs");
if (!fs.existsSync(templatePath)) {
  res.status(503).json({
    code: "SF1_TEMPLATE_MISSING",
    message: `SF1 template not found at ${templatePath}. Place the DepEd SF1 workbook in server/.`,
  });
  return;
}
```

Test: if the template is absent at the start of the export test, call the route before synthesizing
the fixture and assert 503; then synthesize and continue. If a real template exists locally, skip the
503 case with a clear reason.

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

Pass: full suite 0 failed (baseline 1236 / 77 skipped), lint 0 errors.
Playwright: **N/A** — server guards only.

## 8. PM2

`pm2 restart server` → health 200 → 200 log lines, no new errors → `pm2-status.txt`.

## 9. Evidence

`docs/regression/2026-12-09/fix-06/`: `gates.txt`, `server-suite.txt`, `pm2-status.txt`, `notes.md`.

## 10. Rollback

`git revert <head_sha>` — no schema.

## 11. Output to paste back

```
FIX-06 REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
attendance_ended: case results
aims_future_term: skipped count + no grade written
sf1_503: status/body
gates: typecheck / server_build / root_build / lint / server_suite
playwright: N/A reason
pm2: status / health / new error lines
unknowns:
notes:
```

## 12. Stop conditions

- A normal ACTIVE write rejects.
- AIMS writes a future-term grade.
- The export still 500s when the template is missing.
- Any gate red.
