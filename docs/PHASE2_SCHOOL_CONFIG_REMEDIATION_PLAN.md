# Phase 2 — Remove Single-School Assumptions

Status: **IMPLEMENTED — gates passed (see §5)**
Created: 2026-11-27
Scope anchor: `docs/HARDCODED_MICROSERVICE_DATA_FIX_PLAN.md` items **5, 6, 7, 10**
Branch: `fix/phase2-school-config`
Base: `main` after Phase 1 + rig harness merge

---

## 1. Scope

| # | Item | Files |
|---|---|---|
| 5 | Remove school ID dev defaults from code | `server/src/config/schoolEnv.ts`, `server/src/config/env.ts`, tests |
| 6 | Remove hardcoded district maps; preserve stored district | `server/src/lib/schoolIdentityText.ts`, `server/src/lib/enrollproBrandingSync.ts`, `server/src/lib/schoolSettingsSnapshot.ts`, `server/src/routes/admin-sub/system.ts`, tests |
| 7 | Make the zero-based grading cutover configurable | `server/src/lib/gradingMode.ts`, tests |
| 10 | Remove frontend EnrollPro URL fallback | `src/contexts/ThemeContext.tsx`, `src/components/layout/IntegratedSystemsNav.tsx`, `src/pages/auth/SsoSessionPage.tsx`, `src/pages/auth/SsoErrorPage.tsx` |

Out of scope: Phase 3 seed hardening, password audit, schema changes, `.env` edits.

---

## 2. Pinned decisions

### 2.1 School IDs (item 5)

- Delete the `DEFAULTS` map (`38`, `1`, `3`) from `schoolEnv.ts`.
- Every environment must provide `ENROLLPRO_SCHOOL_YEAR_ID`, `ATLAS_SCHOOL_ID`,
  `ATLAS_SCHOOL_YEAR_ID`; a missing value throws a clear `[FATAL]` error.
- `validateEnv()` now requires these vars in **all** environments (not only
  production), so a fresh clone fails at startup instead of silently using
  another school's IDs.
- `schoolEnv.test.ts` is updated: dev missing → throws (not defaults).
- The live `.env`, PM2, offline rig, and server tests already provide these
  values, so no production behavior change.

### 2.2 District (item 6)

- Delete `DISTRICT_BY_SCHOOL_ID` and `DISTRICT_BY_SCHOOL_NAME` from
  `schoolIdentityText.ts`.
- `buildSchoolIdentityUpdate` already skips blank districts; the branding sync
  no longer fills a blank district from a code map. The existing
  `SystemSettings.district` is preserved when EnrollPro omits the field.
- Remove `resolveDistrictFallback` and `applyDistrictFallback`; admin/public
  settings and SF snapshots return the stored district as-is.
- New schools must get the district from EnrollPro or an admin edit. No guessed
  district is ever written.

### 2.3 Grading cutover (item 7)

- Add `ZERO_BASED_GRADING_START_YEAR` (server env, optional).
- `getZeroBasedGradingStartYear()` validates the value (2000–2100) and falls
  back to the current policy default **2027** with a warning when invalid.
- `recommendedModeForSchoolYear(label, cutoverYear?)` accepts the cutover so it
  is unit-testable; the route uses the env-backed default.
- No schema change; no `.env` edit. The live deployment keeps the 2027 default
  until the env var is set.

### 2.4 Frontend EnrollPro URL (item 10)

- Remove `DEFAULT_ENROLLPRO_PUBLIC_URL = "https://dev-jegs…"`.
- Initial value is `import.meta.env.VITE_ENROLLPRO_PUBLIC_URL || ""`.
- The settings API still fills the real URL at runtime.
- When the URL is empty:
  - the EnrollPro launch button is hidden;
  - the “Return to EnrollPro” buttons on the SSO pages are hidden.
- Offline rig sets `ENROLLPRO_PUBLIC_URL=http://127.0.0.1:5999` so tests are
  hermetic and never see the dev host.

---

## 3. Gates

### G0 — Baseline

- `pnpm --prefix server test` (test DB): expect 657 passed / 77 skipped.
- `pnpm run typecheck`, `pnpm run build`, `pnpm --prefix server run build`,
  `pnpm run lint`: 0 errors.
- `pnpm run test:e2e:offline`: **14/14** (green after the rig harness merge).
- PM2 baseline: `server` online, health 200, no error signatures.

### G1 — Focused tests

- `schoolEnv.test.ts`
- `enrollpro-branding-identity.test.ts`
- `grading-mode.test.ts`
- Run twice.

### G2 — Contract scans

- No `38`/`1`/`3` school-ID defaults in `schoolEnv.ts`.
- No `Hinigaran`/`Pulupandan`/`302651`/`302624`/`300847` in production source.
- No `dev-jegs.buru-degree.ts.net` in frontend source.
- No `2027` cutoff outside the documented default helper/test.

### G3 — Full verification

- Full server suite, both builds, typecheck, lint.
- Offline rig 14/14.
- PM2 read-only log scan + live sync cycle.

### G4 — Rollback

- One commit per item; `git revert <sha>` and re-run G1/G3.
- No data migration, so no DB rollback needed.

---

## 4. Implementation order

1. Items 5 + 7 (server config, small and pure).
2. Item 6 (district removal, test updates).
3. Item 10 (frontend guards + rig env).
4. Full gates and merge.

---

## 5. Execution log (2026-11-27)

Branch `fix/phase2-school-config`, based on `main` after Phase 1 + rig harness.

| Commit | Scope |
|---|---|
| `518c359` | Phase 2 plan |
| `2046070` | remove compiled-in school ID defaults (item 5) |
| `658bb37` | remove hardcoded district fallbacks (item 6) |
| `7d2ad39` | configurable zero-based cutover (item 7) |
| `ba17719` | remove frontend EnrollPro URL fallback (item 10) |

### Gates

- Focused tests (`schoolEnv`, `enrollpro-branding-identity`, `grading-mode`):
  **25/25 passed**.
- Full server suite: **654 passed / 77 skipped, 0 failed**
  (657 before; 3 obsolete district-map tests removed, 2 cutover tests added).
- `pnpm run typecheck`: 0; root build: 0; server build: 0.
- `pnpm run lint`: **0 errors / 1259 warnings** (unchanged).
- Offline rig: **14/14 passed**.
- Live PM2: `server` online, health 200, no error signatures; settings still
  return `district=Hinigaran I` (preserved, not guessed) and the configured
  EnrollPro public URL. Sync cycle completed normally.
- Contract scans:
  - no `38`/`1`/`3` school-ID defaults in `schoolEnv.ts`;
  - no `Hinigaran`/`Pulupandan`/`302651`/`302624`/`300847` in production source;
  - no `dev-jegs.buru-degree.ts.net` in `src/`;
  - `2027` remains only as the documented `gradingMode.ts` default and in tests.

### Notes

- `ZERO_BASED_GRADING_START_YEAR` is optional; unset → 2027. Invalid values warn
  and fall back to 2027.
- The frontend hides EnrollPro launch/return buttons when the URL is empty; the
  settings API normally supplies it. The rig pins it to the loopback stub.
- No schema, migration, or `.env` changes.
