# PLAN: ATLAS Rollover Year-Cache Fix — 2026-12-05 Incident

**Status:** IMPLEMENTED (2026-12-05) — code and automated gates complete; G5/G6 live-rollover evidence pending.
**Baseline:** `19a93e0`, clean working tree at plan time (verified).
**Incident:** ATLAS teaching-load sync failed twice during an EnrollPro school-year rollover, then recovered automatically.
**Prime directive:** NO REGRESSION. Preserve every fail-closed guard. No writes to EnrollPro/ATLAS. No schema changes. No change to grade, lock, finalization, or SF-form behavior.

---

## 1. Incident summary

| Item | Value |
|---|---|
| Date | 2026-12-05 |
| Window | 11:09:15–11:15:56 PHT (03:09:15–03:15:56 UTC) |
| Systems | SMART ↔ EnrollPro ↔ ATLAS |
| Trigger | EnrollPro rolled `2024-2025` → `2025-2026` (EnrollPro year id 3 → 4) |
| Symptom | ATLAS teaching load failed for 2 consecutive cycles; CRITICAL audit entry; automatic recovery 6m35s later |
| Data impact | No assignments written during failures. Recovery applied 128 assignments, deleted 0. No teacher logins in the window (one registrar login at 11:09:44). |
| Verdict | SMART cache-invalidation bug, not an ATLAS outage. ATLAS mirrored year 4 ~0.3s after SMART archived the outgoing year. |

---

## 2. Confirmed evidence (checked, not inferred)

### 2.1 Database / audit trail

- `AuditLog` CRITICAL at `2026-12-05T03:11:07.302Z`:
  `ATLAS teaching load failing for 2 consecutive sync cycles (schoolYearId=3, source=runtime-context): ATLAS active year 3 != EnrollPro active year 4 - partial rollover; teaching load not applied. Teachers will show no classes until this recovers.`
- `AuditLog` INFO at `2026-12-05T03:15:54.414Z`:
  `ATLAS teaching load recovered after 2 failed cycle(s) (schoolYearId=4, state=POPULATED, assignments=128).`
- `AuditLog` rollover at `2026-12-05T03:09:16.894Z`:
  `School Year Rollover: 2024-2025 → 2025-2026` — `Previous year 2024-2025 fully finalized — archived cleanly. New year 2025-2026 activated.`
- `SchoolYear` archive timestamp: `2024-2025` archived at `2026-12-05T03:09:16.861Z`; `2025-2026` is `ACTIVE` with `externalId=4`.

### 2.2 Sync history

| Started (UTC) | Completed (UTC) | Status | ATLAS result |
|---|---|---|---|
| 03:08:18.433 | 03:08:25.734 | SUCCESS | 0 errors, year 3 |
| 03:09:15.728 | 03:09:20.953 | SUCCESS | `ATLAS active year 3 != EnrollPro active year 4 - partial rollover` |
| 03:11:05.796 | 03:11:07.427 | SUCCESS | same mismatch |
| 03:15:51.389 | 03:15:56.447 | SUCCESS | 0 errors, `created=128`, year 4 |

`SyncHistory.status` remains `SUCCESS` because the ATLAS step failure is stored in `atlas.errors`, not the top-level `error`. This is a separate observability gap (see §11).

### 2.3 ATLAS-side timestamps (read-only query)

`GET /faculty-assignments/effective?schoolId=1&schoolYearId=4`:

```
initializedAt: 2026-12-05T03:09:16.948Z
isActiveSchoolYear: true
state: POPULATED
assignments: 128
```

`GET /runtime/context?schoolId=1&verifyUpstream=true`:

```
activeSchoolYearId: 4
activeYearDrift.status: aligned
activeYearDrift.mirrorSyncedAt: 2026-12-05T03:09:17.158Z
evidence[section_mirror].timestamp: 2026-12-05T03:09:17.021Z
evidence[school-year-mirror].timestamp: 2026-12-05T03:09:17.158Z
```

Conclusion: ATLAS was aligned to year 4 by **03:09:17.158Z**, before the second sync at 03:11:05Z.

### 2.4 Runtime logs

PM2 `server-error.log` contains the same mismatch at:

- `2026-12-05T03:09:20.420Z`
- `2026-12-05T03:11:07.169Z`

No `[AtlasYear] runtime/context unavailable` or discovery-probe warnings at either time. At 03:09 the year could have been served from the module cache or resolved fresh just before ATLAS's mirror completed. At 03:11 it can only have come from the module cache: ATLAS had been aligned since 03:09:17.158Z, and no other invalidation path ran.

---

## 3. Root cause (confirmed)

### 3.1 The fail-closed guard is correct

