# Teacher Login — EnrollPro as Password SSOT

Status: **IMPLEMENTED**
Created: 2026-11-27
Branch: `fix/teacher-auth-ssot`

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

## 2. New behavior

In `server/src/routes/auth.ts`:

| Role | Login path |
|---|---|
| **TEACHER** | **Always** validate against EnrollPro. On success, update the local hash to the password just used. On reject → 401 even if the local hash matches. On outage → 503; no local bypass by default. |
| **ADMIN / REGISTRAR** | SMART-local login remains (these are SMART-managed accounts). If the local password does not match, the existing EnrollPro fallback still applies. |

So after an EnrollPro password reset:

1. The old local password no longer authenticates (local teacher check is skipped).
2. The new EnrollPro password authenticates.
3. SMART immediately updates its local hash to the new password.

### Emergency break-glass

`ALLOW_LOCAL_TEACHER_FALLBACK=true` enables local teacher login **only when
EnrollPro is unreachable**. It never bypasses an EnrollPro rejection. Default is
off. This is an operational escape hatch, not normal behavior.

### Trade-off

During an EnrollPro outage, teacher password login is unavailable (503). Admin
and registrar local logins continue to work. This is the cost of making
EnrollPro authoritative.

---

## 3. Tests

New `e2e/offline/specs/phase3-teacher-auth.spec.ts` (4/4):

- Teacher logs in when EnrollPro accepts.
- Teacher is rejected when EnrollPro rejects, **even with the local hash**.
- Teacher gets 503 when EnrollPro is unreachable — no local bypass.
- Admin local login still works during an EnrollPro outage.

The EnrollPro stub gained `POST /_control/auth { mode: "accept"|"reject" }` so
the rejection path is deterministic.

### Gates

- Full offline suite: **18/18 passed**.
- Full server suite: **654 passed / 77 skipped, 0 failed**.
- Typecheck / root build / server build: 0.
- Lint: **0 errors / 1259 warnings**.
- Live PM2: auto-reloaded; health 200; no error signatures.

---

## 4. Existing `password123` hashes

The 45 local hashes found in the audit are now **inert for teacher login** —
they are never accepted as the primary credential. They remain a defense-in-depth
concern only if someone sets `ALLOW_LOCAL_TEACHER_FALLBACK=true`. Resetting them
to random remains recommended but is no longer required to close the login
bypass.

---

## 5. Operational notes

- Confirm teachers can sign in through EnrollPro before relying on this in
  production.
- If EnrollPro is under maintenance, admins/registrars can still sign in; set
  `ALLOW_LOCAL_TEACHER_FALLBACK=true` temporarily only if teacher access is
  absolutely required, then unset it.
- The local hash is refreshed on every successful teacher login, so it stays in
  sync with EnrollPro automatically.
