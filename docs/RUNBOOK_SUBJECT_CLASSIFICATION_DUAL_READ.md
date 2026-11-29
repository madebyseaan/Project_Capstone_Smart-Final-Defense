# RUNBOOK — Subject Classification Dual-Read

| Field | Value |
|---|---|
| **Date** | 2026-11-29 |
| **Scope** | `SUBJECT_CLASSIFICATION_MODE=DUAL` rollout for subject classification |
| **Related** | `docs/PLAN_SUBJECT_CLASSIFICATION_AND_WEIGHTS_2026-11-28.md`, `docs/ATLAS-SUBJECT-CLASSIFICATION-ANSWERS-2026-11-28.md`, `docs/GRADING-SYSTEM-STATUS.md` |
| **Default** | Unset `SUBJECT_CLASSIFICATION_MODE` = `LEGACY` |

> This runbook changes only the runtime classification mode. It never recomputes
> historical years. Historical grades remain frozen (DEC-0).

---

## 1. Current default

`SUBJECT_CLASSIFICATION_MODE` is unset in the repository and in normal deployments.
Unset (or blank) means **`LEGACY`**:

- Weight resolution uses the subject override → `GradingConfig(subject.type)` → generic fallback.
- ATLAS classification fields are still stored, but they do not drive weights.
- No profile reads happen in the hot path.

Valid values: `LEGACY`, `DUAL`, `ATLAS`. Invalid values stop the server at startup.

