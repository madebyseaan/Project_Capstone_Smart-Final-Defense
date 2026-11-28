# Plan: CI + Deployment Topology (1 DB vs 5 DB, 1 Backend)

**Date:** 2026-11-28
**Status:** Proposal — no code changes yet
**Related:** `docs/MAINTAINABILITY_READINESS_2026-11-28.md`

---

## 1. TL;DR

- **CI does not conflict with the architecture.** CI tests the codebase; topology decides where that code runs. A pipeline works the same whether you deploy one stack or five.
- The thing that *does* change with topology is **deployment, backups, monitoring, and migrations** — not CI.
- **"5 databases, 1 backend" is not a small deployment change.** The code currently assumes one database per process (`DATABASE_URL`) and one school per deployment (env school IDs). Serving 5 schools from one backend is a multi-tenant refactor, not a config switch.
- **Recommendation:** keep **1 DB + 1 backend per school** (the current model, replicated 5 times), and centralize operations later. Do not build "5 DB / 1 backend" unless there is a hard requirement (e.g. one login for all schools, one admin console across schools, or hosting cost forces it).

---

## 2. What the code assumes today

| Assumption | Evidence |
|---|---|
| One database per process | `server/src/lib/prisma.ts` creates one `PrismaClient` from `DATABASE_URL` |
| One school per deployment | `server/src/config/schoolEnv.ts` reads `ENROLLPRO_SCHOOL_YEAR_ID`, `ATLAS_SCHOOL_ID`, `ATLAS_SCHOOL_YEAR_ID` from env and fails fast |
| No tenant column anywhere | Prisma schema has no `schoolId`; runbook states single-tenant explicitly |
| One scheduler per process | `syncCoordinator` is a module-level singleton |
| One uploads folder | `server/uploads` served statically |
| One auth realm | JWT role only; no tenant claim |

This is a **single-tenant monolith**. That is a valid, low-risk design — not a flaw.

---

## 3. Topology options

| Option | What it means | Refactor | Isolation | Ops cost | Verdict |
|---|---|---|---|---|---|
| **A. One stack per school** (current) | 5 × (frontend + backend + DB) | None | Strongest | 5× deploys, but scriptable | **Recommended now** |
| **B. 5 DBs, 1 backend** | One backend routes each request to a school DB | Large (4–8 weeks) | Strong data isolation | Medium | Only with a hard requirement |
| **C. 1 DB, `schoolId` column** | All schools share tables | Very large (8–12+ weeks) | Weak — one bad query leaks data | Low | **Avoid** |
| **D. Containers per school + control plane** | Same as A, but Docker/orchestrator + one dashboard | Medium (ops only) | Strongest | Lowest at scale | **Best later** |

### Why B is expensive
`5 DB / 1 backend` needs, at minimum:
1. Tenant resolution per request (subdomain, path, or login claim).
2. A Prisma client per tenant (connection pool × 5) or dynamic connection routing.
3. Tenant-aware auth/session and audit logs.
4. Per-tenant school IDs and EnrollPro/ATLAS credentials (today they are env-level).
5. Scheduler fan-out: 5 sync loops, 5 circuit breakers, 5 SSE channels.
6. Per-tenant migrations and backups.
7. Tenant-isolation tests — the highest-risk area; one missed `where` leaks grades.

It is still a monolith (one codebase, one process); "multi-tenant" is the word, not "microservices". Microservices are not needed here.

### Why A is not a dead end
Five stacks sound messy, but each is identical and boring:
- One `.env` per school, one DB per school.
- The same release script runs 5 times.
- The same backup job runs 5 times.
- A failure in School A cannot touch School B.

The real cost of A is operational repetition — and that is exactly what a control script or, later, containers remove.

---

## 4. Does CI conflict with either choice?

**No.** CI has only two topology touchpoints:

1. **Test database.** Today the suite refuses to run unless `DATABASE_URL` is a `*_test` DB (`server/vitest.config.ts`). Under A, that stays as-is. Under B, CI needs a tenant-isolation test that creates 2 test DBs and proves School A cannot read School B.
2. **Migration check.** CI runs `prisma migrate deploy` against a throwaway DB to prove migrations apply cleanly. Under A that is one DB; under B it is a loop over tenants.

