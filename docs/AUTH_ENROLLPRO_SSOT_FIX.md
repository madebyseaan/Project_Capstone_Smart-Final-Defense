# Teacher Login — EnrollPro as Password SSOT

Status: **IMPLEMENTED (grace-window version)**
Created: 2026-11-27
Branch: `fix/teacher-auth-grace`

---

## 1. Problem

SMART checked its local `User.password` hash first. If it matched, the login
succeeded **without** asking EnrollPro. Consequences:

- The old `password123` hash kept working after a teacher changed/reset their
  password in EnrollPro.
- Both the old local password and the new EnrollPro password could work.
- If EnrollPro was unreachable and the local hash was stale, the teacher could
  not log in — the exact “cannot login after a password reset” symptom.

EnrollPro is the identity/password SSOT; SMART’s local hash is only a cache.

---

## 2. Implemented behavior

In `server/src/routes/auth.ts`:

| Situation | Result |
|---|---|
| EnrollPro online, password correct | Login; update local hash **and** `User.lastEnrollProAuthAt` |
| EnrollPro online, password wrong | **401**, even if the local hash matches |
| EnrollPro offline, teacher verified within grace window + local hash matches | Login via offline grace; audit entry written |
| EnrollPro offline, teacher never/stale verified | **503 ENROLLPRO_UNAVAILABLE** |
| EnrollPro offline, admin/registrar | Local login still works |

A teacher who last verified through EnrollPro more than
`TEACHER_OFFLINE_GRACE_HOURS` ago cannot use the local cache.

### Grace window

- New nullable column: `User.lastEnrollProAuthAt`.
- Set on every successful EnrollPro teacher login.
- Env `TEACHER_OFFLINE_GRACE_HOURS`:
  - unset → **24 hours**
  - `0` → strict (no offline teacher login)
  - valid range `0–168`
  - invalid values warn and fall back to 24.

### Emergency break-glass

`ALLOW_LOCAL_TEACHER_FALLBACK=true` still allows local teacher login **only when
EnrollPro is unreachable**. It never bypasses an EnrollPro rejection. Default is
off. Prefer the grace window; use break-glass only for exceptional outages.

### Trade-off

During an EnrollPro outage longer than the grace window (or for a teacher who
has never verified), teacher password login returns 503. Admin/registrar local
logins continue. This is the cost of making EnrollPro authoritative.

---

## 3. Schema / deployment

- `server/prisma/schema.prisma`: `User.lastEnrollProAuthAt DateTime?`.
- Applied with `prisma db push` to `smart_db` (additive, nullable).
- Backup before the change:
  `server/backups/smart_db_2026-11-27T10-21-56.dump`.
- No data was deleted by the schema change.

---

## 4. Login-screen UI

- **EnrollPro unreachable (503):** the login page shows an amber
  “EnrollPro is temporarily unavailable” banner with the server message and
  “Teacher sign-in needs EnrollPro. Admin and registrar sign-in are unaffected.”
- **Offline grace login succeeds:** a warning toast appears after navigation:
  “Signed in using offline verification — EnrollPro is currently unreachable.”
- **Break-glass login succeeds:** a warning toast appears:
  “Signed in using the emergency local fallback — EnrollPro is unreachable.”
- The login response now includes additive `authMode`:
  `online | offline-grace | break-glass`.

## 5. Tests

`e2e/offline/specs/phase3-teacher-auth.spec.ts` (6/6):

- Never-verified teacher + EnrollPro down → 503.
- Login screen shows the amber EnrollPro outage banner.
- EnrollPro accepts → login + `lastEnrollProAuthAt` recorded.
- EnrollPro rejects → 401 even with a recent local hash.
- Recently verified teacher + EnrollPro down → offline grace login succeeds.
- Admin local login still works during an EnrollPro outage.

`server/src/__tests__/teacherOfflineGrace.test.ts`:
- default 24h, valid override, `0` disables, invalid values fall back
- window boundary and missing timestamp cases

### Gates

- Full offline suite: **20/20 passed**.
- Full server suite: **660 passed / 77 skipped, 0 failed**.
- Typecheck / root build / server build: 0.
- Lint: **0 errors / 1259 warnings**.
- Live PM2: auto-reloaded; health 200; no error signatures.

---

## 5. Existing `password123` hashes

The 45 local `password123` hashes were reset to unique random hashes
(`lastEnrollProAuthAt: null` on each). Post-reset audit:

```
scannedUsers: 46
totalMatches: 0
byCandidate: { password123: 0, AdminPassword123!: 0, RegistrarPassword123!: 0 }
```

A teacher’s local hash is refreshed only after a successful EnrollPro login.
The reset details are in `artifacts/password-reset-result.json` (usernames only,
gitignored).

---

## 6. Operational notes

- Confirm teachers can sign in through EnrollPro before relying on this in
  production.
- A 24-hour window is the default. Set `TEACHER_OFFLINE_GRACE_HOURS=0` for strict
  EnrollPro-only behavior, or a smaller value during high-security periods.
- If EnrollPro is under maintenance and teachers must sign in, the grace window
  covers teachers who verified recently. `ALLOW_LOCAL_TEACHER_FALLBACK=true` is
  the last-resort override; unset it immediately after the outage.

---

## 7. EnrollPro portal restriction (2026-12-07)

EnrollPro refuses its **own portal session** to subject teachers without a class
advisory or administrative assignment: `403 TEACHER_ACCESS_RESTRICTED` with the
message “Please use SMART for grading and classroom records.” SMART used to
report that as `503 ENROLLPRO_UNAVAILABLE` (“EnrollPro is unreachable”) and lock
those teachers out of the system EnrollPro points them to.

Facts verified against the live dev EnrollPro before changing the client:

| probe | result |
|---|---|
| unknown employee ID + wrong password | `401` |
| existing account + wrong password | `401` |
| existing account + correct password | `403 TEACHER_ACCESS_RESTRICTED` |

EnrollPro validates the password **before** the portal gate, so the 403 is
credential proof.

Behavior now:

- `enrollproClient.classifyEnrollProAuthError()` maps `400/401` →
  `invalid-credentials`, `403` + `TEACHER_ACCESS_RESTRICTED` → `restricted`
  (with EnrollPro's message), everything else → `other` (real outage).
- An existing `ACTIVE` TEACHER is admitted with `authMode: "enrollpro-restricted"`;
  the local hash is refreshed and `lastEnrollProAuthAt` is stamped, so the
  offline-grace window still works later. The login is audited (`WARNING`).
- No EnrollPro portal session is created and nothing in EnrollPro is modified.
- Credentials verified but no SMART teacher account linked → `403
  ENROLLPRO_PORTAL_RESTRICTED` (amber “EnrollPro portal access is limited”
  banner), never a fake outage.
- A non-`ACTIVE` account still falls through to the status gate, which reports
  the accurate deactivation/departure reason.

Tests: `enrollpro-auth-classify.test.ts` (6 cases),
`auth-enrollpro-restricted.test.ts` (4 route cases).
