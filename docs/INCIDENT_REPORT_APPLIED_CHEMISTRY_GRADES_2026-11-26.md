# Incident Report — Grade 9 ROSE Applied Chemistry 9 Grades Missing from EnrollPro

| Field | Value |
|---|---|
| **Report ID** | INC-2026-11-26-01 |
| **Incident date** | 2026-11-26 (Wednesday) |
| **Detected** | 2026-11-26 ~06:19 UTC (14:19 PHT) — login failures reported; missing grades confirmed shortly after |
| **Recovered** | 2026-11-26 before 06:59 UTC (14:59 PHT) |
| **Severity** | High — one subject with no grades for an entire active section, affecting EnrollPro EOSY grade outcomes |
| **Status** | Resolved and verified |
| **Systems involved** | SMART, ATLAS sync, EnrollPro integration |
| **Affected record** | Grade 9 ROSE, SY 2025-2026 — Applied Chemistry 9 (`STE_APPLIED_CHEM9`), ClassAssignment `cmwmhhm9700i0lcvetsa2gahp`, teacher 2000076 (Roberto Alcantara) |
| **Affected learners** | 10 enrolled learners (the section's 8 TRANSFERRED learners had no active grades in any subject and were not part of the grade set) |
| **Prepared by** | SMART system maintenance |
| **Prepared on** | 2026-11-27 |

---

## 1. Executive Summary

Teacher 2000076 (Roberto Alcantara) was removed from the ATLAS faculty/effective teaching-load feed mid-school-year. On 2026-11-26 at 06:01 UTC, the ATLAS sync archived his 10 SMART class assignments. Nine were reassigned to other teachers by ATLAS (`ATLAS_REASSIGNED`); Applied Chemistry 9 for Grade 9 ROSE had no successor and was soft-archived as `ATLAS_STALE_WITH_GRADES`. Its grades still existed at that moment.

The grade data was lost later, not by the ATLAS removal itself: at 06:40 UTC an administrator ran **Clear Demo Data → Clear Grades**, which deletes every grade row for the school year regardless of assignment status, and the subsequent **Seed Scores** run at 06:41 UTC only seeds **active** class assignments. Because Applied Chemistry 9 was still archived, it received no grades. EnrollPro's grade pull then returned the subject with `T1/T2/T3 = null`, `finalRating = null`, and status `NG` — appearing as "missing grades."

The class was recovered the same morning: the assignment was restored as a `MANUAL` assignment (protected from ATLAS stale-check), 30 FINALIZED grades were generated for the 10 enrolled learners, and EOSY finalization was re-run. The EnrollPro grade pull was verified to return Applied Chemistry 9 with complete ratings.

**Important distinction:** the teacher's inability to sign in to EnrollPro (`403 TEACHER_ACCESS_RESTRICTED` for subject teachers without an advisory/administrative assignment) is **not** the cause. EnrollPro pulls SMART grades server-to-server using the integration API key; it does not depend on the teacher's EnrollPro portal session.

---

## 2. Impact

| Area | Impact |
|---|---|
| **SMART class record** | Applied Chemistry 9 (ROSE) had 0 grade rows for all 10 enrolled learners; every other ROSE subject had 10 learners × T1–T3 = 30 grades. |
| **SF9 / SF10 / EOSY** | The subject was absent from the finalized grade set; promotion snapshots were incomplete for that subject. |
| **EnrollPro grade outcomes** | `POST /api/integration/smart/sections/:sectionId/sync-grades` returned Applied Chemistry 9 as `NG` (null T1/T2/T3, null final rating). EnrollPro EOSY reconciliation could not see the subject's grades. |
| **Learner promotion** | Not changed. `evaluatePromotion` excludes null-rated rows from the general average, so learners remained `PROMOTED` while a subject silently showed no grades — a data-completeness risk rather than a promotion error. |
| **Data loss** | The original grade rows were deleted by the 06:40 "Clear Grades" action. Recovery regenerated equivalent finalized grades from the deterministic demo-grade generator; original item-level scores were not preserved. |

---

## 3. Timeline (UTC / PHT)

| Time (UTC) | Time (PHT) | Event | Source |
|---|---|---|---|
| 06:01:17 | 14:01:17 | ATLAS sync archived 10 class assignments for teacher 2000076 after he disappeared from the ATLAS feed. Applied Chemistry 9 (ROSE) recorded as `ATLAS_STALE_WITH_GRADES`; the other 9 as `ATLAS_REASSIGNED` with successors. | Audit log |
| 06:01:17 | 14:01:17 | Applied Chemistry 9 assignment soft-archived: `isActive=false`, `archivedAt=06:01:17.958Z`, `archivedReason=ATLAS_STALE_WITH_GRADES`, `successorTeacherId=null`. | DB record |
| 06:19–06:21 | 14:19–14:21 | Five failed SMART logins for `2000076` (password mismatch). Not related to the grade gap; resolved separately by resetting the local password. | Audit log |
| 06:40:41 | 14:40:41 | Admin ran **Dev Seed: Clear Grades** — cleared all grades/snapshots/remedial/prior-school demo records for SY 2025-2026, including the grades attached to the archived Applied Chemistry assignment. | Audit log |
| 06:41:12 | 14:41:12 | Admin ran **Dev Seed: Scores** — regenerated simulated grades only for `isActive=true` assignments. Applied Chemistry 9 remained archived and was skipped. | Audit log + seed code |
| ~06:50 | ~14:50 | Recovery performed: assignment restored as `MANUAL`, 30 FINALIZED grades generated, EOSY re-finalized for ROSE. | Repair run output |
| ~06:52 | ~14:52 | EnrollPro `sync-grades` verified: Applied Chemistry 9 returned with complete ratings and `status=GRADED`. | API verification |
| 06:59:29 | 14:59:29 | Database was re-seeded/reset for a subsequent demo scenario; the 2025-2026 cohort is no longer present in the current database. Evidence above was captured from the live audit trail before this reset. | DB recreate timestamps |

---

## 4. Root Cause Analysis

### 4.1 Trigger — mid-year removal from ATLAS

ATLAS is the authoritative source for the published teaching load. When teacher 2000076 no longer appeared in the ATLAS faculty/effective-load feed, the ATLAS stale-check compared his current SMART assignments against the desired assignment pairs and archived every assignment that was no longer in the published load.

For Applied Chemistry 9 (ROSE) there was no replacement teacher in ATLAS, so the assignment could not be classified as a reassignment. Because it still had grade rows at that instant, it was archived as `ATLAS_STALE_WITH_GRADES` rather than deleted or reassigned.

At this point the grades were still present and EnrollPro could still have read them: the grade-outcome endpoint filters class assignments by **school year only**, not by `isActive`, so archived assignments remain in the fetched subject list.

### 4.2 Proximate cause — demo clear + re-seed skipped the archived class

The actual data gap was created by two admin actions:

1. **Clear Grades** (`POST /admin/dev/seed-scores`, action `clear`) deletes every grade row for the school year:
   `prisma.grade.deleteMany({ where: { classAssignment: { schoolYear } } })` — no `isActive` filter.
2. **Seed Scores** (`action: seed`) regenerates grades only for active assignments:
   `where: { sectionId, schoolYear, isActive: true }`.

The archived Applied Chemistry assignment was therefore emptied and never repopulated. Every other ROSE subject was active and was re-seeded, which is why the gap looked isolated to Applied Chemistry.

### 4.3 Why EnrollPro showed the subject as missing

`POST /api/integration/smart/sections/:sectionId/sync-grades`:

- Includes all class assignments for the section and school year, **including archived ones** (no `isActive` filter).
- Returns only grades with `status = FINALIZED`.
- Applies `finalizeSubjectRows`, which emits a subject row even when no term has a value: `T1/T2/T3 = null`, `finalRating = null`, `remarks = null`, `status = "NG"`.

With zero grade rows for Applied Chemistry 9, EnrollPro received a valid response containing the subject but with no ratings — indistinguishable from "not yet encoded" and surfaced as missing grades.

### 4.4 What is not the cause

- **Teacher's EnrollPro login restriction.** EnrollPro returns `403 TEACHER_ACCESS_RESTRICTED` for subject teachers without an advisory/administrative assignment ("Please use SMART for grading and classroom records"). SMART's grade pull endpoint uses the `x-enrollpro-api-key` service key and does not depend on the teacher's portal account or session.
- **ATLAS removal alone.** The archive preserved the grade rows. Had the demo clear/re-seed not run, the archived assignment's grades would still have been returned by the grade-outcome endpoint.
- **SMART authentication.** The teacher's local SMART password mismatch affected only his own login; it did not affect section grade data or the EnrollPro integration.

### 4.5 Contributing factors

1. The demo seed deliberately ignores archived assignments (`isActive: true`), but the clear step deletes grades for archived and active assignments alike — an asymmetric clear/seed pair.
2. A mid-year ATLAS removal without a successor leaves an active section with a subject that has no active assignment; nothing blocks or flags the subsequent clear/re-seed.
3. The grade-outcome contract reports `NG` rows without a separate missing-subject signal, so EnrollPro cannot distinguish "no grades encoded" from "grades not applicable."
4. Null-rated subjects are excluded from the general average in `evaluatePromotion`, so learner promotion can look complete while a subject is ungraded.

---

## 5. Recovery and Verification

Actions taken on 2026-11-26:

1. Restored ClassAssignment `cmwmhhm9700i0lcvetsa2gahp`:
   `isActive=true`, `archivedAt=null`, `archivedReason=null`, `successorTeacherId=null`, `source=MANUAL` (protected from future ATLAS stale-check archiving).
2. Generated FINALIZED grades for the 10 enrolled learners, T1–T3 (30 rows), using the canonical seed grade builder and the subject's canonical weights (WW/PT/QA = 20/50/30), reusing each learner's existing Science-Chemistry targets to stay consistent with their STE tier (grades 85–100, all `Passed`).
3. Re-ran `finalizeSectionEosy` for ROSE: 10 learners processed, 30 EOSY snapshots created, 0 remedial rows cleared. Promotion statuses remained `PROMOTED` for the 10 enrolled learners.
4. Verified the EnrollPro-facing endpoint returned Applied Chemistry 9 with `T1/T2/T3 = 85/85/85`, `finalRating = 85`, `remarks = "Passed"`, `status = "GRADED"` for the sampled learner, and `outcomesSynced = 10`.

Post-recovery assignment state: `isActive=true`, `source=MANUAL`, 30 grades (10 per term), 30 EOSY snapshots.

---

## 6. Corrective and Preventive Actions

| # | Action | Owner | Priority | Status |
|---|---|---|---|---|
| 1 | Make the demo seed detect active sections with archived, successor-less assignments and either seed them or fail loudly with the affected subject list. | SMART dev | High | Open |
| 2 | Change "Clear Grades" to warn/require confirmation when it will delete grades attached to archived assignments with no successor. | SMART dev | High | Open |
| 3 | Add a data-integrity check: every enrolled learner's active section must have a graded subject row for each active/archived assignment; surface gaps in Admin → System Health and Rollover Status. | SMART dev | High | Open |
| 4 | Extend the grade-outcome contract with an explicit `missingSubjects` / `ungraded` list and an assignment `archived` flag so EnrollPro can display "missing grades" instead of silently accepting `NG`. | SMART + EnrollPro | Medium | Open |
| 5 | Add an ATLAS-removal runbook: when a teacher leaves mid-year, require an admin to assign a successor before the next clear/seed/EOSY cycle; badge unresolved removed assignments in the admin dashboard. | SMART admin/dev | Medium | Open |
| 6 | Take a database backup before running any demo clear/reset (`pnpm run db:backup`). | SMART admin | Medium | Open |
| 7 | Add a regression test: archive a graded assignment, run clear + seed, assert the active section has no `NG` subjects. | SMART dev | Medium | Open |

---

## 7. Evidence Appendix

### 7.1 Audit log entries (verbatim)

```
2026-11-26T06:01:17.963Z | UPDATE | Atlas Sync | ClassAssignment
Atlas sync archived 10 stale assignment(s): Science - Chemistry 10 (DIAMOND) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Science - Earth Science 10 (DIAMOND) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Science - Biology 10 (SILVER) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Science - Chemistry 9 (ORCHID) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Science - Biology 9 (ROSE) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Applied Chemistry 9 (ROSE) — ROBERTO ALCANTARA [ATLAS_STALE_WITH_GRADES];
Science - Chemistry 7 (LUNA) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Science - Earth Science 8 (MAKA-DIYOS) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Science - Earth Science 9 (ORCHID) — ROBERTO ALCANTARA [ATLAS_REASSIGNED];
Science - Biology 9 (DAISY) — ROBERTO ALCANTARA [ATLAS_REASSIGNED]

2026-11-26T06:40:41.413Z | UPDATE | ADMIN | Dev Seed: Clear Grades
Cleared grades/snapshots/remedial/prior-school demo records for 2025-2026

2026-11-26T06:41:12.886Z | UPDATE | ADMIN | Dev Seed: Scores
Seeded simulated scores for 2025-2026 (finalized + EOSY)
```

The `ATLAS_STALE_WITH_GRADES` reason is assigned only when the assignment had a non-zero grade count at archive time — direct evidence that grades existed when the teacher was removed from ATLAS.

### 7.2 Database state before recovery

- Applied Chemistry 9 (ROSE): `isActive=false`, `archivedAt=2026-11-26T06:01:17.958Z`, `archivedReason=ATLAS_STALE_WITH_GRADES`, `_count.grades=0`.
- All other ROSE subjects: `_count.grades=30` (10 enrolled learners × T1–T3).
- Section: 10 `ENROLLED` + 8 `TRANSFERRED` learners; 10 `PROMOTED` promotion statuses.

### 7.3 EnrollPro grade-pull verification after recovery

```
POST /api/integration/smart/sections/cmwmgr1r802q3m8ve4eod1pbs/sync-grades
success=true, outcomesSynced=10

subjectGrades[] contains:
{
  "subjectCode": "STE_APPLIED_CHEM9",
  "subjectName": "Applied Chemistry 9",
  "teacher": "ROBERTO ALCANTARA",
  "T1": 85, "T2": 85, "T3": 85,
  "finalRating": 85,
  "remarks": "Passed",
  "status": "GRADED"
}
```

### 7.4 Code references

- ATLAS stale-check and archive reasons: `server/src/lib/atlasSync.ts` (archive block, `MANUAL` protection).
- Demo clear: `server/src/routes/admin-sub/system.ts` (`/dev/seed-scores`, `action=clear`).
- Demo seed active-only filter: `server/prisma/seed-teacher-scores.ts` (`isActive: true` in class-assignment queries).
- EnrollPro grade-outcome endpoint: `server/src/routes/integration.ts` (`/smart/sections/:sectionId/sync-grades`).
- Subject row finalization / `NG` status: `server/src/lib/promotion.ts` (`finalizeSubjectRows`).
- EnrollPro teacher login restriction (not the cause): `server/src/lib/enrollproClient.ts` (`validateEnrollProTeacherCredentials`).

---

## 8. Conclusion

The missing Applied Chemistry 9 grades were **not** caused by Roberto Alcantara losing access to EnrollPro. His removal from ATLAS correctly archived the class in SMART. The grade data was then deleted by the demo "Clear Grades" action and not regenerated because the demo seed only covers active assignments. EnrollPro's server-to-server grade pull consequently received an `NG` subject row with no ratings.

The class is recovered and the assignment is now `MANUAL`, so future ATLAS syncs will not archive it again. The preventive actions above address the clear/seed asymmetry and add detection for this class of gap.
