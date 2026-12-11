# Full gap audit — 2026-12-11

| Field | Value |
|---|---|
| HEAD | `26be722` (freeze + audit) |
| Method | Code read, contract comparison, read-only DB probe, working-tree check |
| Verdict | Code freeze is **green and stable**. The remaining gaps are **deployment, demo data, and deferred scope** — not regressions. |

## A. Before Monday (must decide)

| # | Gap | Evidence | Impact | Action |
|---|---|---|---|---|
| A1 | **Active year has almost no grade/attendance data** | 2026-2027: **1 grade** (T1), **0 attendance**, 122 enrolled, 128 class assignments. 2025-2026: 4,077 grades. | A live demo of class records/attendance/SF9 on the current year looks empty; the E2E specs skip for this reason. | Seed demo grades + attendance for 2026-2027, or demo the previous year read-only. Decide before the run-through. |
| A2 | **SF1 Excel template missing** | `server/School Form 1 (SF 1) School Register.xlsx` absent (also absent from `server/assets/forms/`). | Excel download returns `503 SF1_TEMPLATE_MISSING`; the on-screen SF1 is correct. | Place the DepEd workbook on the demo machine, or accept the 503 and print on-screen. |
| A3 | **Migration deployment** | `Section.isPlaceholder`, `Enrollment.exitReason`, `Enrollment.exitEffectiveDate`; history drift (`migrate dev` offers a reset). | A reset would wipe data. | Backup → `prisma migrate deploy` (never `migrate dev`/`reset`) → restart → health check. |
| A4 | **Working tree dirty** | `docs/regression/2026-12-09/fix-04/on-leave-row.png` modified by a Playwright rerun. | Freeze is not byte-exact. | `git checkout --` that png (the spec rewrites it on every run), or commit it deliberately. |

## B. Contract gaps still open (code)

| # | Gap | Evidence | Severity |
|---|---|---|---|
| B1 | Scheduler locks terms from the **local clock** when EnrollPro is unreachable | `server/src/index.ts:425-439`; `getTermContext` is not used in the scheduler | Medium — could lock a term on stale local dates during an outage |
| B2 | ATLAS EMPTY confirmation is **time-based only** (20 min), not keyed to `(state, assignments.length, version)` | `atlasSync.ts` (`atlasEmptyLoadSeenAt` only) | Medium — the contract's tuple rule is not implemented |
| B3 | EOSY finalization has **no term-state gate** | `registrar/eosy.ts` checks DRAFT grades only | Medium — deferred product decision |
| B4 | SMART does **not expose** `GET /api/integration/smart/back-subjects` | `routes/integration.ts` has sync-grades and sf10-grades only; `enrollproClient` still **pulls** EP's feed | Medium — the EnrollPro contract direction is unmet |
| B5 | AIMS **weights** are cached/displayed, no recompute policy | `aims:weights` cache; grade math unchanged | Medium (plan 5.2) |
| B6 | `aimsCourseId` is **not cleared** on a 404/archived course | `aimsScoreSync.ts` logs only | Low (plan 5.3) |
| B7 | Rollover webhook dedupe TTL is **10 min**, plan asks to verify a 30-min retry window | `rolloverWebhook.ts` `DEDUPE_TTL_MS = 10 * 60 * 1000` | Low–medium (duplicate processing after 10 min) |
| B8 | `Student.enrollproId` not updated when an existing LRN-matched learner is renumbered | `enrollproSync.ts:1125` sets only when null | Low |
| B9 | `skippedFutureTerm` missing from the SSE `SYNC_COMPLETE` payload and the single-course AIMS response | `syncCoordinator.ts:609`, `grades-sub/aims.ts:612` | Low — rows skipped and logged, counts not surfaced |

## C. Carried plan items (explicitly deferred)

| # | Item | Status |
|---|---|---|
| C1 | Duplicate-learner merge (plan 2.3) | Open — LRN conflicts are logged and skipped for manual review |
| C2 | Reprint versioning/watermark (4.3) | Not started |
| C3 | Section-move effective date + SF9/SF5 split (3.3 / D2) | Blocked externally (no EnrollPro move date) |
| C4 | QUARTERS / T4 (4.4 / D7) | Held; write gate fails closed with `UNSUPPORTED_FORMAT` |
| C5 | Mass-change alert (1.2) | Partial — only the ATLAS contradiction audit exists |
| C6 | SF4 generator | Not built — template type only |

## D. UX / observability

| # | Gap | Impact |
|---|---|---|
| D1 | Class-record page has **no term banner** (dashboard + admin only) | A blocked save is explained only by the 423 toast |
| D2 | On-leave details are **admin-only** | Registrar/teacher cannot see the leave window/reason |
| D3 | `UNSUPPORTED_FORMAT` has no banner state | If EnrollPro switches to QUARTERS, writes block silently until a save |
| D4 | A recorded exit cannot be **corrected in the UI** | The dialog only shows for `ENROLLED`; the API allows re-recording as DROPPED |
| D5 | Evidence file names are only in the `title` tooltip | Not visible on touch devices |
| D6 | SMART Buddy (assistant/tour) has **no tests** | Pre-existing feature, outside this wave |

## E. Tech / deployment

| # | Gap | Impact |
|---|---|---|
| E1 | Migration history drift (28 DB migrations absent locally; `20261130140000` modified) | `migrate dev` wants a reset; use hand-written + `deploy` |
| E2 | Lint: **1,414 warnings** (0 errors) | Noise; not a blocker |
| E3 | E2E `admin-on-leave.spec.ts` writes a **tracked screenshot** each run | Dirties the tree (A4); write to `test-results/` instead |
| E4 | `AGENTS.md` file map is stale (e.g. `TeachingLoad.tsx` does not exist) | Onboarding confusion only |
| E5 | No fresh-machine install proof for the migrations | A new deployment may miss the squashed baseline |

## F. Edge cases documented, not fixed

- `GRADUATED` + sectionless routes to the placeholder but keeps `GRADUATED → ENROLLED` (no such row live).
- Between-terms grade writes are denied even with an approved edit request (contract-correct, operationally strict).
- AIMS `aims-sync` gates on "a term is active", not each row's term; future rows are now skipped (FIX-06), earlier rows still import.
- `meta.total` parity for Not-Returning rows is untested beyond the live sample.
- The E2E teacher account has **no advisory section** in 2026-2027 (10 advisory specs skip); the defense account must be checked.

## Recommended order

**P0 (before Monday):** A1 demo data · A2 SF1 template · A3 migration/backup · A4 clean tree · verify the defense teacher has an advisory.

**P1 (after the defense):** B1 scheduler fail-closed · B2 ATLAS tuple · B4 back-subjects route · B3 EOSY policy.

**P2:** B5–B9, C1–C6, D1–D5, E1/E3.

## Evidence commands

- DB: `Grade`/`Attendance` counts for 2026-2027 (1 / 0); 2025-2026 grades 4,077.
- Code: `index.ts:425`, `atlasSync.ts` EMPTY block, `routes/integration.ts`, `aimsScoreSync.ts:503`, `rolloverWebhook.ts:41`.
- Tree: `git diff --stat` → one PNG.
- Contract: `docs/handoffs/2026-12-08/*`, `REALIGNMENT_PLAN_2026-12-05.md` §1–5.
