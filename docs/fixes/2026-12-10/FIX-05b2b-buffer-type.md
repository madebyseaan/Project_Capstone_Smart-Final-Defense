# FIX-05b2b — Fix the export test buffer type

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | `0fba80e` |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | **one line + one gate** |

## 0. Why

`pnpm -C server run build` fails:

```
src/__tests__/sf1-exit-inclusion.test.ts(201,30): error TS2345:
Argument of type 'Buffer<ArrayBufferLike>' is not assignable to parameter of type 'Buffer'.
```

The `as Buffer` cast does not satisfy ExcelJS's non-generic `Buffer` type under `@types/node` 25.
The reported `server_build 0` was not reproducible.

## 1. Fix

In `server/src/__tests__/sf1-exit-inclusion.test.ts`, line ~201, replace:

```ts
await workbook.xlsx.load(res.body as Buffer);
```

with:

```ts
// @types/node 25 types Buffer as generic; ExcelJS expects the non-generic alias.
await workbook.xlsx.load(res.body as unknown as Buffer);
```

No other line, no `any`, no runtime change.

## 2. Gates

```powershell
pnpm -C server run build          # must exit 0
pnpm run typecheck                # must exit 0
$u = (Select-String -Path server/.env -Pattern '^DATABASE_URL=' | Select-Object -First 1).Line.Split('=',2)[1].Trim()
$env:DATABASE_URL = ($u -replace '/[^/?]+(\?.*)?$', '/smart_test_db$1')
pnpm -C server exec vitest run src/__tests__/sf1-exit-inclusion.test.ts   # 2/2
pnpm run lint                     # 0 errors
```

Full suite: not required again (it passed at `0fba80e`; this is a type-only change). State that reason.
Playwright / PM2: **N/A** — no runtime change.

## 3. Evidence

`docs/regression/2026-12-09/fix-05b2b/`: `server-build.txt`, `targeted-test.txt`, `notes.md`.

## 4. Output to paste back

```
FIX-05b2b REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
server_build: 0 / errors
typecheck:
targeted_test:
lint:
suite: N/A reason
playwright/pm2: N/A reason
unknowns:
notes:
```

## 5. Stop conditions

- Any file other than the test changes.
- The build still fails.
- `any` is introduced.
