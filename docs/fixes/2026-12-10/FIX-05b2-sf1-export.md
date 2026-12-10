# FIX-05b2 — Align the Excel SF1 export

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | `893b7da` + the audit commit |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | **one query + one regression test** |

## 0. Why

The on-screen SF1 (FIX-05b) keeps a deceased learner with `DRP`, but
`GET /registrar/export/sf1/:sectionId` still selects `status: "ENROLLED"`. The exported workbook
would omit the learner. The row mapping already calls `mapRemarksCodes`, so only the query changes.

## 1. Objective

The Excel SF1 export uses the same inclusion rule as the on-screen register:
`ENROLLED` plus `DROPPED` with a non-null `exitReason`. Ordinary dropouts stay excluded.

## 2. Acceptance criteria

1. `exports.ts` SF1 include becomes the narrow `OR` (same as `forms.ts`).
2. The workbook contains the deceased learner's LRN in the register rows, with `DRP` in remarks.
3. An ordinary dropout is still absent.
4. No other export or sheet changes.

## 3. Allowed files

| File | Change |
|---|---|
| `server/src/routes/registrar/exports.ts` | one include filter |
| `server/src/__tests__/sf1-exit-inclusion.test.ts` | extend with the export case |
| `docs/regression/2026-12-09/fix-05b2/*` | evidence |

Any other file = **STOP**.

## 4. Steps

1. Change the SF1 export query to:

```ts
enrollments: {
  where: {
    OR: [
      { status: "ENROLLED" },
      { status: "DROPPED", exitReason: { not: null } },
    ],
  },
  include: { student: true },
},
```

2. Extend `sf1-exit-inclusion.test.ts` (it already creates enrolled + deceased + ordinary + transferred
   learners on the test DB):
   - call `GET /registrar/export/sf1/:sectionId` as the registrar;
   - read the returned `.xlsx` with `ExcelJS` from the response buffer;
   - assert the deceased learner's LRN appears and the ordinary dropout's LRN does not.

## 5. Gates

```powershell
pnpm run typecheck
pnpm -C server run build
pnpm run lint
```

```powershell
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm -C server test
```

Pass: full suite 0 failed (baseline 1235 / 77 skipped), lint 0 errors.
Playwright: **N/A** — server export only.

## 6. PM2

`pm2 restart server` → health 200 → 200 log lines with no new errors. Save as `pm2-status.txt`
(`.log` is gitignored).

## 7. Evidence

`docs/regression/2026-12-09/fix-05b2/`: `server-suite.txt`, `pm2-status.txt`, `notes.md` (the workbook
assertion result).

## 8. Output to paste back

```
FIX-05b2 REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
export test: deceased present / ordinary absent / DRP present
gates: typecheck / server_build / lint / server_suite
playwright: N/A reason
pm2: status / health / new error lines
unknowns:
notes:
```

## 9. Stop conditions

- The export test cannot read the workbook → report, do not silently skip.
- Any other sheet or export changes.
- Any gate red.