`assertYearAlignment()` in `server/src/lib/atlasSync.ts:228-236` compares the resolved ATLAS active year against the EnrollPro active year. A mismatch means one side has rolled and the other has not. The guard throws before any assignment is applied. This is intentional and must remain.

### 3.2 The ATLAS active-year cache survived the rollover

`resolveAtlasSchoolYear()` caches its result in a module-level `cachedAtlasSY` for **5 minutes**:

- TTL: `server/src/lib/sync/httpClient.ts:334` (`ATLAS_SY_CACHE_TTL_MS = 5 * 60 * 1000`)
- Cache hit: `httpClient.ts:445-451`
- Invalidation: `httpClient.ts:363-366` (`invalidateAtlasSchoolYearCache`)

Only two production paths call `invalidateAtlasSchoolYearCache()`:

- `server/src/lib/atlasSync.ts:569` — only when the effective-load fetch returns `inactive`
- `server/src/lib/teacherSync.ts:473` — only when the teacher's effective-load fetch returns `inactive`

In `runAtlasSync`, the mismatch guard throws **before** the effective-load fetch, so the `atlasSync` self-heal never runs. `teacherSync` has no alignment guard at all; its self-heal only triggers when its effective-load fetch returns `inactive`, and it may instead read the cached year-3 load.

### 3.3 The rollover path clears only EnrollPro caches

`processRolloverEvent()` in `server/src/routes/integration-sub/rolloverWebhook.ts:168-171` clears:

- `invalidateSchoolYearCache()` — SMART's `SystemSettings`/`SchoolYear` cache
- `invalidatePrefix("enrollpro:schoolYear:")` — EnrollPro year entries in `syncCache`

It does **not** clear:

- `cachedAtlasSY` / `cachedAtlasSYAt` in `sync/httpClient.ts`
- `atlas-teaching-load:*` entries in `syncCache`

The ATLAS year cache is a separate module-level cache, so the webhook's stated contract ("drop school-year caches") is incomplete.

### 3.4 The sequence that produced the two failures

1. `03:08:18Z` — a clean cycle resolved ATLAS year 3; the 5-minute resolution cache held year 3.
2. `03:09:15.728Z` — a sync started while the rollover was committing.
3. `03:09:16.861Z` — `2024-2025` archived; `2025-2026` activated.
4. `03:09:16.948Z`–`03:09:17.158Z` — ATLAS initialized and mirrored year 4.
5. The sync resolved EnrollPro year 4, then read ATLAS year 3 (from the cache or a fresh resolve that landed just before the mirror). `assertYearAlignment` threw. Failure 1.
6. `03:11:05Z` — the next cycle still read the cached year 3, even though ATLAS had been aligned for ~2 minutes. Failure 2 → CRITICAL.
7. `03:15:51Z` — the 5-minute cache had expired; the sync re-resolved year 4 and recovered.

The second failure is entirely cache-induced. The first failure is a rollover-window resolution: the sync started before SMART archived the outgoing year, and it read EnrollPro year 4 while its ATLAS year was still 3. Fix A removes the stale value before the Atlas step; Fix B covers the case where the Atlas step still lands before ATLAS's mirror completes.

### 3.5 Why ATLAS is not at fault

ATLAS mirrored year 4 at `03:09:17.158Z`, about **297 ms** after SMART archived `2024-2025` at `03:09:16.861Z`. There is no evidence of ATLAS lag, an ATLAS outage, or a bad ATLAS payload. The failure came from SMART serving a stale local year id.

Recurrence: the same `MISMATCH` escalation fired at the previous 2→3 rollover on `2026-12-02T13:55:26.963Z` (21:55 PHT), so this is not a one-off.

---

## 4. Goals and non-goals

### Goals

1. Ensure the ATLAS active-year cache is dropped when the active school year changes, before any ATLAS step reads it.
2. If a stale resolution still reaches the mismatch guard, re-check the live ATLAS active year **once** before failing.
3. Prevent a teacher login from applying an old-year ATLAS teaching load under the new-year label.
4. Keep all existing fail-closed behavior: no assignment writes when the years genuinely disagree.
5. Add regression tests that encode the incident.

### Non-goals

- No change to the `2 consecutive failures → CRITICAL` escalation threshold.
- No change to `SyncHistory.status` or dashboard freshness semantics (Dec 4 commitment; separate follow-up).
- No change to the 5-minute ATLAS year cache TTL.
- No change to ATLAS discovery probe order or limits.
- No writes to EnrollPro/ATLAS; no schema or migration changes.
- No grade, lock, finalization, or SF-form changes.

---

## 5. Proposed fix overview

