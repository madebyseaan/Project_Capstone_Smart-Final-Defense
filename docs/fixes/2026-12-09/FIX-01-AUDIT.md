# FIX-01 audit — Blank-section guard

| Field | Value |
|---|---|
| Commit | `d6e4007` |
| Implemented by | orchestrator session (before the per-fix workflow was agreed) |
| Audited | 2026-12-09 |
| Verdict | **GREEN — keep** |
| Files | `server/src/lib/enrollproSync.ts`, `server/src/__tests__/enrollpro-sectionless-hold.test.ts` |

## What it does

A learner row with no section is held and logged instead of upserting a `Section` named `""`.
Sectioned rows are untouched. This is a stopgap only; FIX-02 replaces the hold for terminal rows
with the Unassigned section.

## Audit against the five priorities

| Priority | Check | Result |
|---|---|---|
| 1. Anti-regression | Behavior change is one branch before the section upsert. No schema, route, form, or grade change. Sectioned rows follow the identical path. | **PASS** |
| 2. Playwright | No UI file changed; no page behavior changed. | **N/A with reason** |
| 3. Gates | `typecheck` 0 · server build 0 · root build 0 · lint 0 errors / 1411 warnings · focused vitest 2/2 | **PASS** |
| 4. PM2 | `server` online, 0 restarts during the change, `/api/health` 200, one expected warning, no error-level lines | **PASS** |
| 5. No guessing | Live proof in the PM2 log: `Held learner 202500000011 (TRANSFERRED) with no section`; DB shows 0 blank-name sections; live feed row re-read (123 rows, 1 sectionless) | **PASS** |

## Live evidence

```
[EnrollProSync] Held learner 202500000011 (TRANSFERRED) with no section — terminal
Not-Returning row; no enrollment written and no blank section created.
```

## Notes

- The DB changed between the 12:44 and 13:00 checks (2 → 122 enrollments in 2026-2027).
  Verified as upstream: the EnrollPro SMART feed grew 93 → 123 learners at 12:55Z and the
  sync mirrored it (`SyncHistory.source = enrollpro-webhook`). Not caused by `d6e4007`.
- `prune.ts` Phase C would delete a placeholder (it is not in the EnrollPro section feed) and
  cascade its enrollments. This hazard is now part of FIX-02's guardrails.