Do **not** edit `.env` in the repository to change the mode. Set it in the deployment
environment (PM2/ecosystem config, systemd unit, container environment, or the
deployment platform's secret/config store) and restart the server.

---

## 2. Prerequisites

Complete all items before setting `DUAL`.

- [ ] **GradingProfile rows exist for the active school year.** Startup ensures
      the 2026-2027 defaults (`CORE_2026`, `MAPEH_2026`, `TLE_2026`), but verify in
      Admin → Grading Profiles. The active year must show the expected rows.
- [ ] **B5 backfill applied for the active school year.**
      Dry-run first, then apply:
      ```bash
      cd server
      pnpm exec ts-node prisma/backfill-subject-classification.ts --dry-run
      pnpm exec ts-node prisma/backfill-subject-classification.ts --apply
      ```
      Re-run the dry-run and confirm zero pending rows.
- [ ] **Review queue reviewed.** Open `/admin/subject-classification` and resolve
      `RECLASSIFICATION_PENDING`, `UNKNOWN_PROFILE`, `MISSING_CLASSIFICATION`, and
      `SPECIAL_PROGRAM_CONFIRMATION` items, or explicitly accept the remaining
      fallbacks.
- [ ] **Pre-dual-read audit run and reviewed.** Run the read-only audit for the
      active school year before switching the mode:
      ```bash
      cd server
      pnpm exec ts-node prisma/audit-subject-classification.ts --school-year 2026-2027
      ```
      Review the counts, active-year coverage, subjects without an effective
      profile, program mismatches, and `SPFL_*`/`SPJ_*`/`SPR_*` codes. Save the
      JSON form for the rollout record:
      ```bash
      pnpm exec ts-node prisma/audit-subject-classification.ts \
        --school-year 2026-2027 --json > audit-subject-classification.json
      ```
- [ ] **SPA/SPS/STE school sign-off.** The `MAPEH_2026`/`CORE_2026` assignments for
      special programs are supplementary school policy under DO 015. The school
      head/division must confirm them before they are treated as policy.
- [ ] **`SPFL_*`, `SPJ_*`, `SPR_*` decision.** ATLAS intentionally emits no profile
      for these codes. Confirm the school's fallback or classify them through an
      admin override.
- [ ] **Backup / rollback path confirmed.** Profile keys are additive; rollback is
      a mode change plus restart.

---

## 3. Set DUAL and restart

Set the variable in the deployment environment, not in a committed `.env` file.

Examples (choose the one that matches the deployment):

```bash
# PM2 with an ecosystem file that reads env: set it in the ecosystem config, then
pm2 restart smart-api --update-env

# ad-hoc process environment (must be present when the process starts)
SUBJECT_CLASSIFICATION_MODE=DUAL pm2 restart smart-api --update-env

# systemd
sudo systemctl edit smart-api   # Environment=SUBJECT_CLASSIFICATION_MODE=DUAL
sudo systemctl restart smart-api

# Docker / Compose
# set SUBJECT_CLASSIFICATION_MODE=DUAL in the service environment and recreate
docker compose up -d --force-recreate smart-api
```

Verify the process actually received the value:

```bash
pm2 env <id> | grep SUBJECT_CLASSIFICATION_MODE   # or:
sudo systemctl show smart-api -p Environment
docker exec <container> printenv SUBJECT_CLASSIFICATION_MODE
```

Startup behavior in `DUAL`:

- Legacy weights remain authoritative and are returned everywhere.
- Profiles are read for comparison only.
- A mismatch is attached to the resolved weights and logged once per
  subject + school year + profile key.
- No writes, no `needsReview` changes, and no grade recompute happen because of
  the mode alone.

---

## 4. Monitor during dual-read

### 4.1 Mismatch logs

Look for:

```text
[GradingWeights] DUAL weight mismatch for <CODE> (<name>, <SY>, profile <KEY>):
legacy 20/50/30 vs profile 20/60/20
```

Where to look:

```bash
pm2 logs smart-api --lines 500 | grep "DUAL weight mismatch"
# or
journalctl -u smart-api --since "1 hour ago" | grep "DUAL weight mismatch"
# or
docker logs <container> 2>&1 | grep "DUAL weight mismatch"
```

The log is de-duplicated process-wide per subject + SY + profile key. A restart
re-enables the first log for each key.

### 4.2 System Health

Admin → System Health → **Subject Classification** card:

- Needs review total and breakdown by reason.
- Retired subjects.
- Missing effective profiles.
- ATLAS catalog version from the last sync.
- Link to the review queue.

### 4.3 Subject Classification review queue

`/admin/subject-classification` supports search and filters for review state,
reason, program, profile, and retired status. Use it to work the queue during
dual-read.

---

## 5. Review reasons and actions

| Reason | Meaning | Correct action |
|---|---|---|
| `RECLASSIFICATION_PENDING` | ATLAS declared a different profile and the subject already has grades. The effective key was kept. | Review the declaration, then **Approve** (moves declared → effective, source ATLAS, recomputes the active SY once) or **Override** with the school-approved key. |
| `UNKNOWN_PROFILE` | ATLAS declared a key that has no `GradingProfile` row for the active school year. | Do not approve. Add the profile in Admin → Grading Profiles for the active SY (correct key/weights), then re-sync or approve. If the key is wrong, have ATLAS correct it. |
| `MISSING_CLASSIFICATION` | ATLAS emitted no profile. The effective key was kept (or is null and legacy fallback applies). | Wait for ATLAS classification, or set an admin override for the active year. For `SPFL_*`/`SPJ_*`/`SPR_*`, confirm the school's fallback. |
| `SPECIAL_PROGRAM_CONFIRMATION` | SPA/SPS/STE profile is provisional school policy under DO 015. | Obtain school head/division sign-off, then approve or override. |
| `ADMIN_OVERRIDE` | An admin override owns the effective key; ATLAS cannot replace it. | Keep the override, or use **Release to ATLAS** to return control. Approve is blocked until the override is released. |

Notes:

- Approve/override recompute **the active school year only**, once, after moving
  the active-year assignment snapshots. Historical years are never recomputed.
- Reject clears the declaration and keeps the effective key.
- Release keeps the effective key, sets source `INFERRED`, clears the declaration,
  and flags `MISSING_CLASSIFICATION` until ATLAS re-declares.
- Every approve/reject/override/release is audited as `CONFIG` /
  `SubjectClassification` (approve/override/release are `CRITICAL` or `WARNING` as
  implemented; verify in Audit Logs).

---

## 6. Duration

Dual-read runs for **one full term** (DEC-5). Do not switch to `ATLAS` mid-term
unless an incident rollback is required. Extend only if mismatches remain.

Suggested weekly checklist:

- [ ] Mismatch logs reviewed; new mismatches explained.
- [ ] Review queue has no unexplained `UNKNOWN_PROFILE` or `MISSING_CLASSIFICATION`.
- [ ] System Health card counts are stable/trending down.
- [ ] No unexpected grade changes reported by teachers/registrar.

---

## 7. Cutover to ATLAS

Only after all mismatches are resolved and the review queue is clean.

1. Confirm every active G7–G10 subject has a known profile for the active SY.
2. Confirm SPA/SPS/STE mappings are signed off.
3. Set `SUBJECT_CLASSIFICATION_MODE=ATLAS` in the deployment environment.
4. Restart the server and verify it starts (invalid values fail fast).
5. Verify:
   - [ ] Class record weights and computed grades for a sample class.
   - [ ] SF9 and SF10 rows/weights for a sample section.
   - [ ] ECR export for a sample class.
   - [ ] AIMS grading-weights payload (`source` mapping and weights).
   - [ ] System Health classification card and last catalog version.
6. Keep `DUAL`/`LEGACY` available for rollback.

---

## 8. Rollback

Rollback is a mode change, not a data migration.

```bash
# set in the deployment environment and restart
SUBJECT_CLASSIFICATION_MODE=DUAL     # step back from ATLAS
SUBJECT_CLASSIFICATION_MODE=LEGACY   # full rollback to pre-classification weights
pm2 restart smart-api --update-env
```

- No data loss: profiles, keys, snapshots, and audits remain.
- Historical grades were never recomputed, so they are unchanged.
- After rollback, verify one class record and the System Health card.

---

## 9. Offline behavior

- The review page and health card read SMART's database. They work when EnrollPro
  or ATLAS is offline; the data is simply stale until the next successful sync.
- `SUBJECT_CLASSIFICATION_MODE` is independent of network access. `DUAL`/`ATLAS`
  use the profiles already stored in SMART.
- An offline sync does not clear classification data or review flags.
- Do not treat stale review counts as data corruption; check the last sync time
  before acting.

---

## 10. Quick command reference

```bash
# Backfill (dry-run first)
cd server
pnpm exec ts-node prisma/backfill-subject-classification.ts --dry-run
pnpm exec ts-node prisma/backfill-subject-classification.ts --apply

# Pre-dual-read audit (read-only)
pnpm exec ts-node prisma/audit-subject-classification.ts --school-year 2026-2027
pnpm exec ts-node prisma/audit-subject-classification.ts --school-year 2026-2027 --json

# Mismatch logs
pm2 logs smart-api --lines 500 | grep "DUAL weight mismatch"

# Restart after changing the mode in the deployment env
pm2 restart smart-api --update-env

# Confirm the effective mode reached the process
pm2 env <id> | grep SUBJECT_CLASSIFICATION_MODE
```

Endpoints used by the runbook:

```text
GET  /api/admin/subject-classification
GET  /api/admin/subject-classification/health
GET  /api/admin/subject-classification/profiles
POST /api/admin/subject-classification/:id/approve
POST /api/admin/subject-classification/:id/reject
PUT  /api/admin/subject-classification/:id/override
POST /api/admin/subject-classification/:id/clear-override
GET  /api/admin/grading-profiles?schoolYear=YYYY-YYYY
```