| Fix | Priority | What | Why |
|---|---|---|---|
| **A** | P0 | Clear the ATLAS year cache when `ensureSchoolYearFromEnrollPro` detects an active-year change | Removes the stale value before the Atlas step in the unified sync |
| **B** | P0 | On a year mismatch, re-check the live ATLAS runtime context once; if it matches EnrollPro, continue; otherwise fail closed and leave the cache cold | Covers in-flight syncs, manual Atlas-only runs, concurrent cache writes, and any missed invalidation |
| **C** | P1 | Apply the same alignment check in `teacherSync` before the ATLAS teaching-load block | Prevents a teacher login from writing old-year ownership under the new label |
| **D** | P2 | Also clear the ATLAS year cache and `atlas-teaching-load:*` in the rollover webhook | Makes the webhook's "drop school-year caches" contract complete; defense in depth |

Fixes A and B are independent. A fixes the observed path; B is the safety net. C closes a separate write path. D is cheap and consistent but not required if A+B ship.

---

## 6. Detailed implementation

### 6.1 New helper: `server/src/lib/atlasYearAlignment.ts`

A small, dependency-injected helper keeps the retry logic testable without Prisma or HTTP.

```ts
export interface AtlasYearRef {
  id: number;
  source: string;
}

export interface AtlasYearAlignmentDeps {
  /** One cache-bypassing lookup of ATLAS's live active year. */
  resolveFresh: () => Promise<AtlasYearRef | null>;
  /** Drop the cached active-year resolution. */
  invalidate: () => void;
}

export type AtlasYearAlignmentResult =
  | { aligned: true; year: AtlasYearRef; refreshed: boolean }
  | { aligned: false; year: AtlasYearRef | null; refreshed: boolean };

export async function alignAtlasYear(
  current: AtlasYearRef,
  enrollProYearId: number,
  deps: AtlasYearAlignmentDeps,
): Promise<AtlasYearAlignmentResult> {
  if (current.id === enrollProYearId) {
    return { aligned: true, year: current, refreshed: false };
  }

  deps.invalidate();

  let fresh: AtlasYearRef | null = null;
  try {
    fresh = await deps.resolveFresh();
  } catch {
    fresh = null;
  }

  if (fresh?.id === enrollProYearId) {
    return { aligned: true, year: fresh, refreshed: true };
  }

  // Never pin a known mismatch for the next cycle.
  deps.invalidate();
  return { aligned: false, year: fresh, refreshed: true };
}
```

A convenience wrapper uses the live runtime context. Use a dynamic import so the pure helper test does not load the HTTP module:

```ts
export async function alignAtlasYearWithRuntime(
  current: AtlasYearRef,
  enrollProYearId: number,
): Promise<AtlasYearAlignmentResult> {
  const {
    ATLAS_REQUEST_TIMEOUT_MS,
    getAtlasRuntimeContext,
    invalidateAtlasSchoolYearCache,
  } = await import('./sync/httpClient');

  return alignAtlasYear(current, enrollProYearId, {
    resolveFresh: async () => {
      const ctx = await getAtlasRuntimeContext({
        retries: 0,
        timeoutMs: ATLAS_REQUEST_TIMEOUT_MS,
      });
      const id = Number(ctx?.activeSchoolYearId);
      return Number.isFinite(id) && id > 0
        ? { id, source: 'runtime-context' }
        : null;
    },
    invalidate: invalidateAtlasSchoolYearCache,
  });
}
```

**Design decisions:**

- **One retry only.** No loop, no recursive resolution.
- **Runtime context, not full discovery.** `/runtime/context` is the contract-compliant active-year source and one bounded call. Full discovery can probe up to 25 years at 8s each, which can exceed the 20s ATLAS step timeout (`EP_SYNC_TIMEOUT_MS` default). If the runtime context is unavailable, fail closed; the next cycle's normal `resolveAtlasSchoolYear()` can still discover.
- **Invalidate before and after a failed retry.** Before, to force a fresh lookup. After, so a genuine mismatch is not pinned for 5 minutes.
- **The effective-load fetch remains the final validator.** It checks `isActiveSchoolYear`, school id, and year id. The retry only supplies the year id; it does not bypass payload validation.

### 6.2 `server/src/lib/sync/httpClient.ts`

Add optional retry/timeout parameters to the existing, currently unused `getAtlasRuntimeContext()` (line 557):

```ts
export async function getAtlasRuntimeContext(
  opts?: { retries?: number; timeoutMs?: number },
): Promise<AtlasRuntimeContext | null> {
  try {
    const data = await atlasGet(
      `/runtime/context?schoolId=${ATLAS_SCHOOL_ID}&verifyUpstream=true`,
      opts?.retries,
      opts?.timeoutMs,
    );
    if (data?.activeSchoolYearId != null) return data;
  } catch { /* unavailable — caller fails closed */ }
  return null;
}
```

No call sites currently pass arguments, so this is backward compatible.

