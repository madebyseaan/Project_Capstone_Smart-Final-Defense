# FIX-03b audit — Term write gate

| Field | Value |
|---|---|
| Commit | `244e4d3` (base `c754e23`) |
| Audited | 2026-12-10 by the orchestrator session |
| Verdict | **ACCEPTED — not pushed until FIX-03b2** (Playwright spec is data-dependent) |
| Risk | Highest of the batch: changes write behavior |

## Verified

| Check | Method | Result |
|---|---|---|
| Guard logic | Line-by-line read of `termWriteGuard.ts` | **PASS** |
| Denial matrix | 20 tests (10 write, 4 finalize, 3 attendance, 3 route) | **PASS** |
| Grade wiring | 4 handlers gated before the past-term comparison | **PASS** |
| AIMS wiring | `resolveAimsWriteContext` + `aims-sync` | **PASS** |
| ECR wiring | gated only when `dryRun === false` | **PASS** |
| Attendance | both `/bulk` and `/clear` | **PASS** |
| Finalization | finalize + unfinalize via `assertTermStarted` | **PASS** |
| Edit-request bypass | gate runs before the comparison; cannot be bypassed | **PASS** |
| Demo mode | format check skipped only when `source === "db"` | **PASS** |
| Fixtures | three test files add an ACTIVE fixture; no assertion removed | **PASS** |
| Full suite (checker re-run) | `smart_test_db` | **1216 passed / 0 failed / 77 skipped** |
| Live context | `ACTIVE / T1 / TRIMESTER / 2026-06-11 / MOCKED` | **PASS** |
| PM2 | online, health 200, +1 restart, no new errors | **PASS** |
| Playwright | 2 passed, 2 skipped, **1 failed** | **CONDITION** |

## The Playwright failure

`term-finalization-guard.spec.ts:66` — `stub should mark grade rows; marked = 0`.

Verified independently against `smart_db`:

| Field | Value |
|---|---|
| Class | ENG9 / TULIP / 2026-2027, active |
| Enrolled students | 11 |
| Grade rows (all terms) | **0** |

The stub sets `grade.status = FINALIZED` only for rows whose `term === currentTerm`; with zero rows it
marks zero. The class-record **GET** route was not modified by this fix (only POST/DELETE handlers were
gated), and the spec file was not changed. The failure is a live-fixture gap, not a write-gate regression.

**Condition:** FIX-03b2 makes the spec skip honestly when the selected class has no grade rows, and
still fail when rows exist but none match the current term. Then both commits are pushed.

## Known limitations (carry to FIX-03c)

1. **ENDED attendance dates**: after the last term ends, a future-dated attendance row is still allowed
   because the context has no last-term end date. The section-year guard limits it to the active year.
2. **Between terms**: all grade writes are denied, including with an approved edit request. This is
   contract-correct ("no active term") but operationally strict; the school may want a grace window.
3. **`aims-sync`** (refresh from AIMS) gates only on "an active term exists", not on each row's
   `termIndex`. AIMS rows for a later term could still import while an earlier term is active.

## Pushed

Not yet. Held together with FIX-03b2.
