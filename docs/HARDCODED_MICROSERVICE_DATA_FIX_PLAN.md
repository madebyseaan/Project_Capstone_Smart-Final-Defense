# Hardcoded Microservice Data — Fix Plan

Audit date: 2026-11-27
Scope: EnrollPro / ATLAS / AIMS integration code, school-scoped defaults, seed data.
Status: **items 1–10 implemented and merged to `main` (2026-11-27).**

Phase plans / evidence:
- Phase 1 (items 1–4): `docs/PHASE1_HARDCODED_DATA_REMEDIATION_PLAN.md`
- Phase 2 (items 5, 6, 7, 10): `docs/PHASE2_SCHOOL_CONFIG_REMEDIATION_PLAN.md`
- Phase 3 (items 8, 9 + default-password audit):
  `docs/PHASE3_SEED_HARDENING_PLAN.md`

One open item: 45 live accounts still match `password123`; reset awaits explicit
approval (see Phase 3 plan §3).

Work top-to-bottom. Each item is self-contained so it can ship as its own small PR.

---

## P1 — Security & data safety

### [x] 1. Remove the `password123` fallback for synced teachers

- **Where:** `server/src/lib/enrollproSync.ts:220`
- **What:** New teacher accounts created during EnrollPro sync use
  `process.env.DEFAULT_SYNC_PASSWORD || 'password123'`.
- **Risk:** If `DEFAULT_SYNC_PASSWORD` is missing in production, every synced
  teacher gets a publicly known password.
- **Fix:**
  - Require `DEFAULT_SYNC_PASSWORD` in production (fail fast at startup or at
    first sync), OR generate a random temporary password and force a reset.
  - Never fall back to a literal password.
- **Done when:** Syncing with `DEFAULT_SYNC_PASSWORD` unset in production fails
  loudly instead of creating guessable accounts.
- **Tests:** Add a unit test for the unset-env branch.

### [x] 2. Centralize service base URLs and make them fail-fast in production

- **Where (EnrollPro — 7 sites):**
  - `server/src/lib/enrollproClient.ts:52`, `:66`, `:82`
  - `server/src/lib/enrollproBrandingSync.ts:103`
  - `server/src/lib/syncCoordinator.ts:60`
  - `server/src/lib/systemHealth.ts:6`
  - `server/src/lib/companionSso.ts:30`
  - `server/src/routes/sync.ts:55`
- **Where (ATLAS — 5 sites):**
  - `server/src/lib/sync/httpClient.ts:211`
  - `server/src/lib/syncCoordinator.ts:61`
  - `server/src/lib/systemHealth.ts:7`
  - `server/src/routes/integration.ts:392`
  - `server/src/routes/sync.ts:56`
- **Where (AIMS — 4 sites):**
  - `server/src/lib/aimsClient.ts:18`
  - `server/src/lib/systemHealth.ts:8`
  - `server/src/services/aimsSsoService.ts:8`
  - `server/src/services/aimsReverseSsoService.ts:12`
- **What:** Each file repeats
  `process.env.X_URL ?? process.env.X_BASE_URL ?? '<hardcoded dev URL>'`.
- **Risk:** Missing env in production silently points SMART at a development
  server. Requests succeed, so the misconfiguration is invisible.
- **Fix:**
  - Add one resolver module (e.g. `server/src/config/services.ts`) exporting
    `getEnrollProBaseUrl()`, `getAtlasBaseUrl()`, `getAimsBaseUrl()`.
  - Production: throw if unset or if URL points at a known dev host.
  - Development: allow the current dev defaults, log them once.
  - Replace all 16 call sites with the resolver.
- **Done when:** `grep` for `dev-jegs.buru-degree.ts.net` / `njgrm.buru-degree.ts.net`
  / `100.92.245.14` returns no production source files.
- **Tests:** Unit tests for prod-missing (throws) and dev-missing (falls back).

### [x] 3. Remove the hardcoded AIMS Tailscale IP

- **Where:** `server/src/services/aimsSsoService.ts:8`,
  `server/src/services/aimsReverseSsoService.ts:12`,
  `server/src/lib/aimsClient.ts:18`, `server/src/lib/systemHealth.ts:8`
- **What:** `http://100.92.245.14:5000/api/v1` is embedded as a default.
- **Risk:** Couples the codebase to one private machine; breaks on any IP change.
- **Fix:** Covered by item 2 — add `AIMS_URL` to the required production vars
  and delete the literal.
- **Done when:** No production source contains `100.92.245.14`.

### [x] 4. Remove the CSRF fallback secret

- **Where:** `server/src/middleware/csrf.ts:5`
- **What:** `process.env.CSRF_SECRET || process.env.JWT_SECRET || "csrf-fallback-secret"`.
- **Risk:** Low in practice (`JWT_SECRET` is required at boot), but the literal
  hides a bad configuration if the order of checks ever changes.
