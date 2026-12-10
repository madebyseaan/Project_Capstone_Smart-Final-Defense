# FIX-05b2b — notes

## Fix

`server/src/__tests__/sf1-exit-inclusion.test.ts` — the ExcelJS read of the
exported workbook was the only failing type site:

```
error TS2345: Argument of type 'Buffer<ArrayBufferLike>' is not assignable to
parameter of type 'Buffer'
```

## Why the prescribed cast did not work

`as unknown as Buffer` still fails. `exceljs/index.d.ts` line 1 declares its own
module-local type:

```ts
declare interface Buffer extends ArrayBuffer { }
```

so `load(buffer: Buffer)` does **not** expect Node's global `Buffer`; it expects
that local `ArrayBuffer`-shaped interface. A Node `Buffer` (a `Uint8Array`) is
not assignable to it, and the global `Buffer` alias in `@types/node` 25 is
generic (`Buffer<ArrayBufferLike>`), so the cast resolves to the wrong type.

The committed cast targets the method's own parameter type instead, type-only
and without `any`:

```ts
await workbook.xlsx.load(res.body as unknown as Parameters<typeof workbook.xlsx.load>[0]);
```

No runtime change — ExcelJS accepts the Node Buffer exactly as before.

## Gates

| Gate | Result |
|---|---|
| `pnpm -C server run build` | exit 0 (was 2) |
| `pnpm run typecheck` | exit 0 |
| targeted `vitest run src/__tests__/sf1-exit-inclusion.test.ts` | 2/2 passed |
| `pnpm run lint` | 0 errors (1414 warnings, baseline) |

Full server suite was not re-run: this is a type-only change in a test file and
the suite passed at `0fba80e` (1236 passed / 77 skipped). Playwright and PM2 are
N/A — no runtime code changed.

## Evidence

- `server-build.txt` — clean `tsc` output.
- `targeted-test.txt` — 2/2.