### 6.3 `server/src/lib/schoolYearResolver.ts` — Fix A

Inside `ensureSchoolYearFromEnrollPro()`, the active-year change is detected at line 159:

```ts
if (prevSettings?.schoolYearId && prevSettings.schoolYearId !== year.id) {
```

Add a dynamic import and cache clear at the top of that block, before `handleYearChangeRollover()`:

```ts
if (prevSettings?.schoolYearId && prevSettings.schoolYearId !== year.id) {
  // A real active-year change was detected. The ATLAS active-year cache is a
  // separate 5-minute cache; drop it before any ATLAS step can read it.
  try {
    const { invalidateAtlasSchoolYearCache } = await import('./sync/httpClient');
    invalidateAtlasSchoolYearCache();
  } catch (cacheErr: any) {
    logger.warn(
      `[SchoolYearResolver] Could not clear ATLAS year cache: ${cacheErr.message}`,
    );
  }
  ...
}
```

**Why here:**

- `runUnifiedSync()` runs the EnrollPro step (which calls `ensureSchoolYearFromEnrollPro` at `server/src/lib/enrollproSync.ts:182`) before the ATLAS step (`server/src/lib/syncCoordinator.ts:390-401`).
- This covers webhook-triggered, scheduler-detected, and manual year changes that go through the resolver.
- Manual `archiveSchoolYear` paths (`admin-sub/classAssignments.ts:622`, `admin-sub/system.ts:938`) do not go through this function; Fix B covers those.
- It only runs on an actual `schoolYearId` change, so normal 5-minute cycles are unaffected.
- The dynamic import mirrors the existing dynamic import of `./rollover` at line 162 and avoids loading `httpClient` in tests that only import `schoolYearResolver`.

**Fail-soft:** if the cache clear itself fails, log and continue. Fix B still protects the guard.

### 6.4 `server/src/lib/atlasSync.ts` — Fix B

Replace the synchronous `assertYearAlignment` (lines 228-236) with an async guard:

```ts
const assertYearAlignment = async (atlasId: number): Promise<void> => {
  if (atlasId === enrollProSchoolYearId) return;

  const alignment = await alignAtlasYearWithRuntime(
    { id: atlasId, source: atlasYearSource },
    enrollProSchoolYearId,
  );

  if (!alignment.aligned) {
    const failed = alignment.year ?? { id: atlasId, source: atlasYearSource };
    const message =
      `ATLAS active year ${failed.id} != EnrollPro active year ${enrollProSchoolYearId} - ` +
      `partial rollover; teaching load not applied`;
    markTeachingLoadFailure('MISMATCH', failed.id, failed.source, message);
    throw new Error(message);
  }

  if (alignment.refreshed) {
    logger.warn(
      `[AtlasSync] Stale ATLAS year ${atlasId} (source=${atlasYearSource}) — ` +
      `re-resolved to ${alignment.year.id} (source=${alignment.year.source})`,
    );
    atlasSchoolYearId = alignment.year.id;
    atlasYearSource = alignment.year.source;
  }
};
await assertYearAlignment(atlasSchoolYearId);
```

Two call sites must become `await`:

- `atlasSync.ts:236` — initial check
- `atlasSync.ts:577` — post-`inactive` re-resolve check

**Behavior change:** a mismatch that is only a stale cache now continues with the correct year instead of throwing. A mismatch that persists after one live check still throws, calls `markTeachingLoadFailure`, and writes no assignments. The `consecutiveFailures` counter only increments on a genuine failure.

### 6.5 `server/src/lib/teacherSync.ts` — Fix C

`teacherSync` resolves the ATLAS year at lines 159-166 but never checks it against the EnrollPro year used for writes. It then reads `getCachedEffectiveTeachingLoad(ATLAS_SCHOOL_ID, atlasSchoolYearId)` at line 465. If the cached year-3 payload is still warm and its ATLAS section ids resolve in the new year's EnrollPro section list, a login can write year-3 ownership under the year-4 label. If the section ids do not resolve, the rows are quarantined. The alignment guard makes this impossible either way.

Add after the initial ATLAS resolution:

```ts
let atlasYearAligned = true;
let atlasYearSource = 'env-fallback';
try {
  const resolvedAtlasSY = await resolveAtlasSchoolYear(/* existing args */);
  atlasSchoolYearId = resolvedAtlasSY.id;
  atlasYearSource = resolvedAtlasSY.source;
} catch {
  /* existing warning — leaves the env-default id and 'env-fallback' source */
}

const alignment = await alignAtlasYearWithRuntime(
  { id: atlasSchoolYearId, source: atlasYearSource },
  schoolYearId,
);

if (alignment.aligned) {
  atlasSchoolYearId = alignment.year.id;
  atlasYearSource = alignment.year.source;
} else {
  atlasYearAligned = false;
  const failed = alignment.year ?? { id: atlasSchoolYearId, source: atlasYearSource };
  result.errors.push(
    `ATLAS active year ${failed.id} != EnrollPro active year ${schoolYearId} — teaching load not applied`,
  );
  logger.warn(
    `[TeacherSync] ATLAS year mismatch (ATLAS ${failed.id}, EnrollPro ${schoolYearId}) — ` +
    `skipping ATLAS teaching load (fail-closed)`,
  );
}
```

