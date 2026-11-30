# PLAN — Departure realignment to the ATLAS contract (2026-12-01)

Context is low. This file is the handoff. Read it first, then continue.

## Contract (ATLAS answers, 2026-12-01)

Source: `smart-teacher-departure-answers-2026-12-01.md` (attachment).

ATLAS will add a **top-level `departures` list** to the effective feed
(`GET /api/v1/faculty-assignments/effective`):

```
departures: [{
  facultyId, facultyExternalId,
  reason: "RESIGNED" | "LEFT",
  on: "YYYY-MM-DD",                     // effective date
  state: "SCHEDULED" | "ACTIVE",
  classes: [{ subjectId?, sectionId?, toFacultyId|null, toFacultyExternalId|null }]
}]
faculty.transferredFrom                  // on each handed-over class
```

Rules from ATLAS:

- **Stop inferring from disappearance.** Archive with the named successor and reason.
- ATLAS never picks a successor; the school does. Unassigned → `toFacultyId: null`.
- No `RETIRED` / `TRANSFERRED`; only `RESIGNED` or `LEFT`.
- `SCHEDULED` = future; `ACTIVE` = in effect.
- Advisers: `/faculty/advisers` mirrors EnrollPro; treat as fallback, never overwrite EnrollPro.
- EnrollPro will later send `serviceStatus` (`ON_LEAVE`, `RETIRED_RESIGNED`) with the date.

Status: `departures` ships with ATLAS cards **RESIGN-TRAIL** (building) and
**RESIGN-SCHEDULED** (next). Not live yet.

## What is already built (main @ fbaedbf)

| Piece | Where |
|---|---|
| Explicit departure engine: archive `TEACHER_DEPARTED`, term derivation, successor link, cover-period close, suspension, audit | `server/src/lib/departure.ts` |
| Admin API preview/record/cancel | `server/src/routes/admin-sub/departure.ts` |
| Admin page | `src/pages/admin/TeacherDepartures.tsx` (nav item removed, route kept at `/admin/departures`) |
| Scheduler applies future-dated departures | `server/src/index.ts` (`applyDueDepartures`) |
| `DEPARTED` labels in class list | `src/pages/teacher/ClassRecordsList.tsx` |
| Term tests 5/5 | `server/src/__tests__/departure-term.test.ts` |
| Auto-departure from `employmentStatus: "RESIGNED"` | `server/src/lib/atlasSync.ts` — **WRONG SIGNAL, DISABLED** |

## The realignment (do this)

1. **Keep the wrong trigger disabled.** `DEPARTURE_STATUSES` in `atlasSync.ts` is
   intentionally empty. Do not re-enable `employmentStatus` — ATLAS confirmed the signal is
   `departures[]`, not that field.

2. **Add the `departures[]` adapter** in `atlasSync.ts`, right after the effective-load
   parse and before the stale-check:

```ts
for (const dep of rawEffective.departures ?? []) {
  // map facultyId -> SMART teacher via facultyIndex.byAtlasId
  // reason: RESIGNED | LEFT
  // effectiveDate: dep.on
  // successors: dep.classes.map(c => ({ classAssignmentId, successorTeacherId: map(c.toFacultyId) }))
  // SCHEDULED -> store only (no archive, no suspension)
  // ACTIVE    -> archive + successors + suspension
}
```

3. **Extend `recordDeparture`** to accept `state: "SCHEDULED" | "ACTIVE"` and
   `source: "ATLAS" | "ADMIN"`:
   - `SCHEDULED` → store user departure fields only.
   - `ACTIVE` or date <= today → apply.
   - Reason union becomes `"RESIGNED" | "LEFT" | "OTHER"`.

4. **Guard the reactivation hole.** The ATLAS upsert (`ensureAtlasClassAssignment`) currently
   sets `isActive: true` and clears `archivedReason`, which **reactivated Navarro's classes
   while his account was suspended**. It must refuse to reactivate an assignment whose owner
   has `User.departureEffectiveAt` set.

5. **Unknown/missing `departures`** (older feed) → do nothing. Never infer.

## Contract test cases

- `SCHEDULED` for a future date → classes stay active, account active, departure stored.
- `ACTIVE` today → classes archived `TEACHER_DEPARTED`, successor from `toFacultyId`,
  account suspended, term derived from `on`.
- `ACTIVE` with `toFacultyId: null` → archived, flagged `NEEDS_A_TEACHER`.
- Feed without `departures` → no change.
- Replay the same payload → idempotent (no double archive, no `updatedAt` churn).
- After a departure, a later feed that still lists the owner must **not** reactivate.

## Current live data state

- **Navarro (1000014) is restored**: `ACTIVE`, no departure fields, both TLE classes active,
  `departureTerm` cleared. Cruz's two test assignments (0 grades) were deleted.
- **Ramos leave** is live: ENG8 MAKABANSA covered by Mendoza, 1–12 Dec.
- **Reyes leave** is live: AP9 ROSE/TULIP, AP10 SILVER covered by Fernandez.
- Grades: 3,030. Do not recompute anything.

## Gates

- G0 baseline counts + verify on `smart_test_db`.
- G1 adapter unit tests (SCHEDULED/ACTIVE/null successor/absent list/idempotent).
- G2 reactivation guard test.
- G3 schema on test DB only.
- G4 Playwright: teacher list `DEPARTED`, admin page, successor view.
- G5 anti-regression: `smart_db` counts, PM2 logs, banned patterns.
- G6 live test **only after ATLAS ships `departures`** and confirms the release SHA.

Do not run a live resignation before `departures` is live. The manual page is the only
trigger until then.
