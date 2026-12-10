# FIX-05a — notes

## What shipped

- `Enrollment.exitReason String?` + `Enrollment.exitEffectiveDate DateTime? @db.Date`
  (additive migration `20261210120000_enrollment_exit_reason`).
- `PUT /api/registrar/enrollment/:enrollmentId/status` accepts
  `{ status: "DROPPED", exitReason: "DECEASED", exitEffectiveDate: "YYYY-MM-DD" }`:
  status `DROPPED`, `dropOutDate` mirrors the effective date, both exit fields are
  stored, and the audit entry carries `exitReason`/`exitEffectiveDate`.
- Guards: the two exit fields must arrive together (`400`), an exit reason only
  with `DROPPED` (`400 EXIT_REASON_REQUIRES_DROPPED`), and a recorded exit cannot
  be moved back to `ENROLLED`/`TRANSFERRED` through this route (`409 EXIT_RECORDED`).
- Records/alumni payloads carry `exitReason` + `exitEffectiveDate` (ISO).
- Registrar records drawer (Overview): `Record exit` button for `ENROLLED`
  learners, a dialog (reason fixed to Deceased, Manila-default date, warning,
  Cancel / Record exit), toast + in-place drawer refresh, and `Exit reason` /
  `Exit date` rows when present. Normal dropout rows still render for a plain
  `DROPPED` without an exit reason.

## Deliberate choices

- `DECEASED` is **not** an `EnrollmentStatus` value. The enum is untouched.
- Exit recovery is intentionally out of scope; the 409 is the only guard and a
  correction path is a later decision.
- The drawer refreshes through a local, student-keyed patch
  (`onExitRecorded`) because the parent list component is outside FIX-05a's
  allowed-file scope and stays ENROLLED-only.
- The dialog is rendered at `z-[70]` because the records drawer portals at
  `z-[60]`; without it the drawer sat above the dialog and swallowed clicks.
- `records/types.ts` gained `exitReason` / `exitEffectiveDate` / `VaultExitPatch`
  — the doc names `VaultStudent`, which lives in that file rather than `api.ts`.

## Evidence

- `migration.sql` — the hand-written migration that was deployed.
- `before-counts.md` / `after-counts.md` — Enrollment totals per status before and
  after the migration (smart_db unchanged, 0 exit rows; no live writes).
- `gates.txt` — typecheck / server build / root build / lint (0 errors).
- `server-suite.txt` — full vitest suite: 1232 passed, 77 skipped, 0 failed.
- `playwright.txt` — `e2e/registrar-record-exit.spec.ts` passed (PUT intercepted,
  no real write).
- `pm2-status.txt` / `pm2-server.log` — restart, health, log tail.

## Not changing

- No form/template output (FIX-05b).
- No bulk action, no EnrollPro `dropOutReason` inference, no promo/EOSY changes.
