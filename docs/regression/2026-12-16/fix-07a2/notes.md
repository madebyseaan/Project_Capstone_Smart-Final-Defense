# FIX-07a2 — Enrich existing departure reason + admin route test

Date: 2026-12-16
Base: `4be123f` (doc base `31160e4`; two guardrail doc commits followed before work)

## Files changed (allowed files only)

- `server/src/lib/atlasDepartures.ts` — pure `shouldEnrichDepartureReason(stored, resolved)`
- `server/src/lib/atlasSync.ts` — select `departureReason`, map already-departed users, enrich in the
  separation loop, WARNING audit, `enriched=<n>` in summary log
- `server/src/lib/departure.ts` — `enrichRecordedDepartureReason` (updates only `departureReason`
  and `departureSource: "ATLAS"`, writes one WARNING audit row)
- `server/src/__tests__/departure-enrich.test.ts` — new (precedence matrix + DB/audit/no-downgrade)
- `server/src/__tests__/admin-departure-route.test.ts` — new (admin departure route allow-list)
- `docs/regression/2026-12-16/fix-07a2/*` — evidence
- `server/src/routes/admin-sub/departure.ts` — **no change needed** (already had `RETIRED` /
  `RETIRED_OR_RESIGNED` from FIX-07a)

## Enrichment precedence matrix

`shouldEnrichDepartureReason(stored, resolved)` — all rows pass (4 pure tests):

| resolved | stored | enrich |
|---|---|---|
| `DECEASED` | anything except `DECEASED` | yes |
| `RETIRED` | `null`, `""`, `RESIGNED`, `RETIRED_OR_RESIGNED`, `LEFT`, `OTHER`, `TRANSFERRED` | yes |
| `RETIRED` | `RETIRED`, `DECEASED` | no |
| `RETIRED_OR_RESIGNED` | `null`, `""`, `RESIGNED`, `LEFT`, `OTHER`, `TRANSFERRED` | yes |
| `RETIRED_OR_RESIGNED` | `RETIRED`, `RETIRED_OR_RESIGNED`, `DECEASED` | no |
| `RESIGNED`, `LEFT`, `OTHER` | any | no |

## Route test (`admin-departure-route.test.ts`) — 5/5 pass

- Admin POST `reason: "RETIRED"` → 200, `mode: "scheduled"`, stored `departureReason: "RETIRED"`,
  `departureState: "SCHEDULED"`, effective date matches.
- Admin POST `reason: "RETIRED_OR_RESIGNED"` → 200, stored `departureReason: "RETIRED_OR_RESIGNED"`.
- Admin POST `reason: "BOGUS"` → 400; target user has `departureEffectiveAt = null`,
  `departureReason = null`, `departureState = null`.
- Teacher token → 403; no mutation.
- Registrar token → 403; no mutation.

## DB enrichment test (`departure-enrich.test.ts`) — 9/9 pass

- `RESIGNED` → `RETIRED_OR_RESIGNED`: result `{ enriched: true, previousReason: "RESIGNED" }`;
  `departureSource` becomes `"ATLAS"`; `departureEffectiveAt`, `departureState`, `status`,
  `suspendedAt`, `suspendedBy`, `suspensionReason`, `departureRecordedBy`, `departureRecordedAt`,
  `departureSuccessors`, `deactivatedAt` all unchanged (byte-identical assertions).
- Audit: exactly 1 row, severity `WARNING`, `userName: "ATLAS"`, details include
  `RESIGNED` → `RETIRED_OR_RESIGNED`.
- Idempotent second call: `{ enriched: false }`, audit count stays 1.
- `DECEASED` stored + resolved `RETIRED`: no enrichment, source stays `ADMIN`, no audit row.
- User without `departureEffectiveAt`: no enrichment.

## Gates

See `gates.txt` and `server-suite.txt`.

- `pnpm run typecheck` — exit 0
- `pnpm -C server run build` — exit 0
- `pnpm run build` — exit 0
- `pnpm run lint` — exit 0 (0 errors; warnings only)
- `pnpm -C server test` (against `smart_test_db`) — **168 passed / 14 skipped files; 1310 passed
  / 77 skipped / 0 failed** (baseline 1296 passed / 77 skipped; +14 new tests)

## Playwright

**N/A** — no UI files changed; the existing admin options spec already covers the dropdown. The
change is backend-only (enrichment helper + route test + sync loop).

## PM2 + live verification

See `pm2-status.txt`.

- `pm2 restart server` → `online`, pid 24860, uptime 15s at capture; health
  `{"status":"ok","timestamp":"2026-12-16T13:58:09.497Z"}` (HTTP 200).
- Enrichment fired during the sync at `13:51:30Z` (ts-node-dev auto-restarted on source edit):
  - `[Departure] Enriched recorded departure reason for 1000014: RESIGNED → RETIRED_OR_RESIGNED`
  - `[AtlasSync] Service separations: applied=0, scheduled=0, already=0, enriched=1, noDate=2`
- After manual restart (`21:57:07` local / `13:57:07Z`), sync cycle #1 completed at `13:57:27Z`
  with `enriched=0` (already enriched, idempotent) and no error lines after restart (all logged
  integration errors are timestamped `<= 13:25Z`, pre-restart).
- Live audit row: id `cmxq6venw005a9gvexsogfwg9`, action `UPDATE`, user `ATLAS` / `SYSTEM`,
  target `Teacher departure reason enriched by ATLAS: 1000014 (RESIGNED → RETIRED_OR_RESIGNED)`,
  details `Updated departureReason RESIGNED → RETIRED_OR_RESIGNED; dates, state, classes and login
  unchanged.`, severity `WARNING`, targetId `cmwx7cni3000sr4ve922xbvsh`, createdAt
  `2026-12-16T13:51:30.812Z`.

## Live DB counts (`departureEffectiveAt IS NOT NULL`)

| departureReason | count |
|---|---:|
| `RETIRED_OR_RESIGNED` | 1 |
| `RESIGNED` | 0 (absent) |

Read-only Prisma probe output:
`COUNTS=[{"_count":{"_all":1},"departureReason":"RETIRED_OR_RESIGNED"}]`

## Unknowns / notes

- None for behavior. Note: the manual `pm2 restart` occurred after the ts-node-dev auto-restart
  had already run the enrichment sync, so the post-restart sync correctly logged `enriched=0`;
  the `enriched=1` line and the live DB/audit prove the enrichment happened.
- Doc base `31160e4` vs actual branch base `4be123f` (two guardrail docs committed between).
- No schema change, no `.env` edit, no UI change, no external writes.