Everything else — typecheck, build, lint, unit tests, e2e — is identical.

**What must not be baked into CI:** school IDs, domains, credentials, or a specific number of schools. Keep those as environment/config, so a decision later does not rewrite the pipeline.

---

## 5. CI design for this repo

### Trigger
- On every pull request to `main`.
- On every push to `main` (post-merge verification).
- Nightly (optional): e2e + offline rig.

### Pipeline (GitHub Actions, Ubuntu)
```
checkout
setup node 22 + pnpm (cached)
pnpm install --frozen-lockfile
pnpm --prefix server prisma:generate

# fast checks
pnpm typecheck
pnpm lint

# build
pnpm build
pnpm --prefix server build

# database checks (PostgreSQL service container)
DATABASE_URL=postgresql://.../smart_test_db
pnpm --prefix server prisma:migrate   # or migrate deploy against test DB
pnpm --prefix server test             # runs require-test-db + seed + vitest
```

### Rules
- **Branch protection:** `main` requires the CI check; no direct pushes.
- **No real secrets in CI.** Test `JWT_SECRET`, dummy school IDs, a disposable DB.
- **Lint policy:** do not fail on the existing 1,260 warnings. Fail only on **new** errors; ratchet warnings per changed file later.
- **E2E stays out of the blocking pipeline at first.** It needs a running frontend/backend and seeded data; run it nightly until it is stable.

### Expected friction on the first run
The project has only been verified on Windows. Expect a handful of portability issues (path casing, line endings, `pg_dump` assumptions). Budget half a day to green the first run. That is normal and valuable — it is the first time the suite runs on a clean machine.

### Acceptance criteria
- [ ] A PR with a type error cannot merge.
- [ ] A PR that breaks a backend test cannot merge.
- [ ] Migrations apply cleanly to an empty DB in CI.
- [ ] The pipeline runs in under ~10 minutes with pnpm cache.
- [ ] No production credentials exist in the workflow.

---

## 6. Phased plan

### Phase 0 — Decide (this week)
- [ ] Confirm: 5 schools = 5 isolated deployments, or 1 shared backend?
- [ ] If shared: write the tenant requirements first (shared login? cross-school admin? cost ceiling?).
- [ ] Record the decision in an ADR (`docs/adr/0001-tenancy.md`).

### Phase 1 — CI (half a day to one day)
- [ ] Add `.github/workflows/ci.yml` per §5.
- [ ] Add PostgreSQL service + test env.
- [ ] Protect `main`.
- [ ] Fix portability failures until green.

### Phase 2 — Ops baseline (one week, topology-independent)
- [ ] Release script: install → migrate deploy → build → restart → health gate → rollback.
- [ ] Nightly backup + retention + one tested restore.
- [ ] Real health checks (DB, last backup, uptime) replacing the hardcoded dashboard values.
- [ ] Uptime monitor + error tracking.

### Phase 3 — Only if shared backend is chosen
- [ ] ADR for tenant routing.
- [ ] Connection-per-tenant Prisma layer.
- [ ] Tenant claim in JWT + audit context.
- [ ] Scheduler fan-out and per-tenant credentials.
- [ ] CI isolation tests (School A cannot read School B).
- [ ] Per-tenant migration + backup runbook.

---

## 7. Recommendation

1. **Adopt CI now.** It is independent of the topology debate and pays off immediately.
2. **Keep one stack per school for the next 1–2 years.** Five copies of a boring stack are cheaper and safer than one clever multi-tenant backend.
3. **Write the tenancy ADR before any multi-tenant code.** The expensive mistake is starting "5 DB / 1 backend" halfway and discovering the scheduler, auth, and uploads assumptions too late.
4. **Revisit containers (Option D) when school count passes ~3–5.** That gives one dashboard and one deploy command without touching application code.

---

## 8. Open questions

- How many schools are actually planned in the next 12 months?
- Is a single login across schools a requirement, or is one portal per school acceptable?
- Who operates the servers — a central IT person, or someone at each school?
- Is there a budget ceiling that rules out 5 small VPS instances?
- Do any schools need to share data (transferees, cross-school reports)? If yes, that changes the tenancy decision.
