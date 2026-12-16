# FIX-07a audit — retired vs resigned fidelity

| Field | Value |
|---|---|
| Commit | `e686e1c` (base `4e0a1b8`) |
| Audited | 2026-12-16 by the orchestrator session |
| Verdict | **GREEN — committed and pushed** |
| Scope | retirement reasons + labels; admin allow-list; tests/evidence |

## Verified

| Check | Result |
|---|---|
| Reason union + normalizer | `RETIRED`, `RETIRED_OR_RESIGNED` accepted; unknown → `OTHER` |
| ATLAS mapping precedence | DECEASED > facultyStatusReason > serviceReason LEFT > combined label/status bucket > OTHER |
| `DROPPED_FROM_ROLLS` | kept **LEFT** (existing behavior; MD table corrected — not OTHER) |
| Function name | `resolveAtlasServiceSeparation` (MD said mapAtlas…; doc corrected) |
| Combined label | exact `/^retired\s*\/\s*resigned$/i` match (live label is exactly `Retired / Resigned`) |
| Labels | `Retired`, `Retired / Resigned`; old labels unchanged |
| Admin POST allow-list | `routes/admin-sub/departure.ts` REASONS now includes both (authorized §4 extension) + typed cast |
| Targeted tests | 23 passed (12 matrix + 11 retired-reason) |
| Typecheck / builds / lint | 0 / 0 / 0 errors (1414 warnings = baseline) |
| Full suite (clean 07a-only tree) | **1256 passed / 77 skipped / 0 failed** |
| Playwright | `teacher-departures-retired.spec.ts` 1 passed |
| PM2 | online, health ok, sync cycle #1 completed, no bypass env vars |
| Push | `e686e1c` on `origin/main` |

Evidence: `docs/regression/2026-12-12/fix-07a/clean-run-2026-12-16.md` (historical files in the
same folder show the mixed-tree run with 5 AIMS WIP failures; see below).

## Security item found in the parallel WIP (removed, never pushed)

The uncommitted parallel batch included a temporary login bypass:

- `server/src/routes/auth.ts` accepted `DEV_LOGIN_BYPASS_PASSWORD` for teacher IDs in
  `DEV_LOGIN_BYPASS_IDS`, skipped EnrollPro proof and the roster gate, `authMode: break-glass`.
- `ecosystem.config.cjs` (NODE_ENV production) hardcoded `DEV_LOGIN_BYPASS_IDS: 2000066` and a
  plaintext demo password.
- It was active in the running PM2 process.

**Action taken:** both files reverted to HEAD; track tree has **zero** `DEV_LOGIN_BYPASS` refs;
PM2 `server` was deleted and recreated from the clean `ecosystem.config.cjs` — `pm2 env` now shows
only `NODE_ENV: production`; health ok; suite green.

**Not on `origin/main`** (grep of `origin/main` empty). It does exist in local T3 checkpoint refs
and in the backup copies under the WIP backup folder. **Rotate that demo password; never commit or
push the backup copies; delete the WIP backup once the WIP is restored.**

## Parallel WIP preserved (not in the tree, not committed)

Backup folder: `C:\Users\Sean\AppData\Local\Temp\opencode\wip-backup-2026-12-16\`

| File | Contents |
|---|---|
| `parallel-no-bypass.patch` | tracked diff of the **23** parallel files (AIMS/SF9/adviser/sync guard) — **no auth.ts, no ecosystem.config.cjs, no png** |
| `atlasSync-adviser.patch` | the adviser-ownership hunk (hunk 2) removed from `atlasSync.ts` |
| `untracked/` | `docs/AIMS/AIMS_SCORE_INTEGRITY_AUDIT.md`, `server/src/lib/aimsLedgerState.ts`, 3 new tests |

The bypass-bearing copies (`auth.with-bypass.ts`, `ecosystem.with-bypass.cjs`,
`parallel-only.patch`, `full-worktree.patch`) were **deleted** from the backup. Do not restore
`routes/auth.ts` or `ecosystem.config.cjs` from any old copy.

Restore (verified `git apply --check` exit 0 on the new HEAD):

```powershell
$b = 'C:\Users\Sean\AppData\Local\Temp\opencode\wip-backup-2026-12-16'
git apply "$b\parallel-no-bypass.patch"
git apply "$b\atlasSync-adviser.patch"
# copy the 5 WIP untracked files back:
#   docs/AIMS/AIMS_SCORE_INTEGRITY_AUDIT.md
#   server/src/lib/aimsLedgerState.ts
#   server/src/__tests__/aims-ledger-state.test.ts
#   server/src/__tests__/enrollpro-adviser-resolve.test.ts
#   server/src/__tests__/sf9-general-remarks.test.ts
# (do NOT restore retired-reason.test.ts / teacher-departures-retired.spec.ts / fix-07a evidence — already committed in e686e1c)
```

The AIMS WIP still has **5 failing tests** in `aims-sync.test.ts` (P4-5, P7-1..4, unique
constraint on studentId/classAssignmentId/term) and a +338-line AIMS import rewrite. It needs its
own session before commit — do not restore it on top of a demo/INSET day.

## Known follow-up (FIX-07a2, not done here)

- The one already-recorded teacher keeps stored `departureReason = "RESIGNED"` (verified in DB).
  `atlasSync.ts` skips teachers already in `departedTeacherIds`, so the new mapping never
  re-enriches an existing row. Follow-up: enrich stored `RESIGNED` when ATLAS now resolves
  `RETIRED`/`RETIRED_OR_RESIGNED`/`DECEASED`, with audit.
- The admin POST allow-list patch has a unit/UI path but no route-level test yet; include one in 07a2.
