# SMART Maintainability & Future-Proofing Audit

**Date:** 2026-11-28
**Scope:** `src/`, `server/src/`, `server/prisma/`, scripts, tests, deployment config, docs
**Mode:** Read-only audit. No application code changed.

---

## 1. Verdict

**7/10 for future-proofing.** The architecture is better than a typical capstone system:
DepEd policy data (weights, transmutation, templates, term labels, school identity) lives in
the database and is admin-editable. That is the single most important future-proofing decision,
and it is already done.

The remaining risk is **not features**. It is **operations**: backup/restore, releases,
migrations, monitoring, and the frontend↔backend contract. Those are exactly the areas where
a school would still call a programmer today.

Realistic target: **zero code changes for a full school year**, with a 1-day handoff when a
real change is needed. Zero programmers forever is not achievable; policy and integration
changes will always need someone.

---

## 2. What is already future-proof

| Area | Evidence | Why it matters |
|---|---|---|
| Grading policy is data | `GradingConfig`, `TransmutationEntry`, `SchoolYear.gradingMode`, `SystemSettings.termLabel*` | Admin changes weights/table/mode without code |
| Form templates are data | `ExcelTemplate` + `templateService` placeholders (`{{SCHOOL_NAME}}`, `{{#STUDENTS}}`) | Replace a DepEd form without a rebuild (layout-permitting) |
| Term/school year is live | `resolveCurrentTerm()` / `schoolYearResolver` with DB fallback | No hardcoded school year; rollover is detected |
| Rollover is guarded | `rollover.ts`, remedial block, `reconcileRemedialRows`, EOSY finalization | Prevents the classic "archived the wrong year" disaster |
| Grade integrity guards | Locks (archived → year → term → legacy), approved edit-request bypass, snapshots | Policy survives staff mistakes |
| Sync resilience | `syncCoordinator` lock, circuit breaker, recovery hook, SSE status | EnrollPro/ATLAS outages degrade instead of corrupting |
| Audit + retention | `AuditLog`, configurable retention for audit/sync/snapshots | Compliance and disk safety without a developer |
| Test depth | 97 backend test files / 790 cases, 44 Playwright tests, isolated `_test` DB guard | Refactors are recoverable |
| Strict TypeScript | FE `strict`, `noUnusedLocals`, server `strict`; both builds pass | Most breakage is caught before runtime |
| Indexed schema | 33 models, 15 composite uniques, 62 indexes | Data grows without immediate query collapse |

---

## 3. What still requires a programmer

### P0 — can cause downtime or data loss

1. **Backups are manual and unverified.**
   `server/scripts/backup.ts` is a one-shot `pg_dump`. There is no scheduled job, no retention,
   no off-machine copy, and **no restore script or restore drill**. A backup that has never
   been restored is not a backup.

2. **No one-command release.**
   The runbook documents `prisma migrate deploy`, but no script enforces it. Production PM2 runs
   `ts-node-dev --transpile-only` (`ecosystem.config.cjs`), i.e. the dev loader in production:
   slower, memory-hungry, and type errors are ignored at runtime. There is no version tag,
   health gate, or rollback command.

3. **No monitoring or alerting — and the dashboard reports fake health.**
   No Sentry/GlitchTip, no uptime ping, no disk/DB alerts. Logs go to PM2/console only.
   `GET /api/health` always returns `ok` and does not check the database.
   `GET /api/admin/dashboard` returns literal `database: "healthy"`, `lastBackup: "N/A"`,
   `uptime: "99.9%"` (`server/src/routes/admin-sub/dashboard.ts:226-229`), so the admin
   dashboard can show green during an outage. The first person to notice is a teacher.

4. **Operational secrets in tracked files.**
   `ecosystem.config.cjs` contains a hardcoded `OPENCODE_SERVER_PASSWORD` and a machine-specific
   absolute path. `SystemSettings.enrollproPassword` is stored plaintext (documented in schema).
   Neither is fatal, but both are handoff/security debt.

### P1 — silent wrong behavior, or a developer needed for small changes

5. **The frontend↔backend contract is handwritten.**
   `src/lib/api.ts` is 2,980 lines with 132 exported types and no shared package. A backend field
   rename compiles on both sides and fails only at runtime. Only 72 of 236 endpoints use
   `validate(...)`; the frontend does not parse responses with zod. `any` count: 617 backend,
   167 frontend (1,115 lint warnings total).

6. **Business rules are duplicated.**
   `src/lib/gradeMath.ts` mirrors `server/src/lib/gradeDerivation.ts` + `examMath.ts` +
   `gradingMode.ts`. They must stay byte-for-byte equivalent, but there is no FE/BE parity test.
   The 30/30/40 exam split exists in both files.

7. **Silent failures.**
   684 `catch` blocks, 55 fully empty. Many paths `return null`/empty arrays, so a failed API call
   renders a blank screen. There is no React `ErrorBoundary`: one render error whites out the app.

8. **No CI.**
   Tests and builds are excellent but run manually. Nothing prevents a broken commit from being
   deployed, and 1,260 lint warnings hide new ones.

9. **Nine files exceed the 1,000-line rule** (`api.ts`, `registrar/main.ts`, `enrollproClient.ts`,
   `enrollproSync.ts`, `grades-sub/classes.ts`, `admin-sub/system.ts`, `teacher/Dashboard.tsx`,
   `atlasSync.ts`, `SchoolForms.tsx`). These are the highest-churn files and the hardest to hand off.

### P2 — knowledge and speed debt

10. **Docs sprawl:** 143 markdown files (~2.6 MB), 109 named PLAN/HANDOFF/FIX/AUDIT. The current
    truth is hard to find; stale plans read like current requirements.
