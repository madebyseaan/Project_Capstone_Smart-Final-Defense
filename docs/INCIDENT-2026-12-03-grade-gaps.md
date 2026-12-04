# Incident Report — 2024-2025 T1 Grade Gaps

**Date:** 2026-12-03
**System:** SMART (Student Management and Records Tracking)
**Reported by:** Registrar Term Finalization page (screenshot)
**Severity:** High — EOSY is finalized while 11 active subjects have no grades in any term
**Status:** Root cause confirmed from database + audit + sync history; remediation pending

---

## 1. Summary

The Term Finalization page for **SY 2024-2025, T1** shows **11 grade gaps** (113 missing learner-subject rows). The same 11 class assignments have **zero grade rows in T1, T2, and T3**.

The gaps are real, but they were **not caused by a "seed login"** and **not caused by the seed deleting those subjects' grades**.

The cause is a sequencing race:

1. The active school year was rolled over to 2024-2025 at **2026-12-02 13:54 UTC**.
2. ATLAS published an initial teaching load at **14:42 UTC**; the demo seed ran at **15:15** and again at **15:32 UTC**.
3. ATLAS published a **revised teaching load at 15:37 UTC** and created **12 new class assignments at 15:37:37 UTC** — five minutes after the last seed finished. Eleven were new learning areas with no grades; the twelfth was a Filipino 7 reassignment whose active counterpart already had grades.
4. The seed only writes grades for class assignments that exist **at the moment it runs**. Those 11 gap-causing assignments did not exist, so they never received grades.
5. The seed's own post-seed completeness gate passed because the 11 gap-causing assignments did not exist when the gate ran.

The 11 gap-causing assignments and the 11 gaps match exactly (1:1).

---

## 2. Impact

- **11 subject-section gaps** in T1; **113 missing learner-subject rows**.
- The same 11 assignments have no grades in **T2 and T3** as well — **339 missing learner-subject rows** across the year.
- Affected sections:
  - Grade 7: AGUINALDO, BONIFACIO, MABINI
  - Grade 8: MAKABANSA, MAKAKALIKASAN, MAKATAO
- **EOSY is finalized** for these sections, but EOSY was finalized during the seed at ~15:32 UTC, **before** the 11 assignments were created at 15:37:37 UTC. The EOSY promotion decisions therefore did not include those 11 subjects.
- Term Unfinalize is disabled because EOSY is finalized, so the missing subjects cannot be finalized through the normal term flow until EOSY is unfinalized. The demo seed's clear-first step bypasses this by deleting the year's grade snapshots and resetting `Enrollment.promotionStatus` before it reseeds and re-runs EOSY finalize.
- No evidence of lost real grades: all **2,601** current 2024-2025 grade rows were created by the seed at **15:31:57–15:32:16 UTC**, and there was no teacher login between the 13:54 rollover and the 15:15 seed. The 11 late assignments had no grades to lose.

---

## 3. The exact gaps

| # | Section | Subject | Missing |
|---|---|---|---|
| 1 | AGUINALDO (G7) | Araling Panlipunan 7 (AP7) | 11 / 11 |
| 2 | BONIFACIO (G7) | Araling Panlipunan 7 (AP7) | 10 / 10 |
| 3 | MABINI (G7) | Araling Panlipunan 7 (AP7) | 10 / 10 |
| 4 | MABINI (G7) | MAPEH 7 (MAPEH7) | 10 / 10 |
| 5 | MAKABANSA (G8) | Araling Panlipunan 8 (AP8) | 10 / 10 |
| 6 | MAKAKALIKASAN (G8) | Araling Panlipunan 8 (AP8) | 11 / 11 |
| 7 | MAKAKALIKASAN (G8) | MAPEH 8 (MAPEH8) | 11 / 11 |
| 8 | MAKATAO (G8) | Biotechnology 8 (STE_BIOTECH8) | 10 / 10 |
| 9 | MAKATAO (G8) | Science - Biology 8 (SCI_BIO8) | 10 / 10 |
| 10 | MAKATAO (G8) | Science - Chemistry 8 (SCI_CHEM8) | 10 / 10 |
| 11 | MAKATAO (G8) | Science - Earth Science 8 (SCI_ES8) | 10 / 10 |