Then branch before the existing faculty-match block:

```ts
if (!atlasYearAligned) {
  logger.warn('[TeacherSync] ATLAS teaching load skipped — year mismatch (fail-closed)');
} else if (!atlasMember) {
  logger.debug(...);
} else {
  // existing ATLAS effective-load + advisory-fallback block, unchanged
}
```

**What is skipped on mismatch:** the ATLAS effective load, the ATLAS `/faculty/advisers` fallback, and the ATLAS-derived `syncAdvisoryWorkloadEntry`. The EnrollPro advisory/student sync earlier in the function still runs. The global ATLAS sync recomputes the workload entry once the year aligns. This is the fail-closed behavior.

**What is not changed:** `atlasMember` matching, the effective-load cache key, the stale-assignment policy, and step 4 (EnrollPro students in teaching sections).

### 6.6 `server/src/routes/integration-sub/rolloverWebhook.ts` — Fix D

At the top of `processRolloverEvent()` (lines 168-171), after the existing cache drops:

```ts
invalidateAtlasSchoolYearCache();
invalidatePrefix("atlas-teaching-load:");
```

Add the static import:

```ts
import { invalidateAtlasSchoolYearCache } from "../../lib/sync/httpClient";
```

`invalidatePrefix` is already imported at line 31.

**Rationale:** the webhook is the earliest signal that the year is changing. Clearing the ATLAS year cache here means the first post-webhook read cannot use the outgoing year. The teaching-load prefix clear prevents a teacher login from reading the old year's cached payload. This is defense in depth; Fix A is the authoritative invalidation when the active-year change is detected.

---

## 7. Test plan

### 7.1 New unit tests — `server/src/__tests__/atlas-year-alignment.test.ts`

| # | Setup | Expected |
|---|---|---|
| 1 | `current.id === enrollProYearId` | aligned; `resolveFresh` and `invalidate` not called |
| 2 | mismatch; fresh returns matching id | aligned; `invalidate` once; `resolveFresh` once; `refreshed=true` |
| 3 | mismatch; fresh returns a different id | unaligned; `invalidate` twice; `resolveFresh` once; fresh year returned |
| 4 | mismatch; fresh returns `null` | unaligned; `invalidate` twice; no throw |
| 5 | mismatch; fresh throws | unaligned; `invalidate` twice; no throw |
| 6 | mismatch; assert call count | `resolveFresh` called at most once (no loop) |

These tests encode the incident: case 2 is the 11:11 cycle recovering once the cache is dropped.

### 7.2 Updated webhook tests — `server/src/__tests__/rollover-webhook.test.ts`

- Add `vi.mock("../lib/sync/httpClient", () => ({ invalidateAtlasSchoolYearCache: vi.fn() }))`.
- In the existing "accepts, clears year caches and triggers a forced unified sync" test, assert:
  - `invalidateAtlasSchoolYearCache` was called.
  - `invalidatePrefix` was called with `"atlas-teaching-load:"` (if Fix D includes it).
- Keep the existing `"enrollpro:schoolYear:"` assertion; both calls must coexist.

### 7.3 Optional integration test — `server/src/__tests__/rollover-lib.test.ts`

- Mock `../lib/sync/httpClient` and assert `invalidateAtlasSchoolYearCache` fires when `ensureSchoolYearFromEnrollPro` moves the active year.
- Assert it does **not** fire when the same year is re-saved.
- This file uses the real test DB; keep the mock limited to the new module.

### 7.4 Regression commands

```bash
# Targeted (after the test-DB bootstrap used by `pnpm --prefix server test`)
pnpm --prefix server exec vitest run src/__tests__/atlas-year-alignment.test.ts \
  src/__tests__/rollover-webhook.test.ts

# Required by AGENTS.md before finishing
pnpm run verify
```

`pnpm run verify` runs: typecheck + frontend build + PWA checks + server build + lint + full server test suite.

### 7.5 Manual / staging verification

