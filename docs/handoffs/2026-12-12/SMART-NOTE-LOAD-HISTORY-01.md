# ATLAS note for SMART: why a class changed teacher

ATLAS now has a read that shows every teaching-load ownership change and its reason, including a class removed from a teacher and left with no one.

```
GET /api/v1/faculty-assignments/assignment-changes
    ?schoolId=1&schoolYearId=5[&since=<cursor>][&limit=50][&order=asc|desc]
    [&facultyId=<ATLAS faculty id>]
    [&subjectId=<ATLAS subject id>&sectionId=<external section id>]
```

- **Auth:** the same as `/faculty-assignments/effective`, using a system token or a signed scheduler account. A signed-in user from another school gets `403 SCHOOL_MISMATCH`. GET only.
- **Response:** `{ source: { schoolId, schoolYearId, contractVersion: 3 }, rows, nextCursor, paging }`.
- **Paging:**
  - Start without `since`, then pass the returned `nextCursor`. `nextCursor: null` means you have reached the last page.
  - `limit` defaults to 50; the maximum is 200.
- **Polling:** use `order=asc` (the default).
  - ATLAS holds back rows newer than 150 seconds (`paging.holdBackSeconds: 150`), so a save that commits late is never skipped. Read the number from `paging` rather than hard-coding it.
  - The same row can come back on a later poll, so de-duplicate by `id` (`paging.dedupeBy: 'id'`).
- **Each row contains:**
  - The class: `subjectId`, `subjectCode`, `subjectName`, `subjectOutputLabel`, `sectionId`/`sectionExternalId`, `sectionName`.
  - The previous teacher and the new teacher. `facultyId: null` means the class was removed and has no teacher.
  - `reason`, exactly as ATLAS recorded it, and a broader `category`:
    - `TEACHER_LEAVING`: `LEAVE` or `DEPARTURE`.
    - `MANUAL`: `MANUAL_REASSIGNMENT`, `CORRECTION` or `NEW_ASSIGNMENT`.
    - `SYSTEM`: `AUTO_FILL`, `ROLLOVER`, `RESEED`, `REPAIR` or `SYNC`.
  - `changedAt`, `changedBy`, `changedByName`, and `batchKey`. All rows from one save share the same `batchKey`.
- **History start:** history begins on 2026-12-09. Teaching load from before that date has no change rows.
- **Existing feeds:** nothing on the existing feeds changed (contract v3). A class a teacher no longer holds is still shown by its absence there. This read adds the reason.

## Retired and Resigned (new, 2026-12-09)

EnrollPro now records whether a `RETIRED_RESIGNED` teacher retired or resigned. ATLAS passes it through on the existing feeds, additively (still contract v3):

- `facultyStatusReason` is `RETIRED`, `RESIGNED`, or `null` for older records.
- `facultyStatusLabel` reads `Retired`, `Resigned`, or `Retired / Resigned` when the reason is `null` or a value you don't know. Show the label as sent.
- A departure's `reason` can now also be `RETIRED` (before: `RESIGNED` or `LEFT`). On this read such a change is still `reason: DEPARTURE`, category `TEACHER_LEAVING`.
- Never treat an inactive teacher, or `DROPPED_FROM_ROLLS`, as retired. Only `facultyStatusReason: RETIRED` means retired.