All 11 are `ENROLLED_SUBJECT_WITHOUT_GRADES` — every enrolled learner in the section is missing the T1 grade.

---

## 4. Evidence

### 4.1 The 11 gap-causing assignments were created after the seed

Every one of the 11 gap-causing rows has:

- `ClassAssignment.createdAt` between **2026-12-02T15:37:37.333Z** and **2026-12-02T15:37:37.457Z**
- `isActive = true`
- `COUNT(Grade) = 0` for T1, T2, and T3

A twelfth row created in the same second (AGUINALDO `FIL7`) did not create a gap because the section's active `FIL7` assignment already holds grades; the late duplicate was later archived as stale (`ATLAS_STALE_NO_GRADES`).

The last score seed audit entry is **2026-12-02T15:32:30.169Z** (`Dev Seed: Scores`).

The seed's post-seed completeness gate (`seed-teacher-scores.ts:1285-1341`) only sees assignments that exist at that moment. It found none missing, exited `0`, and the endpoint returned success. ATLAS added the 11 gap-causing assignments five minutes later.

### 4.2 Audit trail

| UTC | Event |
|---|---|
| 2026-12-02 13:54:24 | EnrollPro rollover: 2023-2024 archived, **2024-2025 activated** |
| 2026-12-02 14:42:34 | ATLAS sync applies initial load (`created=117` upserts) |
| 2026-12-02 15:14:32 | Admin login (`1234501` / Jose Rizal) |
| 2026-12-02 15:15:06 | `Dev Seed: Scores` — 2024-2025, EnrollPro cases, finalized + EOSY |
| 2026-12-02 15:15:11 | `Dev Seed: Attendance` |
| 2026-12-02 15:32:30 | `Dev Seed: Scores` — second run, finalized + EOSY |
| 2026-12-02 15:32:33 | Scheduled sync — ATLAS `created=0` (no new load) |
| **2026-12-02 15:37:33** | **Scheduled sync — ATLAS `created=128`; 12 new assignments created at 15:37:37 (11 gap-causing + 1 FIL7 reassignment)** |
| 2026-12-02 15:37:37 | Atlas archived 1 stale assignment (`Filipino 7` / AGUINALDO / reassigned) |
| 2026-12-02 18:50:19 | Another ATLAS sync creates 5 more assignments (see §7) |
| 2026-12-03 03:19:42 | Registrar login — screenshot taken around this time |
| 2026-12-03 03:20:21 | Scheduled sync updates assignment timestamps; no grades added |

The `Dev Seed` audit entries show actor `ADMIN` because `createAuditLog` falls back to the role when `req.user` has no first/last name (`server/src/lib/audit.ts:37`). The actual authenticated login was `1234501` (Jose Rizal) at 15:14:32. There is only one ADMIN user in the database.

### 4.3 No surviving pre-seed grade rows

- `MIN(Grade.createdAt)` for 2024-2025 = **2026-12-02T15:31:57.547Z**
- `MAX(Grade.createdAt)` = **2026-12-02T15:32:16.600Z**
- 2,601 grade rows total; 867 per term; all `FINALIZED`
- No current grade row predates the first seed at 15:15
- No teacher login between the 13:54 rollover and the 15:15 seed

This confirms the current 2024-2025 grade data is the seed's output. It does not prove that no grade was ever deleted by the first seed's clear step, but the 11 gaps are unrelated to that step: those assignments did not exist at either seed run.

### 4.4 2023-2024 is not involved

2023-2024 was archived during the 13:54 rollover. Its grades were seeded on 2026-11-30 and were preserved (rollover archived the assignments; it did not delete grades). The 11 gaps are in 2024-2025 sections only.

---

## 5. Root cause

### Primary cause — point-in-time seed vs. late ATLAS publish

- `server/prisma/seed-teacher-scores.ts:916-919` loads `classAssignment` rows **at run time** and seeds only those. A class created later cannot receive a grade.
- `server/src/lib/atlasClassAssignmentSync.ts:35-60` upserts new `ClassAssignment` rows with **no grades**. This is correct for ATLAS ownership, but it creates an empty class record.
- `server/src/routes/admin-sub/system.ts:666-675` only checks that `studentCount > 0` and `caCount > 0` before seeding. It does not require a stable ATLAS version or warn that a newer teaching load can arrive.
- The seed's one-shot completeness gate (`server/prisma/seed-teacher-scores.ts:1285-1341`) passed because the 11 rows did not exist at 15:32.