- **Test DB rehearsal:** `pnpm --prefix server exec ts-node --transpile-only scripts/rehearse-rollover-chain.ts` (refuses non-`*_test` DBs; no network). Precondition: the test DB must be on the script's 2023-2024 fixture. The shared `smart_test_db` is on 2088-2089, so this script aborts by design; `rollover-lib.test.ts` covers the same `ensureSchoolYearFromEnrollPro` path and the cache-invalidation assertion.
- **Staging only:** perform one EnrollPro → ATLAS rollover with the fix deployed and confirm:
  - no CRITICAL MISMATCH audit for a transient rollover;
  - a `[AtlasSync] Stale ATLAS year ... re-resolved` warning only if the retry path fires;
  - the new year receives its teaching load;
  - no assignments are written while the years genuinely disagree.
- Do **not** run destructive rollover scripts against production.

### 7.6 Verification gates (merge blockers)

`pnpm run verify` does **not** run Playwright. Playwright, PM2 logs, and the rollover evidence checks are separate gates.

| Gate | Check | Pass criteria | Blocking |
|---|---|---|---|
| **G0** | Baseline diff: `git status --short`, `git rev-parse --short HEAD` | Only intended files changed; no unrelated edits | Yes |
| **G1** | Static/build: `pnpm run typecheck`, `pnpm run build`, `pnpm --prefix server run build`, `pnpm run lint` (or `pnpm run verify`) | Zero errors | Yes |
| **G2** | Server tests: `pnpm --prefix server test` (test-DB guard + seed + Vitest) | No new failures vs the documented baseline. Baseline has 2 pre-existing `atlas-c3-filters.test.ts` failures (reproduced on main; `docs/AUDIT_REMEDIATION_PROGRESS.md`). | Yes |
| **G3** | New tests: `atlas-year-alignment.test.ts` + updated `rollover-webhook.test.ts` | All pass | Yes |
| **G4** | Playwright main suite (split runs): `pnpm run test:e2e -- e2e/sync-partial.spec.ts` and `pnpm run test:e2e -- e2e/portals.spec.ts` | Both specs pass; no covered console/API problems | Yes |
| **G5** | PM2 log check after a rollover (command below) | No new `partial rollover` error; at most one stale-cache recovery warning per event; expected `POPULATED` load | Yes |
| **G6** | DB/audit check after a rollover: Admin → Audit Logs (`Atlas Sync` / `ClassAssignment`) + `SyncHistory.atlas.errors` | No CRITICAL MISMATCH for a transient cache mismatch; genuine mismatch still records the error | Yes |
| **G7** | Anti-regression diff review against this plan | Only the files listed in §6 plus tests and this doc; no schema/UI/grade/lock/finalization changes | Yes |

**G5 command (PowerShell, run after the next rollover or a staging rollover):**

```powershell
Get-Content "$env:USERPROFILE\.pm2\logs\server-out.log",
            "$env:USERPROFILE\.pm2\logs\server-error.log" -Tail 2000 |
  Select-String -Pattern 'AtlasSync|AtlasYear|partial rollover|ATLAS year cache'

# Equivalent PM2-native form:
# pm2 logs server --lines 2000 --nostream |
#   Select-String -Pattern 'AtlasSync|AtlasYear|partial rollover|ATLAS year cache'
```

**G5 pass/fail details:**

- Clean rollover: no `[AtlasSync] ... partial rollover` error; `[AtlasSync] Effective teaching load: state=POPULATED`.
- Stale-cache retry fired: exactly one `[AtlasSync] Stale ATLAS year <old> ... re-resolved to <new>` warning for that event, followed by a successful effective-load read.
- ATLAS genuinely behind: repeated `partial rollover` errors and the normal 2nd-failure CRITICAL. That is correct behavior, not a regression.
- Any unexpected `[AtlasYear] ... could not be verified` / `ATLAS unreachable` entry: investigate before calling the gate green.

**Playwright prerequisites (checked at plan time):** dev stack listening on `:5173` and `:5003`; `tests/playwright-accounts.json` present with admin/teacher/registrar accounts. The main suite is read-only apart from the login audit row (`playwright.config.ts:9`). If the dev stack or credentials are unavailable, mark G4 `NOT RUN` with the reason; do not silently skip.

**G4 selector fix:** `e2e/sync-partial.spec.ts` now targets the specific `Partial — EnrollPro offline` label instead of the broad `/EnrollPro offline/` text. The broad selector matched three dashboard elements (the offline banner, the partial badge, and the cached-data link) and failed strict mode. The assertion's intent — the partial reason is visible — is unchanged.

**Anti-regression rule:** No gate may be waived. `NOT RUN` is not `PASS`. If a gate fails, fix or revert before merge. Do not bundle unrelated changes. Do not change `SyncHistory.status`, the 2-failure CRITICAL threshold, the 5-minute TTL, discovery order, grade locks, finalization, or SF-form behavior in this patch.

### 7.7 Gate execution record (filled 2026-12-05)

