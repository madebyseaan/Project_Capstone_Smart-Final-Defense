# FIX-03a — Term context notes

Date: 2026-12-09 (session), executed 2026-12-10 00:18–00:25 +08:00
Base: `751820b` (FIX-03a guardrail doc on top of `785e848`)

## What landed

- `server/src/lib/enrollproClient.ts` — full typed `active-term` payload
  (`EnrollProActiveTermPayload`, `TermWindow`, `EnrollProTermState`).
- `server/src/lib/termContext.ts` — new read model + 60 s cache.
- `server/src/routes/grades-sub/helpers.ts` — `resolveCurrentTerm()` reads the
  context; output unchanged.
- `server/src/routes/grades-sub/dashboard.ts` — `GET /api/grades/dashboard`
  adds `termState`, `currentDate`, `timeSource`, `upcomingTerm`.
- `server/src/routes/admin-sub/system.ts` — `GET /api/admin/settings` adds the
  same four fields inside `settings` (computed, never persisted).
- `src/lib/api.ts` — additive response types (`TermWindow`, `TermState`,
  dashboard + `SystemSettings` fields).
- `server/src/__tests__/term-context.test.ts` — 10 cases.

No write, lock, finalization, scheduler, schema, `.env`, or UI behavior changed.

## Cache behaviour

- One entry, keyed by the EnrollPro `schoolYearId` returned by the live payload.
  A cached context is never served for a different year id.
- TTL: `TERM_CONTEXT_TTL_MS = 60_000`.
- `force: true` bypasses the cache. `schoolYearId` (optional) is an expected
  EnrollPro year id; a mismatch bypasses the cache immediately. Existing callers
  pass neither, so behaviour is TTL-driven.
- Hit inside the TTL returns `source: "cached"` (fresh, `stale: false`).
- Fetch failure: last verified context for the same year returns
  `source: "cached"`, `stale: true`; otherwise `termState: "UNKNOWN"`,
  `activeTerm: null`, `source: "unknown"`. Never throws.
- Demo mode (`DEMO_TERM_MODE=true`): built from `SystemSettings.currentTerm`,
  `termState: "ACTIVE"`, `source: "db"`; no EnrollPro call.

## Active-term is not fabricated

- `termContext.ts` normalizes `activeTerm` to `T1..T4` (trim + uppercase);
  anything else → `null`. The state is taken from the payload (unknown values
  map to `UNKNOWN`). There is no `T1` default inside the read model.

## `resolveCurrentTerm()` anti-regression

- Demo path untouched.
- Live path accepts only `T1..T3` from the context, exactly like the previous
  in-function filter. This matters because SMART's Prisma `Term` enum is
  `T1..T3`; a `QUARTERS` year reporting `T4` still falls through to the DB
  fallback (`settings.currentTerm ?? "T1"`), so no existing caller output or
  write path changes.
- The 60 s in-function cache is kept; it still resets on every resolved term
  (live or DB), so output ordering is unchanged.
- No route gained a rejection.

## Tests (10)

`server/src/__tests__/term-context.test.ts`:

- `returns the active term, preserving termState and MOCKED time source`
- `UPCOMING: activeTerm is null and upcomingTerm is TERM 1`
- `BETWEEN_TERMS: activeTerm is null and previous + upcoming are present`
- `ENDED: activeTerm is null and previous is present without upcoming`
- `UNSCHEDULED: activeTerm is null and the state is preserved`
- `returns UNKNOWN without throwing when the client fails and nothing is cached`
- `returns the last verified context for the same year as stale after a failure` (stale path)
- `calls the client only once inside the TTL`
- `refetches when the school-year id changes`
- `force bypasses the cache`

`demo-term-mode.test.ts` stays green (5 tests).

## Live verification (read-only, key never printed)

`GET /api/integration/v1/active-term` (sanitized in `active-term.json`):

| Field | Value |
|---|---|
| schoolYearId | 5 |
| schoolYearLabel | 2026-2027 |
| termFormat | TRIMESTER |
| termState | ACTIVE |
| activeTerm | T1 |
| currentDate | 2026-06-10 |
| timeSource | MOCKED |

Time Machine is on in EnrollPro (effective date 2026-06-10 while the host clock
is 2026-12-10). The read model preserves `MOCKED`; no local clock is used for
term data.

## UNKNOWNs

- None observed at runtime. The failure path is covered by the two failure
  tests; the live endpoint answered on the first try.
- The UI does not consume the new fields yet (FIX-03c), so no visual change.

## PM2

`pm2 restart server` → online, `↺` 2 → 3, `GET /api/health` → `{"status":"ok"}`,
last 200 log lines contain no new error-level entries. Raw log:
`pm2-server.log`.
