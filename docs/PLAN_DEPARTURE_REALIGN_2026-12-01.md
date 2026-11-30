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

Status: **VERIFIED LIVE, 2026-12-01.** ATLAS release `88f5a173` already returns the
top-level `departures` key on `GET /faculty-assignments/effective` for both school years
(`schoolId=1`, year `2` and year `1`). The list is `[]` because no departure is recorded yet.
`source.contractVersion` is `2`. So the only thing missing is a departure entry, not a release.

## What is already built (main @ fbaedbf)

| Piece | Where |
|---|---|
| Explicit departure engine: archive `TEACHER_DEPARTED`, term derivation, successor link, cover-period close, suspension, audit | `server/src/lib/departure.ts` |
| Admin API preview/record/cancel | `server/src/routes/admin-sub/departure.ts` |
| Admin page | `src/pages/admin/TeacherDepartures.tsx` (nav item removed, route kept at `/admin/departures`) |
| Scheduler applies future-dated departures (archive + hand-over + suspend) | `server/src/lib/departure.ts` (`applyDueDepartures`) |
| `DEPARTED` labels in class list | `src/pages/teacher/ClassRecordsList.tsx` |
| Term tests 5/5 | `server/src/__tests__/departure-term.test.ts` |
| `departures[]` adapter | `server/src/lib/atlasDepartures.ts` + `atlasSync.ts` |
| Auto-departure from `employmentStatus` | **REMOVED** — not the contract signal |

## The realignment — DONE (2026-12-01)

1. **Wrong trigger removed.** The `employmentStatus` loop is gone. ATLAS confirmed the signal
   is `departures[]`. A teacher missing from `/faculty` is "missing from feed".

2. **`departures[]` adapter** — `server/src/lib/atlasDepartures.ts` (tolerant normalize +
   class matching) wired into `atlasSync.ts` after the effective-load parse:
   - `facultyId` → `facultyIndex.byAtlasId`, fallback `facultyExternalId` → `byExternalId`.
   - `reason` → `RESIGNED` / `LEFT`, unknown → `OTHER` (never guessed).
   - `on` → effective date (strict `YYYY-MM-DD`, rejects rolled-over dates).
   - `toFacultyId` / `toFacultyExternalId` → per-class successor; null stays null.
   - `SCHEDULED` stores; `ACTIVE` applies. Malformed entries are skipped by name.

3. **`recordDeparture` extended** — `state`, `source`, reason union
   `"RESIGNED" | "LEFT" | "OTHER"`. `SCHEDULED` stores `departureState`,
   `departureSource`, `departureSuccessors` and touches nothing else.

4. **Reactivation hole closed** — `ensureAtlasClassAssignment` refuses a departed owner
   (`skipped-departed`), the upsert loop skips departed loads, and the stale-check preserves
   departed rows (never re-labels `TEACHER_DEPARTED` as `ATLAS_STALE_*`, never reactivates).
   A departure in effect = `departureState: ACTIVE` or `departureEffectiveAt <= today`;
   a future SCHEDULED departure does not block teaching.

5. **Scheduler now really applies** — `applyDueDepartures` archives the load, hands over the
   stored successors, closes cover periods and suspends. It previously only suspended.

6. **Unknown/missing `departures`** (older feed) → no change. Never infer.

## Contract test cases — DONE

- `SCHEDULED` future → class active, account active, intent stored.
- Due date → archived `TEACHER_DEPARTED`, successor inherited, account suspended, term derived.
- `toFacultyId: null` → archived, `needsTeacher` counted.
- Feed without `departures` → no change.
- Replay → `DEPARTURE_ALREADY_RECORDED`, no double archive.
- After a departure, a later feed that still lists the owner does not reactivate.

Tests:
- `server/src/__tests__/atlas-departures.test.ts` — 23 pure tests.
- `server/src/__tests__/departure-apply.test.ts` — 3 DB tests (test DB only).
- `server/src/__tests__/departure-term.test.ts` — 5 term tests.

## Current live data state

- **Navarro (1000014) is restored**: `ACTIVE`, no departure fields, both TLE classes active,
  `departureTerm` cleared. Cruz's two test assignments (0 grades) were deleted.
- **Ramos leave** is live: ENG8 MAKABANSA covered by Mendoza, 1–12 Dec.
- **Reyes leave** is live: AP9 ROSE/TULIP, AP10 SILVER covered by Fernandez.
- Grades: 3,030. Do not recompute anything.

## Gates

- G0 baseline counts + verify on `smart_test_db` — done (`smart_db`: 3,030 grades unchanged).
- G1 adapter unit tests — done (23 + 5 term).
- G2 reactivation guard test — done (unit + DB lifecycle).
- G3 schema on test DB — done (`db push`), then `migrate deploy` on `smart_db`
  (`20261201020000_add_departure_intent`, additive/nullable).
- G4 Playwright: teacher list `DEPARTED`, admin page, successor view — **pending**.
- G5 anti-regression: `smart_db` counts, PM2 logs — done (sync clean, archived 0).
- G6 live test **only after a departure entry appears** in the ATLAS feed — pending.
  The field itself is live (`departures: []`), so no release wait is needed.

Do not run a live resignation before a real departure entry exists. The manual page is the
correction path, not the primary trigger.
