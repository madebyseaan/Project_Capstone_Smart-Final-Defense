# FIX-03b2 — Make the finalization-guard spec data-honest

| Field | Value |
|---|---|
| Status | **READY FOR WORKHORSE** |
| Created | 2026-12-10 by the orchestrator session |
| Base | `244e4d3` + the audit commit |
| Owner | workhorse session |
| Checker | orchestrator session |
| Scope | **test-only** |

## 0. Why

`e2e/term-finalization-guard.spec.ts` fails on the dev DB because the first class record it picks
(ENG9 / TULIP) has 11 students and **0 grade rows**. The stub marks rows whose `term === currentTerm`;
with no rows it marks 0, and test 1 asserts `> 0`.

This is not a product bug. The spec must skip honestly when the class has no rows, and must still
**fail** when rows exist but none match the current term (that would be a real regression).

## 1. Objective

Distinguish "no grade rows in this environment" (skip) from "rows exist but the stub marked none"
(fail), in both tests that use `stubClassRecordStatus`.

## 2. Acceptance criteria

1. `stubClassRecordStatus` returns both `getSeen()` (total grade rows in the response) and
   `getMarked()` (rows matching `currentTerm`).
2. Test 1 ("finalized class shows a read-only banner"):
   - `seen === 0` → `test.skip(true, "selected class has no grade rows in this environment")`;
   - `seen > 0` → assert `marked > 0`, then the existing banner/disabled assertions run unchanged.
3. Test 3 ("draft class remains editable"):
   - replace the current `test.skip(marked === 0, ...)` with the `seen === 0` skip;
   - when `seen > 0`, assert `marked > 0` before the editable checks.
4. No unconditional skip. No assertion removed. No product code change.

## 3. Allowed files

| File | Change |
|---|---|
| `e2e/term-finalization-guard.spec.ts` | helper return + the two tests |
| `docs/regression/2026-12-09/fix-03b2/*` | evidence |

Any other file = **STOP**.

## 4. Steps

1. In `stubClassRecordStatus` (currently ~line 14-34), add `let seen = 0;` increment for every
   `record.grades` row inspected, independent of the term match. Return `getSeen`.
2. Test 1: after `page.waitForTimeout(6000)`, insert the `seen === 0` skip before the `marked > 0`
   assertion. Keep the error message with the record requests.
3. Test 3: replace line ~92's skip with `seen === 0`; add `expect(marked.getMarked()).toBeGreaterThan(0)`
   when rows exist, then keep the existing visibility/enabled assertions.
4. Do not touch the stub's term selection (`json.currentTerm ?? first grade term`).

## 5. Gates

```powershell
pnpm exec playwright test e2e/term-finalization-guard.spec.ts
pnpm run typecheck
pnpm run lint
```

Pass: Playwright **0 failed** (passes or honest skips), typecheck 0, lint 0 errors.

- Full server suite: **N/A** — no server file changes.
- PM2: **N/A** — no server restart needed; state the reason.

## 6. Evidence

`docs/regression/2026-12-09/fix-03b2/playwright.txt` (full output, including skip reasons).

## 7. Output to paste back

```
FIX-03b2 REPORT
base_sha:
head_sha:
files_changed:
allowed_files_only: yes/no
playwright: passed / skipped (reasons) / failed
typecheck / lint:
assertions_removed: none (or list)
unknowns:
notes:
```

## 8. Stop conditions

- A skip is unconditional or depends on `marked` instead of `seen`.
- A product file changes.
- Playwright still fails.
