# FIX-03b — Term write gate

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | current `main` HEAD at session start (must include `2a7d5cf`) |
| Owner | workhorse session |
| Checker | orchestrator session |
| Decisions | D-B = hard-fail with `423`; no admin override in this release |

> This is the highest-value fix in the term batch: stop grades and attendance being written
> for a term EnrollPro has not started. It must not change grade math, lock precedence, or
> finalization internals.

## 0. Priority order

1. **ANTI-REGRESSION** — every existing grading/attendance/finalization test must still pass.
2. **Playwright** — `e2e/grades-alignment.spec.ts` and `e2e/term-finalization-guard.spec.ts`
   (read-only). If the dev stack is down, report `UNKNOWN` with the reason.
3. **Gates** — full server suite 0 failed.
4. **PM2** — restart, health, logs.
5. **NO GUESSING** — every rule cites the contract or a `file:line`.

## 1. Objective

When EnrollPro reports no active term (or an unverifiable one), SMART must reject term-scoped
writes instead of falling back to the DB term. Grade, AIMS, ECR, and attendance writes must fail
with a clear error that names the upcoming term; term finalization must be allowed only for
terms that have already started.

## 2. Acceptance criteria

1. `assertTermWriteAction(term)` denies when:
   - the context is `stale`, `UNKNOWN`, or `UNSCHEDULED`;
   - `termState !== "ACTIVE"` or `activeTerm` is null;
   - the requested term is **later** than the active term;
   - `termFormat !== "TRIMESTER"` (SMART is 3-term; fail closed);
   - the context's school year label differs from SMART's active year.
2. A denied write returns **HTTP 423** with
   `{ code: "TERM_NOT_ACTIVE", message, termState, activeTerm, upcomingTerm, reason }`.
3. An approved `GradeEditRequest` does **not** bypass the gate. It still bypasses the past-term
   comparison afterwards, exactly as today.
4. `assertTermStarted(term)` allows finalize/unfinalize for a term whose order is `<=` the active
   term (or any term when `ENDED`), and denies a not-yet-started term with
   `423 { code: "TERM_NOT_STARTED", ... }`.
5. Attendance: a date at or after `upcomingTerm.startDate` is denied;
   past dates stay writable. No active term means future dates are denied.
6. No behavior change when the context is `ACTIVE` and the requested term matches.

## 3. Non-goals

- No change to grade computation, weights, transmutation, or lock precedence.
- No change to the scheduler (`index.ts`) or EOSY (`eosy.ts`) in this fix.
- No UI banner (FIX-03c).
- No change to `termContext.ts`, dashboard, or admin settings.
- No schema change, no `.env`, no push.

## 4. Allowed files (exact)

| File | Change |
|---|---|
| `server/src/lib/termWriteGuard.ts` | **new** guard + denial type + response helper |
| `server/src/routes/grades-sub/classes.ts` | gate save / clear / clear-scores |
| `server/src/routes/grades-sub/aims.ts` | gate inside `resolveAimsWriteContext` + `aims-sync` |
| `server/src/routes/grades-sub/ecr.ts` | gate on non-dry-run import |
| `server/src/routes/attendance.ts` | date gate on `/bulk` and `/clear` |
| `server/src/routes/registrar/termFinalization.ts` | `assertTermStarted` on finalize + unfinalize |
| `server/src/__tests__/term-write-guard.test.ts` | **new** |
| `server/src/__tests__/*` | only fixtures for tests the new gate changes; list each in the report |
| `docs/regression/2026-12-09/fix-03b/*` | evidence |

Any other file = **STOP** and report.

## 5. Invariants

1. The gate runs **before** any grade/attendance/finalization DB write.
2. The gate runs **before** the existing past-term comparison, so an edit request cannot bypass it.
3. Only future terms and no-active-term are newly denied; a past term with an approved edit
   request keeps today's behavior.