| Gate | Status | Evidence |
|---|---|---|
| G0 Baseline diff | **PASS** | Baseline `19a93e0`; our diff is limited to the plan's files plus the G4 selector fix and this doc. Unrelated concurrent working-tree changes were left untouched and excluded from our diff. |
| G1 Typecheck/build/lint | **PASS** | `pnpm --prefix server run build` clean; `pnpm run typecheck` clean; `pnpm run build` clean; `pnpm run check:pwa` OK; `pnpm run lint` 0 errors (pre-existing warnings only). |
| G2 Server tests | **PASS (baseline-equivalent)** | `smart_test_db`: **1,068 passed, 2 failed, 77 skipped**. The 2 failures are the documented pre-existing `atlas-c3-filters.test.ts` failures, reproduced on main per `docs/AUDIT_REMEDIATION_PROGRESS.md`. No new failures. |
| G3 New tests | **PASS** | `atlas-year-alignment.test.ts` 5/5; `rollover-webhook.test.ts` 9/9; `rollover-lib.test.ts` 9/9 including the new cache-invalidation assertion. |
| G4 Playwright | **PASS (split runs)** | `e2e/sync-partial.spec.ts` 2/2; `e2e/portals.spec.ts` 4/4. The combined invocation was flaky under concurrent dev-server reloads (one selector strict-mode failure fixed; two separate login/blank-render flakes passed on rerun). No product failure. |
| G5 PM2 logs | **PENDING (next rollover)** | Latest cycles after reload: `[AtlasSync] Effective teaching load: state=POPULATED`, no new `partial rollover`. The rollover-specific recovery warning cannot occur until the next rollover. Old incident entries remain in the historical log tail. |
| G6 DB/audit | **PENDING (next rollover)** | No new `Atlas Sync` audit rows since `2026-12-05T05:00:00Z`; last 5 `SyncHistory` rows all `SUCCESS` with empty `atlas.errors`. Live rollover evidence is only available at the next rollover. |
| G7 Anti-regression review | **PASS** | Production diff is limited to `atlasYearAlignment.ts`, `httpClient.ts`, `schoolYearResolver.ts`, `atlasSync.ts`, `teacherSync.ts`, `rolloverWebhook.ts`; tests plus the G4 selector fix. No schema, UI, grade, lock, finalization, or SF-form changes. |

**G5/G6 note:** these are event gates evaluated at the next rollover. They are not waived; the implementation and unit/integration coverage are complete, but the live evidence is intentionally pending. If the next rollover shows a new `partial rollover` without a preceding stale-cache warning, stop and investigate before calling the release complete.

---

## 8. Regression analysis

| Behavior | Before | After | Risk |
|---|---|---|---|
| Normal sync, years aligned | No extra calls | Helper returns immediately | None |
| Rollover, ATLAS aligned | Cached year 3 → fail twice | Cache cleared by Fix A; Atlas step resolves 4 | Low; expected recovery |
| Rollover, ATLAS genuinely behind | Fail closed, 2nd failure CRITICAL | Fail closed; one live re-check per cycle, then CRITICAL | None; threshold unchanged |
| Runtime context unavailable | Guard fails on cached/mismatched year | Retry returns null; guard fails closed | None |
| Manual Atlas-only sync after rollover | Cached year 3 → fail | Retry re-checks live; recovers or fails closed | Low |
| Teacher login during rollover | Could apply year-3 load under year-4 label if section ids resolve; otherwise rows are quarantined | ATLAS load skipped; EnrollPro advisory/student sync still runs | Behavior change, intentional fail-closed |
| `SyncHistory.status` | SUCCESS for these cycles | Unchanged | None (out of scope) |
| Audit entries | CRITICAL on 2nd failure | Unchanged | None |
| External writes | None on guard failure | None on guard failure | None |
| DB schema | — | No change | None |

**Guardrails:**

- The mismatch guard still throws when the live check cannot confirm alignment.
- No assignment is applied before the guard passes.
- The effective-load fetch still validates `isActiveSchoolYear`, school id, and year id.
- No cache clear can cause a write; it only forces a fresh read.
- Fix C can be reverted independently if teacher-login behavior is unacceptable.

---

## 9. Rollout, rollback, success criteria

### Rollout

1. Land Fix A + Fix B + tests in one PR (P0).
2. Land Fix C in the same PR or a directly stacked PR (P1). It closes a real cross-year write path.
3. Land Fix D in the same PR if review agrees it is low-risk.
4. Deploy with a normal server restart; the in-memory cache resets on restart anyway.
5. Watch the next rollover.

### Rollback

- Revert the commit(s). No migrations, no persistent state, no external changes.
- If only Fix C causes trouble, revert Fix C; A/B remain active.
- The in-memory cache clears on restart, so rollback is immediate.

### Success criteria

