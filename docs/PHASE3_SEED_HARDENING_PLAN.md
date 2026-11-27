# Phase 3 — Seed Hardening + Default-Password Audit

Status: **SEED HARDENING COMPLETE — password reset awaiting approval**
Created: 2026-11-27
Scope anchor: `docs/HARDCODED_MICROSERVICE_DATA_FIX_PLAN.md` items **8, 9**
Branch: `fix/phase3-seed`

---

## 1. Seed hardening (item 8)

`server/prisma/seed.ts` is bootstrap-only and destructive. It now:

- Refuses to run when `NODE_ENV=production` unless
  `SEED_ALLOW_PRODUCTION=yes` is explicitly set.
- Validates every credential **before the first `deleteMany`**, so a bad
  invocation can never wipe the database.
- Requires env credentials (no compiled-in accounts):
  - `SEED_ADMIN_USERNAME`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_EMAIL`
  - `SEED_REGISTRAR_USERNAME`, `SEED_REGISTRAR_PASSWORD`, `SEED_REGISTRAR_EMAIL`
- Enforces an 8-character minimum on seed passwords.
- Writes empty school identity fields (`schoolName`, `schoolId`, `division`,
  `region`, `district`) so EnrollPro branding sync or an admin edit owns them.
  No school name/ID is compiled into the seed.

Usage (safe test-DB example, never run against live without intent):

```powershell
$env:NODE_ENV = "production"
$env:SEED_ALLOW_PRODUCTION = "yes"
$env:SEED_ADMIN_USERNAME = "admin"
$env:SEED_ADMIN_PASSWORD = "<strong-password>"
$env:SEED_ADMIN_EMAIL = "admin@example.test"
$env:SEED_REGISTRAR_USERNAME = "registrar"
$env:SEED_REGISTRAR_PASSWORD = "<strong-password>"
$env:SEED_REGISTRAR_EMAIL = "registrar@example.test"
pnpm --prefix server exec ts-node --transpile-only prisma/seed.ts
```

---

## 2. Guard verification (test DB only)

- Production guard (`NODE_ENV=production`, no `SEED_ALLOW_PRODUCTION`):
  aborted with `[seed] Refusing to run…`; user count unchanged (3 → 3).
- Missing credentials (`NODE_ENV=development`):
  aborted with `[seed] Missing required env var SEED_ADMIN_USERNAME…`;
  user count unchanged (3 → 3).
- Full seed on `smart_test_db` with explicit creds:
  - exit 0;
  - 2 users created;
  - `bcrypt.compare` succeeds for both env passwords;
  - `SystemSettings.schoolName`, `schoolId`, `district` are **empty**.
- Seed script typecheck: `tsc --noEmit … prisma/seed.ts` → 0.

---

## 3. Default-password audit (live DB, read-only)

Command: one-off Prisma + bcrypt scan; no writes.

```
scannedUsers: 46
totalMatches: 45
byCandidate: { password123: 45, AdminPassword123!: 0, RegistrarPassword123!: 0 }
```

Details are in `artifacts/phase3-default-password-audit.json` (gitignored;
usernames/roles only, no hashes or plaintext passwords).

**Not reset automatically.** Resetting 45 teacher passwords is a visible
account change and needs explicit approval. Options:

1. **Random reset** — set each matched account to a random password (same policy
   as new sync accounts). Teachers use EnrollPro JIT login or ask an admin to
   reset. Most secure.
2. **Rehash to a shared env password** — set `DEFAULT_SYNC_PASSWORD` and rehash
   all matched accounts to it. Restores local login but keeps a shared secret.
3. **Leave as-is** — only acceptable if all teacher logins are gated by
   EnrollPro and local password login is unused.

Recommendation: option 1, after confirming the teachers can sign in through
EnrollPro.

---

## 4. Placeholder review (item 9)

`schoolSettingsSnapshot.ts` still recognizes legacy placeholders
(`"Sample High School"`, `"123456"`, etc.) when repairing old snapshots. That is
intentional backward-compatibility, not new data. The hardened seed now writes
empty identity, so new deployments never create those placeholders. **Accepted
as-is; no code change.**

---

## 5. Gates

- Seed typecheck: 0.
- Guard tests: pass (no data changed).
- Full seed on test DB: pass (2 users, env passwords verified, empty identity).
- Full server suite: **654 passed / 77 skipped, 0 failed**.
- `pnpm run typecheck`: 0; root build: 0; server build: 0.
- `pnpm run lint`: **0 errors / 1259 warnings** (unchanged).
- Offline rig: **14/14 passed**.
- No live DB writes during this phase except the read-only audit.

A pre-existing `wipe.test.ts` inconsistency surfaced when the test DB held the
seed's SF6 `ExcelTemplate`: the test asked `runWipe` to keep templates while
deleting users, which violates the FK. The two full-wipe tests now pass
`keepTemplates: false` and assert `ExcelTemplate` is empty too; the
`--keep-users` test still preserves templates/users. Test-only change.

---

## 6. Follow-up

- **Teacher login is now EnrollPro-authoritative** with a 24h offline grace
  window — see `docs/AUTH_ENROLLPRO_SSOT_FIX.md`. The 45 local `password123`
  hashes were reset to unique random values; the post-reset audit reports
  **0 matches**.
- Keep `DEFAULT_SYNC_PASSWORD` unset unless a shared local password is explicitly
  required.
- If EnrollPro is down, teacher login returns 503 by design; admins/registrars
  can still log in locally. `ALLOW_LOCAL_TEACHER_FALLBACK=true` is the temporary
  break-glass flag.