11. **Dependency drift:** frontend TS ~5.9 vs server TS 6.x; no Node pin/`engines`; both
    `package-lock.json` and `pnpm-lock.yaml` exist in root and `server/`; `xlsx@0.18.5` is old and
    has known advisories while `exceljs` is already installed.
12. **Single-tenant onboarding is manual:** each school = new DB + hand-edited `.env` + runbook.
13. **Form layout is semi-hardcoded:** ECR export uses fixed rows (`MALE_START_ROW = 18`, etc.).
    A DepEd layout change still needs code, even though templates are DB-driven.
14. **Dead scripts:** `server/scripts/_tmp_diag_ep.ts`, `_tmp_diag_schedule.ts`.

---

## 4. The no-programmer test

A school admin should be able to do all of these without code:

| Task | Works today? |
|---|---|
| Create users, reset passwords | Yes |
| Assign teachers to classes | Yes |
| Change grading weights / transmutation table | Yes (UI) |
| Change grading mode per school year | Yes (UI) |
| Change term labels / branding / school identity | Yes (UI) |
| Lock/unlock grades, finalize terms, finalize EOSY | Yes (UI) |
| Generate SF9/SF10/SF1/SF5 | Yes (UI), layout changes need code |
| Trigger or repair sync | Yes (UI + scheduler) |
| Add a new school year / rollover | Mostly, via EnrollPro |
| **Restore a database backup** | **No** |
| **Upgrade the app safely** | **No** |
| **Know something is broken before users do** | **No** |
| **Add a new report/field** | **No** |

The first nine rows are the reason this system is close. The last four are the roadmap.

---

## 5. 30 / 60 / 90 plan

### First 30 days — operational safety (highest ROI)

1. **Backups that work**
   - Nightly `pg_dump -Fc` via Windows Task Scheduler (or cron).
   - Keep 14 daily + 8 weekly; copy one copy off the server.
   - Add `scripts/restore.ts` and do one real restore into a scratch DB.
   - Put "restore drill" on the start-of-term checklist.

2. **One-command release**
   - `scripts/release.ps1`: install → `prisma migrate deploy` → build FE+BE → restart →
     poll `/api/health` → rollback tag on failure.
   - PM2 runs `dist/index.js` (`server` build), not `ts-node-dev`.
   - Tag each release (`v2026.11.28`) and document rollback.

3. **Alerting**
   - External uptime monitor on `/api/health` (1-minute), alert to email/SMS.
   - Make `/api/health` return `503` when `SELECT 1` fails.
   - Replace the fake admin dashboard fields (`database`, `lastBackup`, `uptime`) with real
     checks; record the last successful backup timestamp.
   - Sentry/GlitchTip for backend + frontend, with release tags.
   - Disk-space check in the existing scheduler; audit-log warning at 80%.

4. **Hygiene**
   - Remove `OPENCODE_SERVER_PASSWORD` and machine paths from `ecosystem.config.cjs`.
   - Encrypt `enrollproPassword` at rest or require it from env.
   - Add `.nvmrc` + `engines`, delete the duplicate `package-lock.json` files,
     add `packageManager` to `package.json`.

### Days 31–60 — contract safety

5. **CI gate:** GitHub Actions (or a pre-push hook) running
   `pnpm verify` + `pnpm --prefix server test`. Block merges on failure.
6. **Shared contract:** create `shared/` with zod schemas for the top 20 endpoints
   (grades, registrar, auth, settings). Generate or hand-write the client from them.
   Parse responses in dev so drift fails loudly.
7. **Error UX:** add a top-level `ErrorBoundary`; normalize API errors to
   `{ code, message, action }`; replace the 55 empty catches with logged, user-visible failures.
8. **Split the top 5 god files** (`api.ts` first by domain, then `registrar/main.ts`,
   `system.ts`, `classes.ts`, `enrollproClient.ts`).
9. **Frontend unit tests** for `src/lib` (especially `gradeMath.ts`) plus a FE/BE
   grade-parity test using the same fixture table.

### Days 61–90 — policy agility

10. **Move remaining policy constants to config:** passing grade (75), exam sub-weights
    (30/30/40), grade descriptors, retention thresholds. Add a "preview impact" step before
    applying weight/table changes (recompute preview already exists server-side).
11. **Setup wizard** for a new school: validates EnrollPro/ATLAS IDs, writes `SystemSettings`,
    seeds the first admin — no `.env` editing.
12. **Docs consolidation:** keep 6 canonical docs (architecture, operations, grading rules,
    integrations, runbook, ADR log) and move the rest to `docs/archive/`.
13. **Dependency automation:** Renovate/Dependabot monthly; replace `xlsx` with `exceljs`
    where possible; align TypeScript versions.
14. **Data-integrity dashboard:** surface `check-data-integrity` + repair scripts as admin
    actions with dry-run and audit logging.

---

## 6. Do not do

- Do not chase zero dependencies or a rewrite. The current stack is fine.
- Do not expose raw repair scripts as one-click admin buttons before dry-run + audit exist.
- Do not add multi-tenancy "just in case"; one school per stack is a valid, safer model.
- Do not let the 1,260 lint warnings become a cleanup project. Ratchet only changed files.

---

## 7. Definition of done

The system is "future-proof enough" when all are true:

- [ ] A restore from last night's backup has been performed successfully this term.
- [ ] A release can be shipped and rolled back by a non-developer using one script.
- [ ] An outage is detected by monitoring before a teacher reports it.
- [ ] CI blocks a broken commit; tests run without being remembered.
- [ ] The frontend cannot silently disagree with the backend on a renamed field.
- [ ] An admin can change grading policy and preview the effect without code.
- [ ] A new school can be onboarded without editing `.env` by hand.
- [ ] A single operator manual explains every recurring task.
