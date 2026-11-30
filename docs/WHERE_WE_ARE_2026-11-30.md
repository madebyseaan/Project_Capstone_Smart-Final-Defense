# Where we are — 2026-11-30

If you forgot everything, read only this file. It is the short version.

---

## The one thing that is blocking us

**EnrollPro has not moved to SY 2024-2025 yet.**

SMART is on **2023-2024**. It rolls over automatically the moment EnrollPro's
active year changes. Nobody on our side can push that button.

Everything else is ready: backup taken, preflight CLEAR, tests green.

---

## When EnrollPro moves, do this

1. Watch the server log for:
   `[Rollover] 2023-2024 fully finalized — archived cleanly`
2. Run the checklist in `docs/RUNBOOK_ROLLOVER_2026-11-30.md` §3.
3. If something looks wrong: `pm2 stop server` first, then read §4 of that runbook.

That's the whole rollover.

---

## Right after the rollover (do not skip)

```powershell
# 1. apply the migration that the cover work needs (smart_db is baselined now)
cd server
pnpm exec prisma migrate deploy

# 2. merge the cover branch
git checkout main
git merge feat/teacher-cover-visibility
pnpm run verify

# 3. restart and check
pm2 restart server client --update-env
```

Then look at Admin → Class Assignments: the `Cover` column should exist.

---

## What is already done (do not redo)

| Thing | State |
|---|---|
| Rollover rehearsal on test DB | Done, 53/53 checks |
| Dual-read shadow plumbing | Done, official grades unchanged |
| Migration history rebuilt (`0_init`) | Done, `smart_db` baselined |
| ATLAS teacher-returns reply | Written, `docs/ATLAS-TEACHER-RETURNS-REPLY-2026-11-30.md` |
| Teacher cover UI (Phase 1A) | Done on branch, **not merged**, waiting for the rollover |
| Substitute UI (Phase 1B) | **Not built** — ATLAS never sends a `role: "COVER"` row |
| TLE 7–10 reclassified CORE→TLE | Done 2026-11-30. They now resolve 20/60/20. 273 historical grades were computed under 20/50/30 and were **not** recomputed. Audit entries written |

## Dual-read — where it actually stands

**Code: done.** DUAL mode computes shadow weights from the 2026-2027 profiles, logs
mismatches and missing profiles, and leaves official grades byte-identical. Tested;
it writes nothing.

**Data: not ready.** Three separate gates, in order:

| Gate | Today | What unblocks it |
|---|---|---|
| Real 2026-2027 classes | We are on 2023-2024 | **Three** rollovers: 24-25, 25-26, 26-27. Each needs EnrollPro to advance |
| ATLAS subject labels | `subjectCatalogVersion (missing)` — ATLAS has not shipped `2026.1` | An ATLAS release |
| Audit clean | 77 subjects missing a profile in the current year | The two above, then `audit-subject-classification.ts` and the review queue |

So dual-read is not "after the rollover" — it is after **three** rollovers **and** an
ATLAS release.

When all three are true:

1. `pnpm exec ts-node prisma/audit-subject-classification.ts`
2. Clear the review queue (Admin → Subject Classification)
3. Set `SUBJECT_CLASSIFICATION_MODE=DUAL` — **one term only**
4. Compare the shadow mismatch log against expectations
5. If clean, switch to `ATLAS`

Runbook: `docs/RUNBOOK_SUBJECT_CLASSIFICATION_DUAL_READ.md`.

Until then, `SUBJECT_CLASSIFICATION_MODE` stays unset (LEGACY). Do not flip it early:
there is nothing to compare against.

---

## What is parked (do not start yet)

- **Dual-read** — needs real 2026-2027 data, which needs the rollover.
- **H5/H6** — need ATLAS mode, which needs dual-read.
- **H9 grading policy profiles** — free to start any time, but not before the rollover.
- **Phase 2 cover** (substitute can enter grades) — needs a product decision.

---

## If you only remember three things

1. **Waiting on EnrollPro.** Nothing else moves.
2. **After rollover: `migrate deploy`, then merge the cover branch.**
3. **If in doubt, `pm2 stop server` before touching data.**

---

## Where things live

| What | Path |
|---|---|
| Rollover steps | `docs/RUNBOOK_ROLLOVER_2026-11-30.md` |
| Cover plan + gates | `docs/PLAN_TEACHER_COVER_AND_SUBSTITUTE_2026-11-30.md` |
| ATLAS reply | `docs/ATLAS-TEACHER-RETURNS-REPLY-2026-11-30.md` |
| Backups | `server/backups/` (gitignored) |
| Cover branch | `feat/teacher-cover-visibility` @ `152cc1a` |
| Rollover rehearsal evidence | `…/Temp/opencode/rollover-rehearsal-2026-11-29/` |
| Cover screenshots | `…/Temp/opencode/cover-ui-2026-11-30/` |
