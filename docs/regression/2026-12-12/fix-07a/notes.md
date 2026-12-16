# FIX-07a — Retired vs resigned fidelity — evidence

| Field | Value |
|---|---|
| Date | 2026-12-12 |
| Base HEAD | `4e0a1b803e3383bb8ca374c7aeced6113ec2db8d` (includes `a90da22`) |
| Head | working tree, **uncommitted** — other in-flight work shares this checkout |
| Scope | reasons/labels only; no schema, no sync-ownership change |

## Files changed

| File | Change |
|---|---|
| `server/src/lib/atlasDepartures.ts` | `DepartureReason` + `RETIRED` / `RETIRED_OR_RESIGNED`; `normalizeDepartureReason` accepts both; contract comment |
| `server/src/lib/atlasSync.ts` | `resolveAtlasServiceSeparation` precedence (DECEASED > `facultyStatusReason` > `serviceReason LEFT` > combined bucket) |
| `server/src/lib/departure.ts` | `reasonLabel` exported; `Retired`, `Retired / Resigned` |
| `src/pages/admin/TeacherDepartures.tsx` | two new `<option>`s |
| `server/src/routes/admin-sub/departure.ts` | **authorized addition** (user approved mid-session): POST allowlist + reason cast accept `RETIRED`, `RETIRED_OR_RESIGNED` |
| `server/src/__tests__/atlas-service-separation.test.ts` | matrix extended (8 new cases + status-set guard) |
| `server/src/__tests__/retired-reason.test.ts` | new — normalize + labels |
| `e2e/teacher-departures-retired.spec.ts` | new — read-only admin spec |

## Matrix result (contract §6.5)

| Case | Expected | Got | Verdict |
|---|---|---|---|
| RETIRED_RESIGNED + facultyStatusReason RETIRED | RETIRED | RETIRED | pass |
| RETIRED_RESIGNED + facultyStatusReason RESIGNED | RESIGNED | RESIGNED | pass |
| RETIRED_RESIGNED + null + label "Retired / Resigned" | RETIRED_OR_RESIGNED | RETIRED_OR_RESIGNED | pass |
| RETIRED_RESIGNED + null + label "Retired/Resigned" | (spacing variant) | RETIRED_OR_RESIGNED | pass |
| RETIRED_RESIGNED + null + no label | RETIRED_OR_RESIGNED | RETIRED_OR_RESIGNED | pass |
| RETIRED_RESIGNED + serviceReason DECEASED | DECEASED | DECEASED | pass |
| RETIRED_RESIGNED + serviceReason LEFT (no statusReason) | LEFT | LEFT | pass |
| SEPARATED + null reason | OTHER | OTHER | pass |
| SEPARATED + unknown facultyStatusReason | not RETIRED | OTHER | pass |
| DROPPED_FROM_ROLLS | doc string ends with `OTHER` (unchanged) | **LEFT** | see discrepancy 2 |
| missing / invalid serviceEffectiveDate (all of the above) | null | null | pass |
| non-separation statuses (ACTIVE / ON_LEAVE / TRANSFERRED / RETIRED) | null | null | pass |

12 / 12 executable cases pass; 1 doc row contradicted by existing code (left as-is on purpose).

`resolveAtlasServiceSeparation` + `retired-reason`: **23 tests passed** (2 files).

## Labels

| Stored value | Label |
|---|---|
| `RETIRED` | `Retired` |
| `RETIRED_OR_RESIGNED` | `Retired / Resigned` |
| `RESIGNED` | `Resigned` (unchanged) |
| `LEFT` | `Left` (unchanged) |
| `DECEASED` | `Deceased` (unchanged) |
| `TRANSFERRED` | `Transferred` (unchanged) |
| `OTHER` | `Other` (unchanged) |
| unknown / null | `Departed` (unchanged) |

## Admin UI

`e2e/teacher-departures-retired.spec.ts` — 1 passed. Reason select values contain
`RETIRED`, `RETIRED_OR_RESIGNED`, plus the unchanged `RESIGNED`, `LEFT`, `DECEASED`,
`OTHER`; labels contain `Retired` and `Retired / Resigned`. No submit, no console or
API problems.