- All §7.6 gates are `PASS` (a `NOT RUN` gate requires explicit approval and a reason in §7.7).
- At the next rollover, no CRITICAL MISMATCH audit for a transient cache mismatch.
- At most one warning log per stale-cache event: `[AtlasSync] Stale ATLAS year ... re-resolved`.
- If ATLAS is genuinely behind, the guard still fails closed and the 2nd consecutive real failure still produces the CRITICAL.
- `SyncHistory.atlas.errors` remains the source of truth for the Atlas step; no false SUCCESS behavior is introduced or removed.
- No new assignment writes during a genuine mismatch.
- Full `pnpm run verify` green, plus G4 Playwright and G5/G6 rollover evidence.

---

## 10. Out of scope / recommended follow-ups

1. **`SyncHistory` observability.** The two failed cycles are `SUCCESS` because only a top-level `error` sets `FAILED` (`server/src/lib/syncCoordinator.ts:563`). The Dec 4 commit intentionally kept `status` semantics and used `partial`/`partialReason` for dependency outages. A separate change should add an Atlas-step failure flag or a `partialReason` without changing dashboard semantics. Do not bundle this into the P0 fix.
2. **CRITICAL copy.** The message says "Teachers will show no classes until this recovers." For a rollover mismatch, a more accurate message is "Waiting for ATLAS to finish the school-year rollover." A copy change is safe but separate.
3. **Effective-endpoint probe fallback.** If operations observes `/runtime/context` lagging its effective endpoint, add one targeted `fetchEffectiveTeachingLoad(enrollProYearId)` check after the runtime-context retry. Do not add it preemptively; it duplicates the payload fetch.
4. **Centralize rollover cache invalidation.** Fix A covers the resolver path. A future refactor could put all rollover cache clears in `lib/rollover.ts` for manual archive paths, but the mismatch guard already covers those.

---

## 11. Decisions taken

1. **Fix D:** included. The webhook clears the ATLAS year cache and `atlas-teaching-load:*` before verification/sync.
2. **Fix C:** included. `teacherSync` now skips the ATLAS teaching-load block on a year mismatch; EnrollPro advisory/student sync still runs.
3. **Retry source:** runtime context only. No targeted effective probe in this patch.
4. **Self-heal audit:** warning log only; no INFO audit entry.
5. **Follow-up ticket:** `SyncHistory`/alert-copy observability remains a separate item, not part of this patch.

---

## Appendix A — exact timeline (UTC / PHT)

| UTC | PHT | Event |
|---|---|---|
| 03:08:18.433 | 11:08:18 | Last clean sync; ATLAS year 3 cached |
| 03:09:15.728 | 11:09:15.728 | Sync starts during rollover |
| 03:09:16.861 | 11:09:16.861 | `2024-2025` archived |
| 03:09:16.894 | 11:09:16.894 | Rollover audit entry |
| 03:09:16.948 | 11:09:16.948 | ATLAS initializes year 4 |
| 03:09:17.158 | 11:09:17.158 | ATLAS mirror aligned to year 4 |
| 03:09:20.953 | 11:09:20.953 | Failure 1 completes (warning only) |
| 03:11:05.796 | 11:11:05.796 | Failure 2 starts; cached year 3 |
| 03:11:07.302 | 11:11:07.302 | CRITICAL audit entry |
| ~03:13–03:14 | ~11:13–11:14 | 5-minute ATLAS year cache TTL elapses (exact resolution time not logged) |
| 03:15:51.389 | 11:15:51.389 | Recovery sync starts |
| 03:15:54.414 | 11:15:54.414 | INFO recovery audit |
| 03:15:56.447 | 11:15:56.447 | Recovery sync completes; 128 assignments applied |

## Appendix B — code references

| File | Lines | Relevance |
|---|---|---|
| `server/src/lib/sync/httpClient.ts` | 334, 363-366, 440-451, 557-563 | 5-min cache, invalidation, resolver, runtime context |
| `server/src/lib/atlasSync.ts` | 228-236, 568-580 | alignment guard, `inactive` self-heal |
| `server/src/lib/schoolYearResolver.ts` | 159-227 | active-year change detection |
| `server/src/lib/enrollproSync.ts` | 182 | EnrollPro step calls `ensureSchoolYearFromEnrollPro` |
| `server/src/lib/syncCoordinator.ts` | 390-401, 563 | Atlas step order, `SyncHistory` status |
| `server/src/lib/teacherSync.ts` | 159-166, 448-465 | year resolution, cached load, no alignment guard |
| `server/src/routes/integration-sub/rolloverWebhook.ts` | 168-171 | existing rollover cache clears |
| `server/src/lib/rollover.ts` | 298-385 | `handleYearChangeRollover` post-commit side effects |

Line numbers are current as of baseline `19a93e0` and will drift.