4. `termContext` is the only term authority for the gate; `resolveCurrentTerm()` is not used.
5. The 60 s context cache is acceptable (stricter than the contract's 5-minute rule). A `stale`
   context always denies; the guard does not force a network call on every save.
6. `dryRun: true` ECR imports are not gated (no writes).
7. AIMS link/unlink routes are not gated (no grades).
8. The denial body never includes a token, key, or internal stack.

## 6. Steps

### 6.1 `termWriteGuard.ts`

```ts
export type TermDenialReason =
  | "NO_ACTIVE_TERM"
  | "FUTURE_TERM"
  | "UNVERIFIED"
  | "YEAR_MISMATCH"
  | "UNSUPPORTED_FORMAT";

export interface TermDenial {
  code: "TERM_NOT_ACTIVE" | "TERM_NOT_STARTED";
  message: string;
  termState: TermState;
  activeTerm: string | null;
  upcomingTerm: TermWindow | null;
  reason: TermDenialReason;
}

export async function assertTermWriteAction(term?: string | null): Promise<TermDenial | null>
export async function assertTermStarted(term: string): Promise<TermDenial | null>
export async function assertAttendanceDateWritable(date: Date): Promise<TermDenial | null>
export function sendTermWriteDenial(res: Response, denial: TermDenial): void
```

Rules for `assertTermWriteAction`:

| Condition | Reason | Message |
|---|---|---|
| `ctx.stale` or `termState` in `UNKNOWN/UNSCHEDULED` | `UNVERIFIED` | "The term schedule cannot be verified right now. Term-scoped writes are locked." |
| `termFormat !== "TRIMESTER"` | `UNSUPPORTED_FORMAT` | "This school year uses a term format SMART does not support for grading yet." |
| `termState === "UPCOMING"` | `NO_ACTIVE_TERM` | "Term not yet active. {upcoming.displayLabel} starts {upcoming.startDate}." |
| `termState === "BETWEEN_TERMS"` | `NO_ACTIVE_TERM` | "No term is active. {upcoming.displayLabel} starts {upcoming.startDate}." |
| `termState === "ENDED"` | `NO_ACTIVE_TERM` | "The school year has ended. Term-scoped writes are locked." |
| `activeTerm` null | `NO_ACTIVE_TERM` | "No active term." |
| requested term order > active order | `FUTURE_TERM` | "{term} has not started. The active term is {activeTerm}." |
| context year ≠ SMART active year | `YEAR_MISMATCH` | "The active school year changed. Reload before writing." |

Order: unverified → format → state → year → future term. Return `null` when allowed.

`assertTermStarted`: same unverified/format checks, then:

| State | Allowed |
|---|---|
| `ACTIVE` | requested order `<=` active order |
| `BETWEEN_TERMS` | requested order `<=` previousTerm.order |
| `ENDED` | T1–T3 |
| `UPCOMING` | none |
| `UNKNOWN/UNSCHEDULED` | none |

`assertAttendanceDateWritable`:

- Same unverified/format checks.
- If `upcomingTerm` exists and `dateLabel >= upcomingTerm.startDate` → `FUTURE_TERM`.
- `ENDED` with no upcoming → allow.
- Compare `date.toISOString().slice(0, 10)` with the date-only string; no local-clock math.

### 6.2 Grade routes (`classes.ts`)

At the three write handlers (save, clear one, clear scores), immediately before the existing
`resolveCurrentTerm()` comparison:

```ts
const denial = await assertTermWriteAction(term);
if (denial) { sendTermWriteDenial(res, denial); return; }
```

Keep the existing comparison and edit-request logic for past terms.

### 6.3 AIMS (`aims.ts`)

- In `resolveAimsWriteContext` (exported), after the assignment checks and before the lock
  checks: `const denial = await assertTermWriteAction(term); if (denial) return { error: { status: 423, body: denial } };`
- In `POST /aims-sync/:classAssignmentId` (no term in the body), resolve the context's
  `activeTerm`; when null, return the same 423 body. Gate before any score write.

### 6.4 ECR (`ecr.ts`)

After term validation and the assignment check, only when `dryRun === false`:
`assertTermWriteAction(term)`.

### 6.5 Attendance (`attendance.ts`)

In `/bulk` and `/clear`, after `assertSectionAttendanceWritable` and after parsing the date:
`assertAttendanceDateWritable(targetDate)`. Return 423 with the denial body.

### 6.6 Term finalization (`termFinalization.ts`)

- Finalize: `assertTermStarted(term)` before `withSectionLock`.
- Unfinalize: the same check before the existing EOSY guard.
- Do not change the overview GET.

## 7. Tests

`term-write-guard.test.ts` (mock `getTermContext` + `getActiveSchoolYearLabel`):

| Case | Expected |
|---|---|
| ACTIVE T1, requested T1 | allowed |
| ACTIVE T1, requested T2 | `FUTURE_TERM` |
| ACTIVE T1, requested T1, `stale` | `UNVERIFIED` |
| UPCOMING | `NO_ACTIVE_TERM`, message contains the start date |
| BETWEEN_TERMS | `NO_ACTIVE_TERM` |
| ENDED | `NO_ACTIVE_TERM` |
| UNSCHEDULED / UNKNOWN | `UNVERIFIED` |
| QUARTERS active | `UNSUPPORTED_FORMAT` |
| year mismatch | `YEAR_MISMATCH` |
| finalize: ACTIVE T2 + T1 | allowed |
| finalize: ACTIVE T2 + T3 | `TERM_NOT_STARTED` |
| finalize: ENDED + T3 | allowed |
| finalize: UPCOMING | `TERM_NOT_STARTED` |
| attendance: ACTIVE T1, upcoming T2 start 2026-09-16, date 2026-09-15 | allowed |
| attendance: same, date 2026-09-16 | `FUTURE_TERM` |
| attendance: ENDED, past date | allowed |

Route-level (required, at least one each):
- grade save returns 423 when the context is UPCOMING;
- attendance `/bulk` returns 423 for a date in the upcoming term;
- finalize returns 423 for a future term.

Existing tests that fail because they never set a term context must be updated with the same
`ACTIVE` fixture — list every such file in the report.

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

Pass: **0 failed** (baseline 1196 passed / 77 skipped), lint 0 errors.

```powershell
pnpm exec playwright test e2e/grades-alignment.spec.ts e2e/term-finalization-guard.spec.ts
```

## 9. Live verification

Live EnrollPro is `ACTIVE` T1, so a normal write should still be allowed. Prove both sides:

1. Allowed: a teacher grade save or the existing Playwright flow still works.
2. Denied: a unit/route test with a `UPCOMING` fixture returns 423. Do not fake the live term.

Record the live `active-term` payload (sanitized) in the evidence.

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

`docs/regression/2026-12-09/fix-03b/`:
`gates.txt`, `server-suite.txt`, `playwright.txt`, `pm2-server.log`, `notes.md`
(denial matrix + any UNKNOWN).

## 12. Rollback

`git revert <head_sha>` — every change is additive gating; no schema.

## 13. Output to paste back

```
FIX-03b REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
gate matrix: covered cases / missing
existing tests updated: (list)
gates: typecheck / server_build / root_build / lint / server_suite
playwright: specs / result
live: active-term payload / allowed-write proof
pm2: status / health / restarts / new error lines
unknowns:
notes:
```

## 14. Stop conditions

- A past term with an approved edit request stops working.
- Grade computation, lock precedence, or finalization internals change.
- A write path is missed (grep the six routes and list them).
- Any gate red.
- A file outside §4 needs changes.
