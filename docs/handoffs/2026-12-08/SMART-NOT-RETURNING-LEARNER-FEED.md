# SMART Feed — Not-Returning Learner Contract

**Date:** 2026-12-08
**Owner:** EnrollPro
**Consumer:** SMART
**Status:** Implemented

## Why this document exists

A learner tagged **Not Returning** in EnrollPro is now recorded with a final
outcome: `TRANSFERRED_OUT` or `DROPPED`. Older records may still hold the legacy
intermediate status `TRANSFERRING_OUT`.

These learners often have **no official section and no final enrollment record**
because they left before sectioning.

EnrollPro publishes them as **terminal rows** with the same lifecycle fields as
an officially transferred learner. SMART must treat them as transferred out or
dropped even when `section` is `null`.

## Tagging flow in EnrollPro

The Pending Enrollment action now opens a modal with two outcomes:

- `Transferred Out` → application and learner status `TRANSFERRED_OUT`
- `Dropped Out` → application and learner status `DROPPED`

Both are stored directly on the current school year application.

## Endpoints

Use either feed. Both return the same learner identity and lifecycle meaning.

| Feed | Method | Path |
| --- | --- | --- |
| Learner roster | `GET` | `/api/integration/v1/learners` |
| SMART students | `GET` | `/api/integration/v1/default/smart/students` |

Authentication: send the machine key in `x-integration-key`.
Do not use staff cookies on these routes.

Common query parameters: `schoolYearId`, `page`, `limit`, `search`,
`gradeLevelId`. `schoolYearId` defaults to the active school year.

## What changed

`TRANSFERRING_OUT` and sectionless terminal outcomes are part of the SMART
roster status set:

```ts
OFFICIALLY_ENROLLED
DROPPED              // sectionless terminal rows included
TRANSFERRED_OUT      // sectionless terminal rows included
TRANSFERRING_OUT     // legacy Not Returning tag
```

Rows are included even when `enrollmentRecord` is `null` or still a draft.

## Normalized fields

SMART must read these fields from the row, never infer the lifecycle from the
presence or absence of a section.

| Field | Meaning |
| --- | --- |
| `status` (`/learners`) | Normalized lifecycle status. `TRANSFERRING_OUT` is returned as `TRANSFERRED_OUT`. |
| `enrollmentStatus` (`/default/smart/students`) | Same normalized lifecycle status. `TRANSFERRING_OUT` is returned as `TRANSFERRED_OUT`. |
| `applicationStatus` | Raw EnrollPro application status. May be `TRANSFERRING_OUT`, `TRANSFERRED_OUT`, or `DROPPED`. Diagnostic only. |
| `eosyStatus` | `TRANSFERRED_OUT` when the learner is Not Returning with the legacy status, even without a section. `DROPPED` rows keep their outcome. |
| `section` | `null` when the learner has no section yet. This is valid for terminal rows. |
| `enrolledAt` | `null` when no enrollment record exists. |
| `transferOutDate` | `null` unless a transfer-out was recorded on an enrollment record. |

## Example — Dropped Out learner without a section

`GET /api/integration/v1/default/smart/students`

```json
{
  "data": [
    {
      "enrollmentApplicationId": 912,
      "enrollmentStatus": "DROPPED",
      "applicationStatus": "DROPPED",
      "lrn": "202300000003",
      "isPendingLrn": false,
      "fullName": "REYES, EDUARDO D.",
      "firstName": "EDUARDO",
      "lastName": "REYES",
      "middleName": "DELA CRUZ",
      "extensionName": null,
      "gradeLevel": { "id": 2, "name": "Grade 8", "displayOrder": 2 },
      "section": null,
      "enrolledAt": null,
      "eosyStatus": null,
      "dropOutDate": null,
      "dropOutReason": null,
      "transferOutDate": null,
      "schoolYear": { "id": 8, "yearLabel": "2024-2025" }
    }
  ],
  "meta": {
    "sourceSystem": "SMART",
    "generatedAt": "2026-12-08T03:00:00.000Z",
    "scopeSchoolYearId": 8,
    "scopeSchoolYearLabel": "2024-2025",
    "total": 1,
    "page": 1,
    "limit": 50,
    "totalPages": 1
  }
}
```

`GET /api/integration/v1/learners` returns the same learner as a terminal row:

```json
{
  "enrollmentApplicationId": 912,
  "status": "TRANSFERRED_OUT",
  "applicationStatus": "TRANSFERRING_OUT",
  "section": null,
  "enrolledAt": null,
  "eosyStatus": "TRANSFERRED_OUT"
}
```

## Required SMART behavior

1. Accept `TRANSFERRED_OUT` and `DROPPED` rows in the roster feeds.
2. If a learner already exists in SMART, apply the terminal status.
3. If the learner is missing in SMART, create the learner and immediately mark
   the enrollment as transferred out. Do not wait for a section.
4. Never require `section` to be non-null for a terminal row.
5. Never treat a `null` section on a terminal row as a validation failure.
6. Use `status` / `enrollmentStatus` and `eosyStatus` as the authoritative
   lifecycle signal. Do not use `learnerStatus` alone.
7. Keep processed rows idempotent. Re-sending the same terminal row must not
   duplicate the learner or re-activate the enrollment.

## Ordering and pagination

Rows are ordered by grade level, then by application ID. `meta.total` counts the
same status set as the page query. Terminal rows with no section are counted
exactly once.

## Compatibility

- Existing `OFFICIALLY_ENROLLED` rows are unchanged.
- `DROPPED` and `TRANSFERRED_OUT` rows keep their current shape.
- `TRANSFERRING_OUT` rows are additive.
- `/default/smart/transferees` remains active-only.
- Archived school years continue to read `EnrollmentHistory`.

## Implementation checklist for the SMART AI

- [ ] Add `TRANSFERRING_OUT` to accepted statuses.
- [ ] Map `TRANSFERRING_OUT` to transferred-out lifecycle.
- [ ] Allow `section = null` and `enrolledAt = null` for terminal rows.
- [ ] Create missing learners before applying the terminal status.
- [ ] Add a regression test with a Not-Returning learner that has no section.
- [ ] Verify `meta.total` matches the returned terminal rows.
