# FIX-07a2 audit — enrich existing departure reason + route test

| Field | Value |
|---|---|
| Commit | `6816ca6` (base `4be123f`) |
| Audited | 2026-12-16 by the orchestrator session |
| Verdict | **GREEN — accepted and pushed** |
| Scope | pure enrichment matrix + DB enrichment/audit + admin POST route test |

## Verified

| Check | Result |
|---|---|
| Files | `atlasDepartures.ts`, `atlasSync.ts`, `departure.ts`, 2 new tests, evidence; all inside §4 |
| Matrix (`shouldEnrichDepartureReason`) | DECEASED > RETIRED > RETIRED_OR_RESIGNED; RESIGNED/LEFT/OTHER never overwrite; no downgrade of DECEASED/RETIRED — 4/4 |
| DB enrichment | `RESIGNED → RETIRED_OR_RESIGNED`; only `departureReason` + `departureSource` change; one WARNING audit; idempotent (second call no audit); not-departed → no-op; DECEASED no downgrade |
| Loop order | `resolveAtlasServiceSeparation` runs before the departed branch; a missing date still counts `noDate` (never guessed) |
| Route test | `RETIRED` 200 stored; `RETIRED_OR_RESIGNED` 200 stored; `BOGUS` 400 no departure; teacher 403; registrar 403 |
| Typecheck / server build / root build | 0 / 0 / 0 (checker re-run) |
| Lint | 0 errors / 1440 warnings (baseline +1 test warning) |
| Full suite (checker re-run) | **1310 passed / 77 skipped / 0 failed** (168 files passed, 14 skipped) |
| Playwright | N/A — no UI change (existing admin options spec covers the dropdown) |
| PM2 / health | online, health `ok`; log `Service separations: ... enriched=1, noDate=2` then `enriched=0` on later syncs |
| Live DB probe | departures: **`RETIRED_OR_RESIGNED = 1`, `RESIGNED = 0`**; audit WARNING at 2026-12-16T13:51:30Z (`RESIGNED → RETIRED_OR_RESIGNED; dates, state, classes and login unchanged`) |

## Pushed

`6816ca6` + this audit.
