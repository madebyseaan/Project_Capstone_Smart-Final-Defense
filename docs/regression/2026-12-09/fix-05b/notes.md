# FIX-05b — notes

## What shipped

- `GET /registrar/forms/sf1/:sectionId`: enrollment filter is now the narrow OR
  `[{ status: "ENROLLED" }, { status: "DROPPED", exitReason: { not: null } }]`.
  An enrolled learner's row is unchanged; a deceased dropout stays on the
  register of their last section with the existing `DRP` remark; a plain
  `DROPPED` (no exit reason) and any `TRANSFERRED` stay excluded.
- The SF1 row payload is additive: `exitReason`, `exitEffectiveDate` (ISO) for
  traceability. The SF1 table renders `data.students` without an
  `enrollmentStatus` filter, so no table component change was needed.
- `buildSf10Records`: each year record now carries
  `exitReason` / `exitEffectiveDate` from that year's canonical enrollment
  (null for non-exit years).
- `SF10Form` Remarks line: `Deceased (YYYY-MM-DD)` when the year has an exit
  reason, otherwise the existing `promotionStatus` → general-average fallback is
  untouched. `formatDateOnly` slices the `YYYY-MM-DD` prefix and never routes
  the date through `new Date()`, so no timezone shift.

## Verification

- `sf1-exit-inclusion.test.ts`: enrolled + deceased + ordinary-dropped +
  transferred in one section; deceased present with `remarks: ["DRP"]` and both
  exit fields, ordinary dropped and transferred absent, enrolled unchanged.
- `sf10-exit-record.test.ts`: exit year carries the reason + date; the later
  non-exit year returns null exit fields and keeps `promotionStatus`.
- `e2e/sf1-exit-remark.spec.ts` (read-only): intercepted SF1 payload renders the
  deceased row with `DRP`; the enrolled row has no `DRP`.
- `payload-sample.json` is a sanitized capture from the built server against
  `smart_test_db` (LRN masked, sample names, fixtures cleaned up).

## Found but not changed (out of the allowed-file scope)

- `server/src/routes/registrar/exports.ts` (`GET /registrar/export/sf1/:sectionId`)
  builds the downloadable SF1 Excel from its own query,
  `enrollments: { where: { status: "ENROLLED" } }`. The on-screen/print SF1 now
  includes the deceased row; the downloaded `.xlsx` does not. The one-line fix
  mirrors the route query:
  `where: { OR: [{ status: "ENROLLED" }, { status: "DROPPED", exitReason: { not: null } }] }`.
  Left untouched because FIX-05b's allowed-files table lists only `forms.ts` for
  the SF1 query (`Any other file = STOP`).
- Pre-existing observation (not introduced here): the SF1 route splits rows into
  `Male`/`Female` and silently drops learners with an empty gender. Unrelated to
  this fix; flagged only because the first test fixture hit it.

## Not changing

- No schema, no new status value, no EnrollPro call.
- SF5/SF6 untouched (terminal learners stay excluded there).
- SF4 remains template-only — no generator was attempted.
