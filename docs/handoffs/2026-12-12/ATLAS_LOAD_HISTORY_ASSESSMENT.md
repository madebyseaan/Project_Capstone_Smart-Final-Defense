# ATLAS load-history note — assessment

| Field | Value |
|---|---|
| Source | `SMART-NOTE-LOAD-HISTORY-01.md` (ATLAS, 2026-12-09) |
| Assessed | 2026-12-12 |
| Verdict | **No contract break.** Two additive gaps: retired-vs-resigned fidelity, and the new change-history feed is unconsumed. Neither blocks Monday. |

## What ATLAS added

1. `GET /faculty-assignments/assignment-changes` — an explicit, cursor-paged feed of teaching-load
   ownership changes: previous teacher, new teacher (null = removed), `reason`, `category`, `changedAt`,
   `batchKey`. History starts 2026-12-09; hold-back 150 s; dedupe by `id`; contract v3.
2. `facultyStatusReason` (`RETIRED`/`RESIGNED`/null) and `facultyStatusLabel`
   (`Retired`/`Resigned`/`Retired / Resigned`) on the existing faculty feed; a departure `reason` may
   now be `RETIRED`.

## Live evidence (read-only, 2026-12-12)

| Probe | Result |
|---|---|
| `/faculty?schoolId=1&includeStale=true` | 66 rows: 58 ACTIVE, 4 DROPPED_FROM_ROLLS, 3 ON_LEAVE, **1 RETIRED_RESIGNED** |
| That row | `serviceReason` null, `facultyStatusReason` null, `facultyStatusLabel` = **"Retired / Resigned"** |
| `/faculty-assignments/assignment-changes?schoolId=1&schoolYearId=5&limit=5&order=asc` | `source.contractVersion=3`, 5 rows, `nextCursor=5`, `paging={holdBackSeconds:150, dedupeBy:"id"}` |
| Sample rows | `MANUAL_REASSIGNMENT` (AP, FIL, SCI_BIO) with previous → new teacher |

## What SMART does today

| Area | Code | Behavior | Gap |
|---|---|---|---|
| ATLAS separation reason | `atlasSync.ts:96-110` | `RETIRED_RESIGNED` → **`RESIGNED`**, ignores `facultyStatusReason` | Retired is shown as Resigned; the combined label is lost |
| ATLAS departure `reason` | `atlasDepartures.ts:86-90` | accepts `RESIGNED`/`LEFT`; anything else → `OTHER` | `reason: RETIRED` becomes "Other" |
| Labels | `departure.ts:48-56` | Resigned / Deceased / Transferred / Left / Other | no Retired, no "Retired / Resigned" |
| Admin manual entry | `TeacherDepartures.tsx:163-166` | Resigned / Other departure / Deceased / Other | cannot record Retired |
| Change-history feed | — | not consumed | the explicit "why a class changed teacher" data is unused |
| Contract version | — | no ATLAS `contractVersion` validation | additive v3 is safe (no break) |

## Impact

- **No break, no crash, no regression.** The existing effective-load sync still reconciles ownership;
  the new fields are additive. `reason: RETIRED` is recorded as `OTHER`, which is wrong but safe.
- **Fidelity:** the one retired/resigned teacher displays as "Resigned" instead of
  "Retired / Resigned". If the defense shows the admin departures page, that is visibly imprecise.
- **Opportunity:** the change feed is the explicit-event answer to the original incident
  (a class vanished without a reason). Consuming it would let SMART explain each reassignment instead
  of diffing the load.

## Recommendation

**Before Monday (optional, small):** FIX-07a — retired-vs-resigned fidelity.
No schema change (`User.departureReason` is a string):

- add `RETIRED` and `RETIRED_OR_RESIGNED` to `DepartureReason`;
- map `facultyStatusReason` first (`RETIRED` → RETIRED, `RESIGNED` → RESIGNED), fall back to the
  `facultyStatusLabel` text when the reason is null;
- accept `reason: RETIRED` in `normalizeDepartureReason`;
- add labels and the admin dropdown options;
- tests + full suite + targeted Playwright; re-freeze.

**After the defense:** FIX-07b — consume `assignment-changes`.
Design sketch: cursor in `SystemSettings` (or a small table), `since`/`nextCursor`, `holdBackSeconds`
from `paging`, dedupe by `id`, persist the change rows (or audit them), and surface a class-history
view for admin/registrar. New cursor + idempotency + replay tests; not a 1-hour change.

## Decision

- If the retired label matters for the demo → run FIX-07a, then re-run `verify` + the targeted spec.
- If not → freeze stands; document this note as post-defense work.
