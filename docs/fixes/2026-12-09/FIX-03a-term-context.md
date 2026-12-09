# FIX-03a — Term context (read model, no behavior change)

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-09 by the orchestrator session |
| Base | `785e848` (or current `main` HEAD at session start) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Contract | `docs/handoffs/2026-12-08/ACTIVE-TERM-INTEGRATION.md` |

> This is the additive half of the term work. It must not change any write behavior, any lock,
> any finalization rule, or any UI. FIX-03b adds the gate; FIX-03c adds the banner.

## 0. Priority order

1. **ANTI-REGRESSION** — `resolveCurrentTerm()` must return the same value it does today for every
   existing caller. No route may start rejecting writes in this fix.
2. **Playwright** — N/A: no UI file changes. State this with the reason; do not skip silently.
3. **Gates** — typecheck, builds, lint, full server suite.
4. **PM2** — restart, health, logs.
5. **NO GUESSING** — cite the live `/active-term` payload, `file:line`, or a test.

## 1. Objective

Give SMART one internal source of truth for the EnrollPro term contract:

`GET /api/integration/v1/active-term` → `schoolYearId`, `schoolYearLabel`, `termFormat`,
`termState`, `currentDate`, `currentDateTime`, `timeSource`, `activeTerm` (nullable),
`activeTermLabel`, `upcomingTerm`, `previousTerm`.

Today SMART reads only `activeTerm` + `schoolYearId` and ignores the state. This fix adds a
`getTermContext()` read model, caches it per school year, and exposes the state to the API
responses that already return `currentTerm`. It does not act on the state yet.

## 2. Acceptance criteria

1. `getTermContext()` returns the full typed payload, with `activeTerm: string | null`.
2. `termState` is one of `ACTIVE | UPCOMING | BETWEEN_TERMS | ENDED | UNSCHEDULED | UNKNOWN`.
3. Cache is keyed by the EnrollPro school-year id and expires after 60 s; a different year id
   refetches immediately; `force` bypasses the cache.
4. On a fetch failure, the context returns the last verified context for the **same** year
   (`source: "cached"`, `stale: true`) or `UNKNOWN` with `activeTerm: null`. It never throws.
5. `resolveCurrentTerm()` returns exactly what it returns today for every existing caller:
   live term when present, DB fallback otherwise. Demo mode unchanged.
6. Teacher dashboard and admin settings responses gain `termState`, `currentDate`,
   `timeSource`, `upcomingTerm` (additive; `currentTerm` stays).
7. No write, lock, finalization, or UI behavior changes.

## 3. Non-goals

- Do not gate grade/attendance/finalize writes (FIX-03b).
- Do not change `resolveEffectiveNow`, the scheduler, or grade locks.
- Do not add a banner or any frontend component (FIX-03c).
- Do not remove the DB `currentTerm` fallback on the read path.
- Do not add term 4 UI.
- No schema change.

## 4. Allowed files (exact)

| File | Change |
|---|---|
| `server/src/lib/enrollproClient.ts` | full `active-term` response type |
| `server/src/lib/termContext.ts` | **new** read model + cache |
| `server/src/routes/grades-sub/helpers.ts` | `resolveCurrentTerm` reads the context; same output |
| `server/src/routes/grades-sub/dashboard.ts` | additive response fields |
| `server/src/routes/admin-sub/system.ts` | additive response fields |
| `src/lib/api.ts` | additive response types |
| `server/src/__tests__/term-context.test.ts` | **new** |
| `server/src/__tests__/demo-term-mode.test.ts` | extend only if the refactor needs it |
| `docs/regression/2026-12-09/fix-03a/*` | evidence |

Any other file = **STOP** and report.

## 5. Invariants

1. `resolveCurrentTerm()` keeps its `Promise<string>` signature and current outputs.
2. No route gains a rejection in this fix.
3. `activeTerm` is never fabricated: no `T1` default inside `termContext.ts`.
4. The cache never serves a context from a different school-year id.
5. A failed fetch never throws into a caller.
6. `currentTerm` stays in every response that already had it.
7. No schema, no `.env`, no push.

## 6. Steps

### 6.1 Client type

Replace the `getIntegrationV1ActiveTerm` return type with:

```ts
{
  schoolYearId: number;
  schoolYearLabel: string;
  termFormat: "TRIMESTER" | "QUARTERS";
  termState: "ACTIVE" | "UPCOMING" | "BETWEEN_TERMS" | "ENDED" | "UNSCHEDULED";
  currentDate: string;         // YYYY-MM-DD, Manila
  currentDateTime: string;     // ISO, already effective (mocked when Time Machine is on)
  timeSource: "SYSTEM" | "MOCKED";
  activeTerm: string | null;   // T1..T4 or null
  activeTermLabel: string | null;
  upcomingTerm: TermWindow | null;
  previousTerm: TermWindow | null;
}
```

`TermWindow = { identity, displayLabel, order, startDate, endDate, daysUntilStart?, startsWithinDays? }`.
Keep the function name and auth headers.

### 6.2 `termContext.ts`

