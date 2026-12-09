# Personnel On-Leave Contract — ATLAS and SMART

**Date:** 2026-12-08
**Owner:** EnrollPro
**Consumers:** ATLAS, SMART
**Status:** Implemented

## Purpose

EnrollPro owns personnel service status. When a teacher or personnel record is
set to **On Leave**, EnrollPro stores the leave window and optional supporting
files. ATLAS and SMART must read those fields from the integration faculty feed
instead of inferring leave from `isActive` alone.

## Where to fetch

| Consumer | Method | Path |
| --- | --- | --- |
| ATLAS | `GET` | `/api/integration/v1/faculty` |
| ATLAS (alias) | `GET` | `/api/integration/v1/teachers` |
| SMART | `GET` | `/api/integration/v1/faculty` |

Authentication: send `x-integration-key` with the machine key.

Useful query parameters: `schoolYearId`, `page`, `limit`, `includeInactive`,
`personnelType`.

On-Leave personnel keep portal access, so `isActive` stays `true` for
`ON_LEAVE`. `includeInactive=true` is only needed to receive records that are
truly deactivated.

`GET /api/integration/v1/staff` returns user accounts, not the personnel service
window. Do not use it for leave dates.

## Fields

| Field | Type | Meaning |
| --- | --- | --- |
| `teacherId` | number | EnrollPro personnel identifier. |
| `employeeId` | string \| null | DepEd employee ID. |
| `serviceStatus` | string | `ACTIVE`, `ON_LEAVE`, `TRANSFERRED`, `RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS`, or `SEPARATED`. |
| `serviceEffectiveDate` | `YYYY-MM-DD` \| null | Leave **start date**. For non-leave statuses this is the effective date of the status change. |
| `serviceUntilDate` | `YYYY-MM-DD` \| null | Leave **end date**. `null` means open-ended until changed. |
| `serviceRemarks` | string \| null | Free-text note for the status, e.g. maternity leave. |
| `serviceEvidencePaths` | string[] | Supporting files stored by EnrollPro. Empty array when none. |
| `serviceStatusSource` | `MANUAL` \| `ATLAS` | Who last set the status. |
| `serviceStatusChangedAt` | ISO timestamp \| null | When the status last changed. |
| `isActive` | boolean | EnrollPro account/profile active flag. Stays `true` for `ON_LEAVE`; `false` only for separated statuses. |
| `schoolYearId` / `schoolYearLabel` | number / string | School year scope of the response. |

### Date semantics

- Dates are date-only values in `Asia/Manila`. Parse them as calendar dates,
  not UTC instants.
- `serviceEffectiveDate` is the inclusive start.
- `serviceUntilDate` is the inclusive end.
- `serviceUntilDate = null` with `serviceStatus = "ON_LEAVE"` means the leave
  has no scheduled end.
- `serviceUntilDate` is `null` for every status other than `ON_LEAVE`.

### Evidence files

- Maximum 3 files per personnel record.
- Accepted types: PDF, JPG, PNG, WEBP.
- Maximum 5 MB per file.
- Paths are relative to the EnrollPro upload root, for example
  `/uploads/leave-certificate-1733529600000.pdf`.
- EnrollPro keeps the newest 3 entries when more are uploaded.
- `GET /uploads/*` is not public. Display the file name from the path; request
  the binary through EnrollPro if your product must preview it.

## Example — On Leave personnel

```json
{
  "teacherId": 451,
  "employeeId": "1234567",
  "firstName": "MARIA",
  "lastName": "SANTOS",
  "fullName": "SANTOS, MARIA",
  "serviceStatus": "ON_LEAVE",
  "serviceStatusSource": "MANUAL",
  "serviceStatusChangedAt": "2026-12-07T02:15:00.000Z",
  "serviceEffectiveDate": "2026-12-07",
  "serviceUntilDate": "2027-03-31",
  "serviceRemarks": "Maternity leave",
  "serviceEvidencePaths": [
    "/uploads/leave-certificate-1733529600000.pdf"
  ],
  "isActive": true,
  "schoolYearId": 8,
  "schoolYearLabel": "2024-2025"
}
```

## How EnrollPro sets these fields

Internal EnrollPro flow, for reference only. Consumers must not call these
staff endpoints.

1. Personnel Profile → Edit → Service Status.
2. Choose `ON_LEAVE`.
3. Fill `Date Started` and `End Date`.
4. Optionally upload up to 3 evidence files under `Digital Evidence (Optional)`.
5. Save. EnrollPro persists:
   - `Teacher.serviceStatus = "ON_LEAVE"`
   - `Teacher.serviceEffectiveDate`
   - `Teacher.serviceUntilDate`
   - `Teacher.serviceRemarks`
   - `Teacher.serviceEvidencePaths`

Switch to any other status and EnrollPro clears `serviceUntilDate`.

Internal endpoints:

- `PATCH /api/teachers/:id`
- `POST /api/teachers/:id/service-evidence` (multipart field `evidence`)
- `GET /api/teachers/:id/service-evidence`

## Required consumer behavior

### ATLAS

1. Fetch `/api/integration/v1/faculty`.
2. Treat `serviceStatus = "ON_LEAVE"` as on leave without disabling portal
   access.
3. Show `serviceEffectiveDate` as the leave start.
4. Show `serviceUntilDate` as the leave end. Render `Open-ended` when `null`.
5. Keep the ATLAS status source when `serviceStatusSource = "ATLAS"`; EnrollPro
   already preserves it.
6. Do not set the EnrollPro login to disabled for `ON_LEAVE`. Only separations
   (`TRANSFERRED`, `RETIRED_RESIGNED`, `DROPPED_FROM_ROLLS`, `SEPARATED`)
   disable login.

### SMART

1. Fetch `/api/integration/v1/faculty`.
2. Exclude personnel with `serviceStatus = "ON_LEAVE"` from active teaching-load
   assignment.
3. Keep the record visible for historical schedules and audit views.
4. Show the same start and end dates used by ATLAS.
5. Use `serviceRemarks` as the display reason when present.
6. List `serviceEvidencePaths` as attached documents by file name.

## Consistency rules

- Compare leave status with `serviceStatus`, not `isActive`.
- Never infer an end date from the next school year or rollover date.
- `ON_LEAVE` keeps login enabled in EnrollPro. Do not disable the account for a
  leave event.
- A `null` `serviceUntilDate` does not mean the teacher has returned.
- A teacher returns only when `serviceStatus` becomes `ACTIVE`.
- Dates can change. Re-fetch the faculty feed; do not cache a leave window for
  an entire school year.

## Verification checklist

- [ ] ATLAS and SMART send `x-integration-key`.
- [ ] `ON_LEAVE` is accepted with `isActive = true` and login remains enabled.
- [ ] Start and end dates render from `serviceEffectiveDate` and
      `serviceUntilDate`.
- [ ] `serviceUntilDate = null` renders as open-ended.
- [ ] Evidence file names render from `serviceEvidencePaths`.
- [ ] A status change back to `ACTIVE` clears the leave window.