### Contributing causes

1. **`clearFirst: true`** (`src/pages/admin/components/DemoDataToolsCard.tsx:40`) makes the seed the sole source of 2024-2025 grades. When ATLAS later adds a class, it is immediately visible as "No grades."
2. **No post-seed reconciliation.** Nothing watches for active assignments created after the seed that have zero grades.
3. **EOSY does not gate on zero-grade subjects.** EOSY was allowed to finalize on the subject set that existed at 15:32. The 11 late subjects were not part of the promotion calculation.
4. **The gap panel is year-wide.** The page sends only `schoolYear` and `term` (`src/pages/registrar/TermFinalization.tsx:212`); the Grade 7 filter is client-side only. So the screenshot shows Grade 8 gaps under a "Grade 7" filter, and the "3 sections / 104 subjects / 69 finalized" header mixes filtered and unfiltered numbers. The "No grades" badge on a section card means `noGradeSubjects > 0` — at least one subject is empty, not the whole section.
5. **The warning's System Health claim is not true today.** `server/src/index.ts:560` runs the daily completeness check only for terms with `TermGradeLock`; 2024-2025 has no term or year locks. There is also no grade-gap card on the Admin System Health page. The message "the gap stays visible on Admin → System Health" is inaccurate.
6. **The demo seed is hard-scoped to the active SY.** The endpoint calls `getActiveSchoolYearLabel()` (`server/src/routes/admin-sub/system.ts:591`), and the card only says "active school year." At the time, the active SY was 2024-2025. The admin cannot select or preview the target year in the card.

---

## 6. What this is not

- **Not a seeded login.** The demo seed endpoint requires `authenticateToken` + `requireAdmin`. The login at 15:14:32 was the real admin. The `ADMIN` label on the audit row is a name-fallback, not a username.
- **Not the destructive `prisma:seed` bootstrap.** That script wipes all domain tables and creates the ADMIN/REGISTRAR accounts (`server/prisma/seed.ts:68-82`). No such wipe occurred: 2023-2024 data from 2026-11-30 survived the 2024-2025 rollover.
- **Not deletion of 2023-2024 grades.** Those grades are intact and belong to the archived year.
- **Not the seed deleting the 11 subjects' grades.** The 11 assignments did not exist when either seed ran. There was nothing to delete.

---

## 7. Other observations

A second ATLAS change at **2026-12-02T18:50:19Z** created 5 more assignments. Two are active Grade 9 `SCI_BIO9` rows with zero grades (ROSE and TULIP); two are Grade 10 SILVER rows (that section has no enrolments); the fifth (ROSE `STE_APPLIED_CHEM9`) was later archived as an ATLAS reassignment.

The two Grade 9 `SCI_BIO9` rows are the same race condition. They do **not** appear in the 11-gap list because the Science rotation group for ROSE/TULIP already has grades from the other strands, and the completeness check groups by learning area. They are still a latent issue: an active strand with no grades can surface depending on term/rotation selection. Check them after remediation.

---

## 8. Remediation

### Option A — regenerate the demo year (recommended while 2024-2025 is still pure seed data)

1. Wait until the teaching load is stable. Confirm `SyncHistory` shows no new `ClassAssignment` rows for at least two sync cycles (10–15 minutes). The last new assignment was created at 18:50 UTC on 2026-12-02; the 03:40 UTC sync applied upserts but created no new rows, and 03:45 UTC was `created=0`.
2. Re-run **Seed Demo Data** with **Finalize grades (EOSY-ready)** ON. The seed's clear-first step deletes the year's grade rows/snapshots, remedial rows, and attendance, resets `Enrollment.promotionStatus`, then reseeds and re-runs EOSY finalize. Manual EOSY unfinalize is optional — do it first only if you want the EOSY page to show the reset before the seed runs.
3. Verify:
   - `buildGradeCompletenessReport("2024-2025", { terms: ["T1"] })` → 0 gaps
   - same for T2 and T3
   - every active 2024-2025 `ClassAssignment` with enrolled learners has grades for all three terms
