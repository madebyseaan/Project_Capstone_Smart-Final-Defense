# FIX-07b audit — ATLAS teaching-load change history

| Field | Value |
|---|---|
| Commit | `1d933fc` (base `0cd1721`) — **local, not pushed** |
| Audited | 2026-12-16 by the orchestrator session |
| Verdict | **CONDITIONAL — gates green, one logic defect (FIX-07b2) before push** |
| Scope | read-only history tables + sync + API + admin page |

## Verified

| Check | Result |
|---|---|
| Files | schema + migration, `atlasAssignmentChanges.ts`, coordinator hook, admin route, UI page/nav, api, tests, spec, evidence; no `auth.ts`/`ecosystem.config.cjs`/`atlasSync.ts` | **PASS** |
| Migration | additive 2 tables + indexes, applied to both DBs; 36 rows + 1 cursor | **PASS** |
| Read-only | grep: no ClassAssignment/Grade/Enrollment/Schedule/Cover writes in the module; ClassAssignment 789 total / 128 active before and after | **PASS** |
| Mapping | base+grade (`AP`+G9→`AP9`), exact fallback only when suffixed missing; sectionExternalId→enrollproSectionId; faculty id→employeeId + externalId fallback; unresolved stored; `facultyId:null` removal | **PASS** |
| Live feed | 36 rows stored (feed now 36, ids 1..36), 19 unique classes, cursor 36 | **PASS** |
| Cursor / replay / gap / fail-soft | tests + coordinator try/catch; no cursor advance on fetch failure | **PASS** |
| API | `authenticateToken` + `authorizeRoles("ADMIN","REGISTRAR")`; limit ≤ 200 | **PASS** |
| Typecheck / root build / server build / lint | 0 / 0 / 0 / 0 errors (1445 warnings) | **PASS** |
| Full suite (checker re-run) | **1336 passed / 77 skipped / 0 failed** | **PASS** |
| Playwright (checker re-run) | `admin-load-history.spec.ts` 1 passed | **PASS** |
| PM2 / health | online, `ok`, no new error lines, `[AtlasLoadHistory]` line present | **PASS** |

## The defect — false `TEACHER_MISMATCH` on superseded rows

The module compares **every** stored row to the *current* active assignment. Live data (probe):

| Measure | Value |
|---|---|
| Rows stored | 36 |
| Rows flagged `TEACHER_MISMATCH` | **12** |
| Of those, superseded (a later row exists for the same section+subject) | **12 / 12** |
| Latest row per class vs active assignment | **19 / 19 match, 0 mismatch** |
| Stored rows that are genuine current mismatches | **0** |

So the 12 red badges in the admin page are normal history (a class that changed teacher twice), not
discrepancies. The UI (`LoadHistory.tsx`) renders any non-null discrepancy as a destructive badge, so
the page shows 12 false alarms.

**Fix direction:** classify only the **latest** row per `(sectionId, subjectId, schoolYearLabel)`
against the active assignment; superseded rows get `discrepancy = null` (unresolved rows keep their
`UNRESOLVED_*`). Recompute after each poll so existing rows self-heal on the next sync (36 rows,
cheap). Full spec: `FIX-07b2-latest-row-discrepancy.md`.

## Not pushed

`1d933fc` + these docs are local (ahead of `origin/main`). Push happens after FIX-07b2 is green.