## Anti-regression

- DECEASED still wins over every retired/resigned signal (explicit test with all three fields set).
- A separation without `serviceEffectiveDate` (or with an invalid one) still returns `null` and logs
  `… has no serviceEffectiveDate — departure skipped`; the live rig logged exactly that for the two
  `DROPPED_FROM_ROLLS` faculty in the window.
- No backfill: stored `departureReason` values are untouched; only new recordings use the new values.
- Separation status set unchanged.

## Live row (contract §1)

ATLAS payload for the lone `RETIRED_RESIGNED` row — `serviceReason: null`,
`facultyStatusReason: null`, `facultyStatusLabel: "Retired / Resigned"` — now maps to
`RETIRED_OR_RESIGNED` and would be stored/displayed as **Retired / Resigned** instead of
"Resigned" (proven by the unit matrix; not observed on a write: FIX-07a does not backfill, so an
already-stored row keeps whatever it has). After the final restart ATLAS was online and the
separation pass reported `applied=0, scheduled=0, already=0, noDate=2` — the two dated-missing
rows were the `DROPPED_FROM_ROLLS` faculty 3 and 20, skipped as before; no `RETIRED_RESIGNED`
separation appeared in that matched set (`matched=46` of 66 candidates).

## Discrepancies / unknowns for the orchestrator

1. **Admin POST allowlist — resolved.** `server/src/routes/admin-sub/departure.ts` originally
   validated against a local `REASONS` set without the new values, so the new select options would
   have returned 400. That file is outside the §4 allowed list; the gap was reported and the user
   authorized patching it in this session. `REASONS` and the `reason as …` cast now include
   `RETIRED` and `RETIRED_OR_RESIGNED`; all other files remain within the §4 list.
2. **`DROPPED_FROM_ROLLS` matrix row vs current code.** The doc says `OTHER` "(unchanged)"; the code
   (and `mapEpServiceReason`, and the existing test) map it to `LEFT`. §0 priority 1 (anti-regression)
   and §2.7 (existing LEFT rows/tests unchanged) outrank that row, so `LEFT` was preserved and the
   existing test was kept, with a comment.
3. **Function name drift.** The doc says `mapAtlasServiceSeparation`; the function in
   `atlasSync.ts` is `resolveAtlasServiceSeparation`. The allowed file is right, so that one was edited.
4. **Label match is equality, not substring.** §6.2 prescribes
   `…toLowerCase() === "retired / resigned"` (with `\s*` around the slash); the matrix row says
   "contains". Equality was implemented (anchored, case-insensitive, spacing-tolerant) so a label like
   "Not Retired / Resigned" cannot be misread.
5. **`serviceReason: "RETIRED"`** is not in the matrix. It is not promoted to `RETIRED`; on
   `RETIRED_RESIGNED` it lands on `RETIRED_OR_RESIGNED`, on `SEPARATED` on `OTHER` (invariant 3: never guess).
6. **Full server suite is not 0 failed** — 5 pre-existing red tests in `aims-sync.test.ts` from the
   parallel AIMS work in this tree; they fail in isolation and import none of FIX-07a's modules.
   Everything else: 1286 passed / 77 skipped. See `server-suite.txt`.
7. **PM2 daemon was empty** at session start (no `server`/`client` process), so the rig was
   bootstrapped with `pm2 start ecosystem.config.cjs --only server,client`. The server was restarted
   after the core fix and again after the route allowlist patch; the final window in `pm2-status.txt`
   is from the last restart (ATLAS online: separation pass ran, `noDate=2` for two `DROPPED_FROM_ROLLS`
   faculty; no `RETIRED_RESIGNED` separation was in that matched set, so the live row's new label is
   established by the unit map only). AIMS was down (host timeout) — external, pre-existing.

## Evidence files

- `gates.txt` — typecheck / server build / root build / lint, all exit 0 (lint: 0 errors, 1429 warnings)
- `server-suite.txt` — full suite summary + failure attribution
- `playwright.txt` — `teacher-departures-retired.spec.ts`, 1 passed
- `pm2-status.txt` — online, health 200, restart #1, 0 error-pattern lines after restart