```ts
export type TermState = ... | "UNKNOWN";
export interface TermContext {
  schoolYearId: number | null;
  schoolYearLabel: string | null;
  termFormat: "TRIMESTER" | "QUARTERS" | null;
  termState: TermState;
  activeTerm: "T1" | "T2" | "T3" | "T4" | null;
  activeTermLabel: string | null;
  currentDate: string | null;
  currentDateTime: string | null;
  timeSource: "SYSTEM" | "MOCKED" | "UNKNOWN";
  upcomingTerm: TermWindow | null;
  previousTerm: TermWindow | null;
  source: "live" | "cached" | "db" | "unknown";
  stale: boolean;
  verifiedAt: string | null;
}

export async function getTermContext(opts?: { force?: boolean }): Promise<TermContext>
export function clearTermContextCache(): void
```

- Cache: one entry keyed by `schoolYearId`, TTL 60 s.
- Failure: return the cached entry for the same year as `stale: true`; otherwise
  `{ termState: "UNKNOWN", activeTerm: null, source: "unknown" }`.
- Demo mode (`isDemoTermMode()`): build from `SystemSettings.currentTerm`, `termState: "ACTIVE"`,
  `source: "db"`; no EnrollPro call.
- Trim/normalize `activeTerm` to `T1..T4`; anything else becomes `null` and the state is taken
  from the payload as-is.

### 6.3 `resolveCurrentTerm`

- Demo mode: unchanged.
- Live: `const ctx = await getTermContext(); if (ctx.activeTerm) { persist + cache; return it; }`
- Otherwise: today's DB fallback (`settings.currentTerm ?? "T1"`). Keep the 60 s in-function cache
  or delegate it to `termContext`; either way the output must not change.

### 6.4 Expose the state (additive)

- `grades-sub/dashboard.ts`: where `currentTerm` is returned, add `termState`, `currentDate`,
  `timeSource`, `upcomingTerm` from the same context. Fetch the context once per request.
- `admin-sub/system.ts`: same four fields in the settings response.
- `src/lib/api.ts`: add the fields to the matching response types.

## 7. Tests

`term-context.test.ts` (mock the client):

| Case | Assert |
|---|---|
| ACTIVE T1 | `activeTerm="T1"`, `termState="ACTIVE"`, `timeSource="MOCKED"` preserved |
| UPCOMING | `activeTerm=null`, upcoming identity `T1`, `termState="UPCOMING"` |
| BETWEEN_TERMS | `activeTerm=null`, previous + upcoming present |
| ENDED | `activeTerm=null`, previous present, upcoming null |
| UNSCHEDULED | `activeTerm=null`, state preserved |
| client throws, no cache | `termState="UNKNOWN"`, `source="unknown"`, no throw |
| client throws after success | same cached year returned, `stale=true` |
| second call within TTL | client called once |
| school-year id changes | client called again, new id used |
| `force: true` | client called again |

Also keep the demo-mode test green.

## 8. Gates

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

Pass: full suite **0 failed** (baseline 1186 passed / 77 skipped), lint 0 errors, builds 0.

Playwright: **N/A** — no UI or response shape consumed by the UI changed (fields are additive).
State that reason in the report.

## 9. Live verification

```powershell
# read-only, sanitize the key
$envs = @{}; Get-Content server/.env | Where-Object { $_ -match '^(ENROLLPRO_URL|ENROLLPRO_INTEGRATION_KEY)=' } | ForEach-Object { $k,$v=$_.Split('=',2); $envs[$k]=$v.Trim() }
Invoke-RestMethod "$($envs['ENROLLPRO_URL'].TrimEnd('/'))/integration/v1/active-term" -Headers @{ 'x-integration-key' = $envs['ENROLLPRO_INTEGRATION_KEY'] }
```

Record `termState`, `activeTerm`, `currentDate`, `timeSource`. After restart, call the teacher
dashboard endpoint (authenticated) or inspect the response type in a test; do not print tokens.

## 10. PM2

```powershell
pm2 restart server
Start-Sleep -Seconds 45
pm2 status
Invoke-RestMethod http://localhost:5003/api/health
pm2 logs server --lines 200 --nostream
```

Pass: online, health 200, restarts +1, no new error lines.

## 11. Evidence

`docs/regression/2026-12-09/fix-03a/`:

- `active-term.json` (sanitized live payload)
- `gates.txt`
- `server-suite.txt`
- `pm2-server.log`
- `notes.md` (cache behaviour + any UNKNOWN)

## 12. Rollback

`git revert <head_sha>` — additive only.

## 13. Output to paste back

```
FIX-03a REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
gates: typecheck / server_build / root_build / lint / server_suite
live_active_term: termState / activeTerm / currentDate / timeSource
cache: ttl / key / stale path exercised (test name)
resolveCurrentTerm: unchanged (test names)
playwright: N/A reason
pm2: status / health / restarts / new error lines
unknowns:
notes:
```

## 14. Stop conditions

- Any existing `resolveCurrentTerm` output changes.
- Any route starts rejecting writes.
- The cache can serve a different school-year id.
- A failed fetch throws.
- A file outside §4 needs changes.
- Any gate red.
