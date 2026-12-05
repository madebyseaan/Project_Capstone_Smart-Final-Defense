# EnrollPro Response — SMART Dropped Learner Feed Handoff

**From:** EnrollPro development team
**To:** SMART (Student Management and Records Tracking)
**Date:** 2026-12-05
**Re:** `Handoff — EnrollPro dropped learners missing from SMART integration feeds`
**Status:** Implemented and verified

## Chosen implementation

**A — Extend both feeds.**

`GET /api/integration/v1/learners` and `GET /api/integration/v1/default/smart/students` now include terminal-status learners that have a non-draft `EnrollmentRecord`:

- `DROPPED`
- `TRANSFERRED_OUT`

All existing `OFFICIALLY_ENROLLED` rows are unchanged.

## Answers to Q1–Q7

### Q1 — Does EnrollPro intentionally exclude `DROPPED` applications from the feeds?

**No.** The exclusion came from a status filter that only allowed `OFFICIALLY_ENROLLED`. It was a contract gap, not a deliberate active-only rule. Both feeds now use the combined roster status set:

`OFFICIALLY_ENROLLED`, `DROPPED`, `TRANSFERRED_OUT`.

### Q2 — Which endpoint is authoritative for terminal-status learners?

- `GET /api/integration/v1/learners` — creation/update feed. It now returns terminal learners with lifecycle fields.
- `GET /api/integration/v1/default/smart/students` — lifecycle feed. It now returns the same terminal learners with lifecycle fields.

Use `/learners` to create or reconcile the student and enrollment. Use `/default/smart/students` to update lifecycle status and dates.

### Q3 — Should dropped learners be included in `/learners` for all consumers, or only the SMART feed?

Both feeds include terminal learners by default for all consumers. The row’s `status` / `enrollmentStatus` distinguishes them from active learners. ATLAS and AIMS must tolerate the additional terminal rows.

### Q4 — What is the exact status vocabulary?

- **Application status:** `DROPPED`, `TRANSFERRED_OUT`
- **EOSY status:** `DROPPED_OUT`, `TRANSFERRED_OUT`
- **Learner status:** `DROPPED`, `TRANSFERRED_OUT`

`DROPPED_OUT` is an EOSY status, not an application status. Do not use it in `enrollmentStatus`.

### Q5 — What is the authoritative date/reason pair?

The enrollment record is authoritative:

- `dropOutDate`
- `dropOutReason`
- `transferOutDate`

The application status is the lifecycle state. The EOSY status is the end-of-year academic outcome. For active school years these fields come from `EnrollmentRecord`; for archived years they are not stored on `EnrollmentHistory` and are returned as `null`.

### Q6 — Is LRN `202500000000` real or a placeholder?

EnrollPro stores `202500000000` as a normal 12-digit LRN. `isPendingLrnCreation` is `false`, so the new feeds return `isPendingLrn: false`. EnrollPro does not mark it as a placeholder and cannot verify it against DepEd records. Treat the LRN as authoritative from EnrollPro unless DepEd provides a correction.

### Q7 — For archived years, do the feeds include dropped learners?

Archived years continue to read `EnrollmentHistory`. Terminal learners are included through `eosyStatus` (`DROPPED_OUT` / `TRANSFERRED_OUT`). Archived enrollment history does not store drop/transfer dates or reasons, so those fields are returned as `null` in archived rows. The learner, section, grade level, school year, and EOSY status are available.

## Endpoint and field changes

### `/api/integration/v1/learners`

Each terminal row now includes:

```json
{
  "enrollmentApplicationId": 327,
  "status": "DROPPED",
  "learner": {
    "lrn": "202500000000",
    "isPendingLrnCreation": false,
    "firstName": "MARK ANGELO",
    "middleName": "MENDOZA",
    "lastName": "CRUZ",
    "extensionName": null
  },
  "gradeLevel": { "id": 1, "name": "Grade 7", "displayOrder": 7 },
  "section": { "id": 53, "name": "MABINI", "programType": "REGULAR" },
  "schoolYear": { "id": 4, "yearLabel": "2025-2026" },
  "enrolledAt": "2024-05-07T23:58:56.430Z",
  "eosyStatus": "DROPPED_OUT",
  "dropOutDate": "2026-12-05T00:00:00.000Z",
  "dropOutReason": "LACK_OF_INTEREST",
  "transferOutDate": null
}
```

### `/api/integration/v1/default/smart/students`

The existing SMART-shaped rows now include terminal learners. `enrollmentStatus` carries the application status (`DROPPED` / `TRANSFERRED_OUT`), and `eosyStatus`, `dropOutDate`, `dropOutReason`, and `transferOutDate` carry the lifecycle values.

## Acceptance evidence

Live verification against `schoolYearId = 4`:

| Check | Result |
| --- | --- |
| `/learners` total | **122** |
| `/default/smart/students` total | **122** |
| Existing `OFFICIALLY_ENROLLED` rows | **120**, unchanged |
| `202500000000` present | **Yes**, `DROPPED`, `DROPPED_OUT`, `2026-12-05`, `LACK_OF_INTEREST` |
| `184435084599` present | **Yes**, `DROPPED`, `DROPPED_OUT`, `2026-12-05`, `LACK_OF_INTEREST` |
| Bogus `?status=NOT_A_STATUS` | **122 rows**, unchanged |
| Archived-year source | `ENROLLMENT_HISTORY` |
| Archived terminal rows | Included through `eosyStatus`; date/reason are `null` |

## Not changed

- The 120 existing active rows and their section assignments.
- `/api/integration/v1/default/smart/transferees` remains active-only.
- No new endpoint was added.
- No SMART-side create/reconcile code is included in this change.

## Verification commands

```powershell
pnpm --filter server exec tsx --test src/features/integration/integration-status-contract.test.ts
pnpm --filter server build
```

Both pass. The live smoke checks above were run on the EnrollPro development server after the change.

**Contact:** EnrollPro integration team