- **Fix:** Throw if neither env var is set; delete the literal.
- **Done when:** Module initialization fails without a real secret.

---

## P2 — Single-school assumptions

### [x] 5. Move school-scoped ID defaults out of code

- **Where:** `server/src/config/schoolEnv.ts:14-18`
  (`ENROLLPRO_SCHOOL_YEAR_ID: "38"`, `ATLAS_SCHOOL_ID: "1"`,
  `ATLAS_SCHOOL_YEAR_ID: "3"`).
- **What:** Dev-only defaults for the current deployment.
- **Risk:** Production already fails fast, but the defaults make it easy to
  develop against the wrong school and ship untested config.
- **Fix:** Keep dev defaults in a clearly marked dev block (or move to
  `.env.example` / local env), so code carries no school-specific IDs.
- **Done when:** No school IDs are compiled into production logic.

### [x] 6. Move district fallback maps to configuration

- **Where:** `server/src/lib/schoolIdentityText.ts:15-23`
- **What:** `DISTRICT_BY_SCHOOL_ID` (302651 → Hinigaran I, 302624 → Pulupandan)
  and `DISTRICT_BY_SCHOOL_NAME`.
- **Risk:** Hardcoded for two schools; new deployments get no fallback, and
  renaming a school requires a code change.
- **Fix:** Read the fallback from `SystemSettings`/a config table, or only use
  the EnrollPro-provided district and drop the fallback map.
- **Done when:** Adding a school needs no code edit.

### [x] 7. Make the grading-mode cutover year configurable

- **Where:** `server/src/lib/gradingMode.ts:59-65`
- **What:** `startYear >= 2027` means zero-based grading.
- **Risk:** Intentional DepEd policy, but a future policy change requires a
  code deploy.
- **Fix:** Store the cutover year in `GradingConfig`/`SystemSettings` with the
  current value as the default.
- **Done when:** Changing the cutover year is a data/config change, not code.

---

## P3 — Seed / tooling data

### [x] 8. Harden the seed script

- **Where:** `server/prisma/seed.ts:36-37` (admin/registrar passwords),
  `:69-73` (Hinigaran school identity).
- **What:** Known default credentials and one school's identity.
- **Risk:** The script deletes all tables first; running it on a real
  deployment creates known-password accounts and wrong school data.
- **Fix:**
  - Read credentials from env.
  - Refuse to run when `NODE_ENV=production` unless an explicit flag is set.
  - Keep school identity empty so EnrollPro branding sync populates it.
- **Done when:** Seed cannot run accidentally against production.

### [x] 9. Review legacy identity placeholders

- **Where:** `server/src/lib/schoolSettingsSnapshot.ts:95-100`
- **What:** `"Sample High School"`, `"123456"`, etc. are treated as placeholders.
- **Risk:** Low — they are only used to repair old snapshots and are not
  injected into new records.
- **Fix:** Keep, but add a comment/link to this plan. Revisit if more
  placeholders appear.
- **Done when:** Reviewed and accepted as intentional.

---

## Frontend

### [x] 10. Remove the frontend EnrollPro URL fallback

- **Where:** `src/contexts/ThemeContext.tsx:38`
- **What:** `DEFAULT_ENROLLPRO_PUBLIC_URL = "https://dev-jegs.buru-degree.ts.net"`.
- **Risk:** If `VITE_ENROLLPRO_PUBLIC_URL` is unset, the browser points users
  at the dev EnrollPro login.
- **Fix:** Require the env var at build time, or derive the URL from the API
  response instead of hardcoding it.
- **Done when:** No dev host appears in built frontend assets.

---

## No action — test infrastructure

These are intentionally synthetic and read-only:

- `e2e/offline/enrollpro-stub.mjs` — year IDs 900003/900004, labels 2088-2089/2090-2091.
- `e2e/offline/atlas-stub.mjs` — fake empty teaching load.
- `e2e/offline/aims-stub.mjs` — empty course list.
- `server/src/__tests__/**` — fake years/IDs confined to tests.

---

## Suggested shipping order

1. Items 1 + 3 + 4 (small, security-focused).
2. Item 2 (the big centralization; do after the small ones so the diff stays clear).
3. Item 10 (frontend follow-up to item 2).
4. Items 5, 6, 7 (single-school cleanup).
5. Items 8, 9 (tooling review).

## Rules while fixing

- Do not edit `.env` / `.env.*` files.
- One checklist item per PR; do not mix unrelated refactors.
- Run `pnpm run verify` before finishing each item.
- Update this file by ticking the box and adding the PR link.
