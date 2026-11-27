# Phase 1 — Remove Hardcoded Microservice Defaults (Planning)

Status: **IMPLEMENTED — gates passed (see §11 Execution log)**
Created: 2026-11-27
Scope anchor: `docs/HARDCODED_MICROSERVICE_DATA_FIX_PLAN.md` items **1, 2, 3, 4 only**
Branch: `fix/phase1-service-config`
Evidence: `artifacts/phase1/` (gitignored)

---

## 1. Mission

Remove the hardcoded microservice data that can silently point SMART at the wrong
server or create guessable teacher accounts, **without changing behavior when the
environment is configured correctly**.

### In scope (exactly four items)

| # | Item | Primary file |
|---|---|---|
| 1 | No `password123` fallback for synced teachers | `server/src/lib/enrollproSync.ts` |
| 2 | One resolver for EnrollPro / ATLAS / AIMS base URLs + production fail-fast | new `server/src/config/services.ts` + 16 call sites |
| 3 | Delete hardcoded AIMS Tailscale IP (part of #2) | 4 AIMS files |
| 4 | No CSRF fallback literal | `server/src/middleware/csrf.ts` |

### Out of scope (do not touch in this phase)

- Frontend EnrollPro fallback (`src/contexts/ThemeContext.tsx`) — Phase 2.
- School ID dev defaults (`server/src/config/schoolEnv.ts`) — Phase 2.
- District fallback maps (`server/src/lib/schoolIdentityText.ts`) — Phase 2.
- Grading-mode cutover year (`server/src/lib/gradingMode.ts`) — Phase 2.
- Seed script credentials (`server/prisma/seed.ts`) — Phase 3.
- Any Prisma schema/migration change.
- Any `.env` / `.env.*` edit.
- Any new dependency.
- Unrelated refactors, formatting sweeps, or test weakening.

---

## 2. Brainstorm — options considered

### Base URLs

| Option | Verdict |
|---|---|
| Remove every fallback and require env everywhere | Rejected — breaks offline rig, fresh clone, and demo laptop. |
| Keep the current per-file fallbacks | Rejected — silent wrong-server risk remains. |
| **One resolver module; dev defaults only in dev; production throws when missing** | **Chosen.** |
| Move URLs to the database only | Rejected for this phase — larger change, and EnrollPro already has a DB override path that must be preserved. |

### AIMS optionality

AIMS is documented as optional (`.env.example`: “AIMS (optional)”). The current
deployment has `AIMS_API_KEY` set, so AIMS is enabled here.

**Chosen rule:** AIMS is required in production **only when `AIMS_API_KEY` is
set**. If the key is absent, `AIMS_URL` may be absent and AIMS is reported as
“not configured”. This preserves optional deployments.

### Teacher password

| Option | Verdict |
|---|---|
| Hard-fail startup when `DEFAULT_SYNC_PASSWORD` is unset | Rejected — breaks demo laptop and sync. |
| Keep `password123` | Rejected — known credential. |
| **Random 32-byte password + one warning; EnrollPro JIT login remains** | **Chosen.** Matches the already-pinned decision P3 in `docs/PLAN_FULL_AUDIT_REMEDIATION.md`. |

### CSRF secret

| Option | Verdict |
|---|---|
| Keep the literal | Rejected. |
| Throw at module import | Rejected — can break isolated unit tests that import the module without `JWT_SECRET`. |
| **Lazy getter that throws on first use + `validateEnv()` check** | **Chosen.** |

---

## 3. Baseline facts (recorded 2026-11-27)

- Branch: `main`, HEAD `0214be7`.
- Working tree: only the new planning doc is untracked.
- `server/.env` key presence (values **not** printed):
  - `ENROLLPRO_URL`, `ENROLLPRO_BASE_URL`, `ATLAS_URL`, `ATLAS_BASE_URL`,
    `AIMS_URL`, `AIMS_BASE_URL`, `CSRF_SECRET`, `JWT_SECRET`,
    `ENROLLPRO_SCHOOL_YEAR_ID`, `ATLAS_SCHOOL_ID`, `ATLAS_SCHOOL_YEAR_ID`,
    `AIMS_API_KEY`, `ATLAS_SYSTEM_TOKEN`, `ENROLLPRO_API_KEY` — **present**
  - `DEFAULT_SYNC_PASSWORD` — **missing** (random fallback will activate)
- PM2 `server` runs `NODE_ENV=production` (`ecosystem.config.cjs`). The new
  production fail-fast will therefore apply on PM2 restart. All required URL
  keys are present, so the restart should succeed.
- Files already over the 1000-line rule (do not grow by more than ~100 lines):
  - `server/src/lib/enrollproSync.ts` — 1442 lines
  - `server/src/lib/enrollproClient.ts` — 1643 lines
- Existing gates and policies to reuse:
  - `docs/PLAN_FULL_AUDIT_REMEDIATION.md` §4 (G-SRV, G-BLD, G-LINT, G-RIG, G-LOG, G-PM2).
  - P27: PM2 is read-only by default; reload only with `AUDIT_ALLOW_PM2_RELOAD=1`.
  - P3: random teacher password fallback.
  - P28: Playwright is a mandatory bug-catching gate.

**Do not assume stale baselines.** G0 records the actual current numbers.

---

## 4. Target design

### 4.1 New module: `server/src/config/services.ts`

Dependency-free (no logger, no Prisma) so it can be imported anywhere.

```ts
type ServiceName = "enrollpro" | "atlas" | "aims";

interface ServiceSpec {
  name: ServiceName;
  primaryEnv: string;
  legacyEnv: string;
  devDefault: string;
  requiredInProd: boolean | "when-aims-key-set";
}

export function getEnrollProBaseUrl(): string;   // always a string
export function getAtlasBaseUrl(): string;       // always a string
export function getAimsBaseUrl(): string | null; // null = not configured
export function getAimsBaseUrlOrThrow(): string; // for SSO/sync paths
export function validateServiceEnv(): void;      // called from validateEnv()
export function isKnownDevHost(url: string): boolean;
export function resetServiceWarningsForTests(): void;
```

Behavior:

| Environment | EnrollPro / ATLAS | AIMS |
|---|---|---|
| Production, env set | return normalized URL | return URL if set |
| Production, env missing | throw `[FATAL] … is not set …` | throw only if `AIMS_API_KEY` set; otherwise `null` |
| Development, env set | return normalized URL | return URL |
| Development, env missing | warn once, return current dev default | warn once, return current dev default |
| Known dev host in production | warn once, **do not throw** | same |

- Precedence is preserved: `*_URL` first, then `*_BASE_URL`.
- Trailing slashes stripped.
- Empty/whitespace values are treated as missing.
- Known dev hosts: `dev-jegs.buru-degree.ts.net`, `localhost`, `127.0.0.1`,
  `100.92.245.14`. (`njgrm…` is **not** classified as dev — it may be a real
  deployment.)
- No caching of values; env is read per call. Only warnings are de-duplicated.
- The EnrollPro **DB override stays authoritative**:
  `settings.enrollproUrl || getEnrollProBaseUrl()`.

### 4.2 Startup wiring

`server/src/config/env.ts` calls `validateServiceEnv()` after the existing
`JWT_SECRET` / `DATABASE_URL` checks and the production school-variable check.
`index.ts` already calls `validateEnv()` before route imports, so a missing URL
produces a single clear `[FATAL]` line instead of a runtime stack trace.
The `services.ts` getters remain a second layer of defense.

### 4.3 Call-site migration (16 sites)

| File | Lines (as of 2026-11-27) | Change |
|---|---|---|
| `server/src/lib/enrollproClient.ts` | 52, 66, 82 | use `getEnrollProBaseUrl()`; keep DB-first |
| `server/src/lib/enrollproBrandingSync.ts` | 103 | use `getEnrollProBaseUrl()` in the catch |
| `server/src/lib/syncCoordinator.ts` | 60, 61 | read getters inside `checkCriticalDependencies()` |
| `server/src/lib/systemHealth.ts` | 6–8 | read getters inside `getSystemHealthSnapshot()`; handle AIMS `null` |
| `server/src/lib/companionSso.ts` | 30 | remove `DEFAULT_ENROLLPRO_BASE`; use resolver |
| `server/src/routes/sync.ts` | 55, 56 | use resolver in the `/status` response |
| `server/src/routes/integration.ts` | 392 | use `getAtlasBaseUrl()` in `/status` |
| `server/src/lib/sync/httpClient.ts` | 211 | use `getAtlasBaseUrl()` |
| `server/src/lib/aimsClient.ts` | 18 | lazy `aimsUrl()`; `isAimsConfigured()` requires URL + key |
| `server/src/services/aimsSsoService.ts` | 8, 94 | use `getAimsBaseUrl()`; empty candidate when null |
| `server/src/services/aimsReverseSsoService.ts` | 12, 50 | same |

### 4.4 Password design

New `server/src/lib/syncPassword.ts`:

```ts
export interface SyncPassword {
  password: string;
  source: "env" | "random";
}

export function resolveSyncPassword(env: NodeJS.ProcessEnv = process.env): SyncPassword {
  const configured = (env.DEFAULT_SYNC_PASSWORD ?? "").trim();
  if (configured) return { password: configured, source: "env" };
  return { password: randomBytes(32).toString("hex"), source: "random" };
}
```

In `enrollproSync.ts`:
- resolve once before the teacher loop;
- hash once (`bcrypt.hash(syncPassword.password, 10)`);
- use that hash for every new teacher in the cycle;
- if `source === "random"`, log one warning: new accounts get random passwords,
  sign in via EnrollPro or reset via admin;
- **never log the password**;
- existing users are untouched (no hash rewrite).

### 4.5 CSRF design

```ts
function getCsrfSecret(): string {
  const secret = process.env.CSRF_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error("[FATAL] CSRF_SECRET or JWT_SECRET must be set");
  return secret;
}
```

- Use the getter in `generateCsrfToken()` and `validateCsrfToken()`.
- `validateEnv()` also checks the pair and exits with a clear message.
- No response-shape change; cookie name and token format stay the same.

---

## 5. Implementation order (one commit per step)

### Step 0 — Pre-flight (no code)

- [ ] Create branch `fix/phase1-service-config` from current HEAD.
- [ ] Commit the planning docs (`HARDCODED_MICROSERVICE_DATA_FIX_PLAN.md`, this file).
- [ ] Run G0 and save evidence under `artifacts/phase1/g0/`.
- [ ] Confirm `ENROLLPRO_URL == ENROLLPRO_BASE_URL`, `ATLAS_URL == ATLAS_BASE_URL`,
      `AIMS_URL == AIMS_BASE_URL` **without printing values** (see G0). If any pair
      differs, **STOP** — centralizing precedence would change behavior.

### Step 1 — Item 1: password fallback

- [ ] Add `server/src/lib/syncPassword.ts`.
- [ ] Add `server/src/__tests__/syncPassword.test.ts`.
- [ ] Wire `enrollproSync.ts` (resolve once, hash once, warn once).
- [ ] Run G1 (focused tests) + G2 (scan).
- [ ] Commit: `fix(sync): replace default teacher password fallback (Phase 1/1)`.

### Step 2 — Item 4: CSRF secret

- [ ] Replace the module constant with `getCsrfSecret()`.
- [ ] Add the check to `validateEnv()`.
- [ ] Add `server/src/__tests__/csrf-secret.test.ts`.
- [ ] Run G1 + G2.
- [ ] Commit: `fix(security): require a real CSRF secret (Phase 1/4)`.

### Step 3 — Items 2 + 3: service URL resolver

- [ ] Add `server/src/config/services.ts`.
- [ ] Add `server/src/__tests__/services-config.test.ts`.
- [ ] Migrate call sites in small batches, running the focused tests after each
      batch:
  1. `enrollproClient.ts` + `enrollproBrandingSync.ts` + `companionSso.ts`
  2. `systemHealth.ts` + `syncCoordinator.ts`
  3. `routes/sync.ts` + `routes/integration.ts` + `sync/httpClient.ts`
  4. `aimsClient.ts` + both AIMS SSO services
- [ ] Wire `validateServiceEnv()` into `env.ts`.
- [ ] Run G1 + G2 + G4 (startup smoke).
- [ ] Commit: `refactor(config): centralize microservice base URLs (Phase 1/2-3)`.

### Step 4 — Playwright spec

- [ ] Add `e2e/offline/specs/phase1-service-config.spec.ts`.
- [ ] Add `pageerror` collection to `e2e/fixtures.ts` `collectProblems` (additive).
- [ ] Run the targeted rig spec, then the full offline suite (G6).
- [ ] Commit: `test(e2e): phase1 service configuration gate`.

### Step 5 — Final gates

- [ ] Run G3 (full server suite), G4 (builds + lint + startup smoke), G5 is part of G4.
- [ ] Run G6 (Playwright).
- [ ] Run G7 (PM2 read-only + optional controlled reload).
- [ ] Run G8 (diff/scan/rollback rehearsal).
- [ ] Update both planning docs with checked boxes and evidence paths.

---

## 6. Gate framework

Save every raw output under `artifacts/phase1/<gate>/` (gitignored). A gate is
only PASS when the command was run and its output saved.

### G0 — Baseline and safety (before any code)

```powershell
git status --porcelain
git log -1 --oneline
npx pm2 list
npx pm2 logs server --lines 300 --nostream | Tee-Object artifacts/phase1/g0/pm2-baseline.log
Get-Content "$env:USERPROFILE\.pm2\logs\server-error.log" -Tail 200 |
  Tee-Object artifacts/phase1/g0/pm2-error-baseline.log
```

Env-pair equality check (no secret values printed):

```powershell
function Test-Pair($a, $b) {
  $av = (Select-String -Path "server\.env" -Pattern "^$a=" | Select-Object -First 1).Line.Split('=',2)[1].Trim()
  $bv = (Select-String -Path "server\.env" -Pattern "^$b=" | Select-Object -First 1).Line.Split('=',2)[1].Trim()
  if ($av -ne $bv) { Write-Error "$a and $b differ" } else { Write-Host "$a == $b (values hidden)" }
}
Test-Pair "ENROLLPRO_URL" "ENROLLPRO_BASE_URL"
Test-Pair "ATLAS_URL" "ATLAS_BASE_URL"
Test-Pair "AIMS_URL" "AIMS_BASE_URL"
```

- [ ] Branch created; only planning docs committed.
- [ ] PM2 `server` online, restart count recorded.
- [ ] All three env pairs equal.
- [ ] Baseline server tests, builds, lint, and rig suite recorded (commands below).
- [ ] Baseline greps recorded:
  ```powershell
  Get-ChildItem -Recurse -File server/src -Include *.ts |
    Select-String -Pattern 'dev-jegs\.buru-degree\.ts\.net|njgrm\.buru-degree\.ts\.net|100\.92\.245\.14|password123|csrf-fallback-secret'
  ```
  (`rg` is fine too if installed; the PowerShell version is the gate of record.)

### G1 — Focused tests (per step, twice for determinism)

```powershell
pnpm --prefix server exec vitest run `
  src/__tests__/syncPassword.test.ts `
  src/__tests__/csrf-secret.test.ts `
  src/__tests__/services-config.test.ts
```

- [ ] All pass, twice.
- [ ] No test skipped or loosened.
- [ ] No new `any` or `@ts-ignore`.

### G2 — Contract scan (old patterns must be gone)

```powershell
Get-ChildItem -Recurse -File server/src -Include *.ts |
  Select-String -Pattern 'dev-jegs\.buru-degree\.ts\.net|njgrm\.buru-degree\.ts\.net|100\.92\.245\.14'
Get-ChildItem -Recurse -File server/src -Include *.ts |
  Select-String -Pattern 'password123|csrf-fallback-secret'
```

Pass: zero matches in production source. Test files may contain the strings only
where they assert the fallback is gone (document the exception in the commit).

### G3 — Full server suite

Use the `*_test` database env from `docs/PLAN_FULL_AUDIT_REMEDIATION.md` §4.1
(never echo the URL).

```powershell
pnpm --prefix server test
```

Pass: exit 0, failure count 0, pass count >= G0 baseline.

### G4 — Builds, lint, startup smoke

```powershell
pnpm run typecheck
pnpm run build
pnpm --prefix server run build
pnpm run lint
```

Startup smoke (PowerShell; dummy JWT/DATABASE values are enough for
`validateEnv`, no DB connection is opened):

```powershell
function Test-Startup($removeUrls, $aimsKey, $expectFail) {
  $env:NODE_ENV = "production"
  $env:JWT_SECRET = ("x" * 64)
  $env:DATABASE_URL = "postgresql://u:p@127.0.0.1:5432/smart_test_db"
  if ($aimsKey) { $env:AIMS_API_KEY = "dummy" } else { Remove-Item Env:AIMS_API_KEY -ErrorAction SilentlyContinue }
  if ($removeUrls) {
    Remove-Item Env:ENROLLPRO_URL,Env:ENROLLPRO_BASE_URL,
      Env:ATLAS_URL,Env:ATLAS_BASE_URL,Env:AIMS_URL,Env:AIMS_BASE_URL -ErrorAction SilentlyContinue
  }
  pnpm --prefix server exec ts-node --transpile-only -e "require('./src/config/env').validateEnv()"
  $code = $LASTEXITCODE
  if ($expectFail -and $code -eq 0) { Write-Error "expected failure but passed" }
  if (-not $expectFail -and $code -ne 0) { Write-Error "expected pass but failed" }
}
```

Cases:
- [ ] Production + all URLs set → exit 0.
- [ ] Production + EP/ATLAS missing → exit 1 with `[FATAL]` naming them.
- [ ] Production + AIMS key set + AIMS URL missing → exit 1.
- [ ] Production + AIMS key absent + AIMS URL missing → exit 0 (AIMS optional).
- [ ] CSRF: `CSRF_SECRET` removed, `JWT_SECRET` set → exit 0; both removed →
      `validateEnv` already exits on `JWT_SECRET` first.

### G5 — Service resolver unit matrix

Covered by G1, but the matrix must include:
- [ ] dev missing → dev defaults (EP, ATLAS, AIMS).
- [ ] prod missing EP → throws.
- [ ] prod missing ATLAS → throws.
- [ ] prod AIMS key set + missing URL → throws.
- [ ] prod AIMS key absent + missing URL → `null`; `getAimsBaseUrlOrThrow()` throws.
- [ ] precedence `*_URL` > `*_BASE_URL`.
- [ ] trailing slash normalization.
- [ ] empty/whitespace treated as missing.
- [ ] known dev host warning fires once in production, not in dev.
- [ ] `njgrm…` is not warned.
- [ ] EnrollPro DB override still wins (integration test or code inspection with
      `getEnrollProEffectiveBaseUrl`).

### G6 — Playwright checks (isolated rig only)

The rig is safe: `smart_*_test` database, loopback stubs, ports 5004/5174.
Never point it at the live stack.

```powershell
# Needs: DATABASE_URL (test DB), ENROLLPRO_URL/ATLAS_URL/AIMS_URL loopback,
# and SMART_TEST_* credentials (see e2e/offline/guards.mjs).
pnpm run test:e2e:offline -- phase1-service-config
pnpm run test:e2e:offline
```

New spec: `e2e/offline/specs/phase1-service-config.spec.ts`

| Check | Assertion |
|---|---|
| Admin login | `/admin/health` loads, no bounce to `/login` |
| All services healthy | EnrollPro, Atlas, AIMS cards show `HEALTHY` |
| Configured URLs | cards show `127.0.0.1:5999`, `127.0.0.1:5998`, `127.0.0.1:5997` |
| Sources endpoint | `GET /api/sync/status` → `sources.enrollpro` / `sources.atlas` match the loopback stubs |
| No hardcoded hosts | response JSON does not contain `dev-jegs`, `njgrm`, `100.92.245.14` |
| AIMS outage | AIMS `error500` → AIMS `DOWN`, EnrollPro/ATLAS still `HEALTHY` |
| AIMS recovery | back to `online` + Refresh → AIMS `HEALTHY` |
| CSRF | `GET /api/health` sets `x-csrf-token`; value has 3 dot-separated parts |
| Login still works | admin login POST succeeds after the CSRF change |
| Error hygiene | no console errors, no `pageerror`, no unexpected API >= 400 |

Regression specs to run in the same gate:
- [ ] `offline-systems.spec.ts` (S4 EP outage, S8 ATLAS outage, S9 recovery, S10 AIMS outage).
- [ ] `offline-portal.spec.ts` (portal rendering).
- [ ] Full offline suite at the final gate.

**Do not** run `pnpm run test:e2e` (live stack, real data/credentials) unless the
user explicitly approves a separate live smoke.

### G7 — PM2 log gate (read-only by default)

Baseline was captured in G0.

Read-only checks (safe, no restart):

```powershell
npx pm2 list
npx pm2 logs server --lines 300 --nostream | Tee-Object artifacts/phase1/g7/pm2-readonly.log
Get-Content "$env:USERPROFILE\.pm2\logs\server-error.log" -Tail 200 |
  Tee-Object artifacts/phase1/g7/pm2-error-readonly.log
```

Controlled reload (only when `AUDIT_ALLOW_PM2_RELOAD=1` and no demo/test is running):

```powershell
$env:AUDIT_ALLOW_PM2_RELOAD = "1"
$outBefore = (Get-Content "$env:USERPROFILE\.pm2\logs\server-out.log").Count
$errBefore = (Get-Content "$env:USERPROFILE\.pm2\logs\server-error.log").Count

npx pm2 restart server --update-env

# Wait for health (max 30s)
1..30 | ForEach-Object {
  try {
    $r = Invoke-WebRequest -UseBasicParsing http://localhost:5003/api/health
    if ($r.StatusCode -eq 200) { return }
  } catch { Start-Sleep -Seconds 1 }
}

# Exercise the changed paths: admin health + sync status via Playwright or a
# logged-in API call, then capture only the new log lines.
npx pm2 logs server --lines 300 --nostream | Tee-Object artifacts/phase1/g7/pm2-after.log
Get-Content "$env:USERPROFILE\.pm2\logs\server-error.log" |
  Select-Object -Skip $errBefore | Tee-Object artifacts/phase1/g7/pm2-error-new.log
```

Scan for phase-specific failure signatures:

```powershell
Select-String -Path artifacts/phase1/g7/pm2-after.log,artifacts/phase1/g7/pm2-error-new.log `
  -Pattern 'FATAL|Unhandled|UnhandledPromiseRejection|TypeError|ReferenceError|Cannot read|Invalid or missing CSRF|PrismaClientKnownRequestError|ECONNREFUSED'
```

Pass:
- [ ] `pm2 list` shows `server` online; restart count did not increase due to a crash.
- [ ] `/api/health` returns 200 after reload.
- [ ] No new error-level lines versus G0 baseline.
- [ ] No `[FATAL] …_URL is not set` (all env keys are present).
- [ ] No `Cannot read properties of null` from AIMS.
- [ ] No CSRF 403 spike.
- [ ] Allowlist only: expected external-offline warnings, and the new intentional
      `[EnrollProSync] DEFAULT_SYNC_PASSWORD not set — random passwords` warning.

If reload is not allowed: mark G7 `PASS_READONLY`, note that PM2 still runs the
pre-change code, and rely on G6 (rig) + G3/G4 for new-code coverage. Never claim
the live process was verified when it was not.

Never run `pm2 restart all` (it restarts `opencode-web`). Never point PM2 at a
test database.

### G8 — No-regression and rollback gate

```powershell
git diff --stat main...HEAD
git diff --name-only main...HEAD
git status --porcelain
```

- [ ] Diff contains only the files listed in Section 4.3 + new modules/tests/spec/docs.
- [ ] No `.env*` file changed.
- [ ] No Prisma schema/migration changed.
- [ ] No existing test deleted/skipped/loosened.
- [ ] File sizes: no new file over 1000 lines; no oversized file grew >100 lines.
- [ ] Contract scans from G2 still return zero production matches.
- [ ] Rollback rehearsal documented (below) without executing it.

---

## 7. Regression risk register

| Risk | Trigger | Mitigation | Detection |
|---|---|---|---|
| PM2 crash-loop after fail-fast | Missing URL in `server/.env` | G0 key-presence + env-pair check; staged rollout; revert commit | G7 restart count + `[FATAL]` scan |
| Wrong host silently used | Env missing in dev | Dev defaults warn once; production throws | G5 matrix |
| EnrollPro DB override lost | Refactor bypasses `settings.enrollproUrl` | Keep `settings.enrollproUrl || getEnrollProBaseUrl()`; inspect diff | G5 / code review |
| Branding sync precedence change | `ENROLLPRO_BASE_URL` → `ENROLLPRO_URL` | G0 verifies both values equal; stop if they differ | G0 |
| AIMS null dereference | `getAimsBaseUrl()` returns `null` | Optional type + guard in every AIMS consumer; health branch | G1, G6 AIMS-down test, G7 `Cannot read` scan |
| SSO config breaks when AIMS URL absent | SSO builds URL from null | Return empty candidate → `configured:false`; no throw | G1 + existing SSO tests |
| New teachers cannot log in locally | Random password not disclosed | EnrollPro JIT login remains; document admin reset; warning log | Unit test + manual note |
| Existing `password123` accounts remain | No data migration in scope | Record as Phase 4 follow-up; do not mass-reset | Read-only audit query |
| CSRF import-time crash in tests | Module-level throw | Lazy getter + `validateEnv` check | G1 |
| Playwright selector flake | Text-based card lookup | Scope card by exact service name; retry-free determinism | G6 (run twice) |
| Test DB contamination | Wrong `DATABASE_URL` | Rig guards refuse non-`*_test` DB | G6 guards output |
| Lint/build regression | New module/type errors | G3/G4 | Full gates |
| Hidden import of `ATLAS_BASE` | Exported constant | Grep shows no external imports; keep behavior or export getter | G2 / G3 |

---

## 8. Rollback plan

Commits are independent and reversible:

1. `fix(sync): replace default teacher password fallback`
2. `fix(security): require a real CSRF secret`
3. `refactor(config): centralize microservice base URLs`
4. `test(e2e): phase1 service configuration gate`

For any failure:
- `git revert <sha>` (never `reset --hard` on a pushed branch).
- Re-run the affected focused gate (G1) and the rig gate (G6).
- If the failure is in the PM2 reload, revert the code commit and
  `npx pm2 restart server --update-env`, then re-check G7.
- No database rollback is needed: no schema or data migration in this phase.
- Reverting the password commit does **not** restore old hashes; it only restores
  future-account behavior. Existing accounts are never rewritten.

---

## 9. Definition of Done

- [ ] All four items implemented exactly as pinned.
- [ ] G0–G8 pass with raw logs under `artifacts/phase1/`.
- [ ] Zero production occurrences of `dev-jegs…`, `njgrm…`, `100.92.245.14`,
      `password123`, `csrf-fallback-secret` (except test assertions).
- [ ] New Playwright spec passes; full offline suite passes.
- [ ] PM2 gate passes (or documented `PASS_READONLY`).
- [ ] `git diff --stat` matches the planned file list.
- [ ] Both planning docs updated with checked boxes + evidence links.
- [ ] No `.env`, schema, or unrelated file changes.
- [ ] Final commit message cites `Phase 1/<item>`.

---

## 10. Follow-ups (explicitly deferred)

- Audit existing teacher accounts whose hash matches `password123` (read-only
  count first; force reset only with user approval).
- Frontend `VITE_ENROLLPRO_PUBLIC_URL` fallback (Phase 2).
- School ID dev defaults and district fallback maps (Phase 2).
- Grading-mode cutover year config (Phase 2).
- Seed script hardening (Phase 3).
- **Rig harness issues (fixed after Phase 1):** the ExcelTemplate/`wipe.ts`
  FK loop, the photo-urls 502 stub gap, and the stale rollover spec were fixed
  on `fix/rig-harness`; the full offline suite is now **14/14 green**. See §12.

---

## 11. Execution log (2026-11-27)

Branch `fix/phase1-service-config`, based on `main` @ `0214be7`.

| Commit | Scope |
|---|---|
| `9832a36` | planning docs |
| `00ac8a4` | random sync password (item 1) |
| `de3e54a` | service URL resolver + CSRF secret (items 2–4) |
| `d0d5b05` | Playwright Phase 1 gate |
| `c17ddd4` | warn only when new accounts are created |
| `be3783a` | warning uses actual `createMany().count` (skipDuplicates-aware) |
| `c3a98f9` | gate results, checkboxes, and execution log |
| `9715686` | clean one-line `[FATAL]` exit when service URLs are missing |

### G0 baseline (recorded before code changes)

- `pnpm --prefix server test`: **635 passed / 77 skipped**, 0 failed.
- `pnpm run typecheck`: 0; root build: 0; server build: 0.
- `pnpm run lint`: **0 errors / 1259 warnings**.
- Offline rig: **8 passed / 2 failed** — the two pre-existing failures above
  (both fixed later in §12; the final suite is 14/14).
- `server/.env` URL key pairs equal (values not printed); `DEFAULT_SYNC_PASSWORD`
  absent (expected).
- PM2 `server` online, 0 restarts; no error signatures in the baseline log.

### G1 focused tests

- `services-config.test.ts`, `syncPassword.test.ts`, `csrf-secret.test.ts`:
  **22 passed**, run twice (deterministic).
- After the warning refinements: `syncPassword.test.ts` **5 passed**.
- Evidence: `artifacts/phase1/g1/`.

### G3/G4 full verification

- `pnpm --prefix server test`: **657 passed / 77 skipped**, 0 failed.
  - Increase over baseline is exactly the 22 new tests.
  - A pre-existing `wipe.test.ts` FK failure appeared after the first rig run
    because the rig server creates an SF6 `ExcelTemplate`. Clearing only the
    test DB's template row restored a clean run. Recorded as a pre-existing
    harness bug (see §10).
  - Re-ran the full suite after the final warning refinement (`be3783a`):
    **657 passed / 77 skipped**, 0 failed.
- `pnpm run typecheck` 0, root `pnpm run build` 0, server `pnpm run build` 0,
  `pnpm run lint` 0 errors / 1259 warnings (unchanged).
- Startup smoke matrix:
  - prod + all URLs set → exit 0
  - prod + EP/ATLAS missing → exit 1, one-line `[FATAL] ENROLLPRO_URL ...`
    (no stack trace after `9715686`)
  - prod + AIMS key set + AIMS URL missing → exit 1, `[FATAL] AIMS_URL ...`
  - prod + AIMS disabled + URL missing → exit 0
  - Re-ran the full server suite after `9715686`: **657 passed / 77 skipped**,
    0 failed.
- Evidence: `artifacts/phase1/g3/`, `artifacts/phase1/g4/`.

### G6 Playwright

- New `phase1-service-config.spec.ts`: **4/4 passed**.
  - Configured loopback URLs shown on `/admin/health`.
  - AIMS `error500` → only AIMS `DOWN`, recovery to `HEALTHY`.
  - `/api/sync/status` sources are loopback, no `dev-jegs`/`njgrm`/IP.
  - CSRF cookie present (3-part token), admin login works.
- Regression specs: `offline-systems` **4/4**, `offline-portal` **4/4**.
- Full rig suite: **12 passed / 2 failed** — exactly the same two pre-existing
  failures as G0, no new failures. The 4 new tests account for the +4 pass.
- Evidence: `artifacts/phase1/g6/`.

### G7 PM2 (live process)

- `pm2 list`: `server` online, 0 restarts; `client` online.
- `GET /api/health` → **200**.
- The live `ts-node-dev` process auto-reloaded on each source edit; no manual
  `pm2 restart` was needed (so P27 read-only policy was respected).
- Live sync cycles after the change completed normally (EnrollPro 0 learners,
  ATLAS 43 teachers matched).
- Error scan (`FATAL`, `Unhandled`, `TypeError`, `Cannot read`, CSRF, Prisma,
  `ECONNREFUSED`): **none**.
- Only expected warning: random password for newly created teacher accounts
  (with the accurate insert count). After the final `createMany().count` fix,
  the next live sync cycle completed with **no false-positive warning**.
- Evidence: `artifacts/phase1/g7/`.

### G8 no-regression scan

- Diff contains only the 24 planned files (22 code/test/spec + 2 docs).
- No `.env*`, Prisma schema, or migration changes.
- No hardcoded URLs outside `server/src/config/services.ts` and tests.
- No `password123`/`csrf-fallback-secret` fallback assignments (only comments
  and negative test assertions).
- No old `*_URL ?? *_BASE_URL` ternaries or `DEFAULT_AIMS_BASE` left.
- File sizes: new files are 13–200 lines; `enrollproSync.ts` +12 lines,
  `enrollproClient.ts` +1 line (both pre-existing >1000, under the +100 rule).

## 12. Follow-up — offline rig harness (2026-11-27)

Branch `fix/rig-harness`, merged into `main` (`eec51a3`).

- `e2e/offline/run-playwright.mjs` now runs `scripts/wipe.ts --wipe-templates`.
  The rig server creates the SF6 `ExcelTemplate` on boot; keeping templates on
  the next wipe hit the `ExcelTemplate_uploadedBy_fkey` FK. A full rig wipe is
  the correct semantics.
- `e2e/offline/enrollpro-stub.mjs` now serves the media endpoints
  (`/api/v1/media/signed-urls` and single `signed-url` 404), removing the
  pre-existing photo-urls 502.
- `e2e/offline/specs/offline-zz-rollover.spec.ts` was rewritten to assert the
  **documented rollover guard** (old year stays active, rollover reported
  blocked, new year not activated) instead of the obsolete "activate the new
  year despite an unfinalized section" expectation. It runs one deterministic
  admin sync and checks the registrar orientation.
- Result: `pnpm run test:e2e:offline` → **14/14 passed**.

### Deviations recorded

- `getCsrfSecret()` lives in `server/src/lib/csrfSecret.ts` (not inline in
  `middleware/csrf.ts`) so its unit test can import it without Express/Prisma
  side effects.
- G2 allows the dev defaults in `server/src/config/services.ts` (the single
  sanctioned location) and negative assertions in tests; there are zero
  scattered copies.
- The full rig suite cannot be green because of the two pre-existing failures;
  Phase 1's gate is the new spec + the related regression specs + a full-suite
  comparison showing no new failures.