4. Confirm no new assignments appear after the seed (check `SyncHistory` `atlas.created` and `ClassAssignment.createdAt`).

**Caveat:** only safe while 2024-2025 contains no real teacher-encoded grades or attendance. As of 2026-12-03 03:46 UTC, the database has no grade edits after the seed (`MAX(Grade.updatedAt) = 15:32:16Z`), no attendance created after the seed (`MAX(Attendance.createdAt) = 15:32:44Z`), no grade edit requests, and no PENDING remedial rows. If real data is entered later, use Option B instead.

### Option B — preserve current data

1. Unfinalize EOSY for the six affected sections.
2. Encode the 11 missing subjects (or run a targeted "fill missing grades" routine for those assignment IDs).
3. Re-finalize the term and EOSY.
4. Verify 0 gaps.

### Option C — no action

The warning remains, the 11 subjects remain without grades, and EOSY stays finalized on an incomplete subject set. Not recommended for a demo or for real records.

---

## 9. Preventive fixes

1. **Add a "fill missing grades" mode** to the dev seed: seed only active assignments (or learners) that have no grades, without clearing the year. This is the safest repair for late ATLAS classes.
2. **Reconcile after every ATLAS sync.** If a new active `ClassAssignment` is created for a school year that already has seeded/finalized grades, write an audit log and show an admin banner. A `lastDevSeedAt` marker in `SystemSettings` makes this cheap.
3. **Gate EOSY finalize on zero-grade active subjects**, or require an explicit override that lists the gaps. Term finalization already warns but allows; EOSY should at least show the same warning.
4. **Scope the Term Finalization summary and gap panel to the selected grade/section**, or label them "whole year." The current screenshot is internally inconsistent (Grade 7 filter, Grade 8 gaps, 3 sections vs 104 subjects).
5. **Fix the System Health claim.** Either add a grade-gap card and make the daily check evaluate the current/any term with grades (not only locked terms), or change the warning text to point to Term Finalization / Audit Logs.
6. **Improve audit attribution.** Pass `firstName`/`lastName` into `req.user` or resolve the user by ID in `createAuditLog`, so dev actions show "Jose Rizal" instead of "ADMIN." This is what made the incident look like a seed-login action.
7. **Add a seed freshness guard.** The seed endpoint can compare the ATLAS teaching-load version before and after the run, and refuse to report "EOSY-ready" if the version changed during the seed.

---

## 10. Verification performed

Read-only checks against the live database:

- `SystemSettings` active year/term and term dates
- `SchoolYear` status and rollover timestamps
- `AuditLog` for `Dev Seed`, `Atlas Sync`, and logins (2026-12-02 14:00–19:30 UTC; 2026-12-03)
- `SyncHistory` for 2026-12-02 13:30–20:00 UTC
- `ClassAssignment.createdAt` and `Grade` counts for all 2024-2025 active assignments
- `Grade.createdAt` range and status counts
- `Enrollment.promotionStatus` (3 RETAINED, 89 PROMOTED)
- `TermGradeLock` / `YearGradeLock` (2024-2025 has none)
- `buildGradeCompletenessReport("2024-2025", { terms: ["T1", "T2", "T3"] })` (11 gaps / 113 missing per term)

No data was modified during this investigation.

---

## 11. Key code references

- Seed loop over existing assignments: `server/prisma/seed-teacher-scores.ts:916-919`
- Seed post-seed completeness gate: `server/prisma/seed-teacher-scores.ts:1285-1341`
- ATLAS assignment upsert (no grades): `server/src/lib/atlasClassAssignmentSync.ts:35-60`
- Dev seed endpoint pre-check and args: `server/src/routes/admin-sub/system.ts:570-777`
- Term-finalization completeness call (term only, no grade filter): `server/src/routes/registrar/termFinalization.ts:94-104`
- Frontend API call (no grade filter): `src/pages/registrar/TermFinalization.tsx:212`
- Daily completeness check (locked terms only): `server/src/index.ts:547-588`
- Audit name fallback: `server/src/lib/audit.ts:37`
