# Audit Gap Remediation Plan — G1–G4

**Status:** implemented and verified 2026-12-05. See `docs/AUDIT_REMEDIATION_PROGRESS.md` §“Gap closure” for evidence.
**Baseline:** `main` @ `5b83dc9`, clean working tree, 2026-12-05.
**Scope:** the four owner-accepted gaps in `docs/AUDIT_REMEDIATION_PROGRESS.md` §“Accepted gaps at merge”.
**Rule for this plan:** no guesses. Every change below is tied to a verified file, a live query, or a documented framework behavior. Each phase has a rollback and a gate.

---

## 0. Verified ground truth

These are the facts the plan is built on. They were re-checked during this planning pass.

| Fact | Evidence |
|---|---|
| Audit enum values today | Live `pg_enum`: `CREATE, UPDATE, DELETE, LOGIN, LOGOUT, CONFIG`. Schema: `server/prisma/schema.prisma:862`. No `VIEW`/`EXPORT`. |
| Audit rows today | 1,083 total: `UPDATE` 720, `LOGIN` 332, `CONFIG` 30, `DELETE` 1. `VIEW`/`EXPORT` = 0. No `targetType` containing “audit” = 0. |
| Database | `smart_db`, 115 MB, PostgreSQL 18.3, current user `postgres` (`rolsuper = true`, `rolcreatedb = true`). |
| Backup tools | `pg_dump.exe`, `pg_restore.exe`, `psql.exe`, `createdb.exe`, `dropdb.exe` exist in `C:\Program Files\PostgreSQL\18\bin`. They are **not on PATH**. `server/scripts/backup.ts` already finds `pg_dump` there. |
| Prisma | `prisma 7.6.0`, `@prisma/client 7.6.0`. |
| Migration history | 7 local migration folders: `0_init` + 6 dated folders. The live `_prisma_migrations` table also contains many older legacy names (the local history was squashed). Last common migration: `20261202030000_add_section_adviser_inheritance`. Pending: `20261203090000_add_atlas_schedule_feed_cursor`. |
| `migrate status` exit code | It exits `1` because the DB has migrations that are not in the local folder. This is expected after the squash and **must not be used as a pass/fail gate**. |
| `migrate deploy` behavior | Prisma documents that `migrate deploy` does not warn when an applied migration is missing locally, and does not detect drift. It applies only unapplied local migrations. This makes it the correct tool here; `migrate dev` must not be used on this DB. |
| ATLAS table | `to_regclass('public."AtlasScheduleFeedCursor"')` is `NULL`. The migration row count is 0. |
| ATLAS feed state | `SMART_SCHEDULE_FEED_SECRET` is not set. `startAtlasScheduleFeedPoller()` returns before any DB access when the secret is absent (`server/src/lib/atlasScheduleFeed.ts:477-485`); `pollAtlasScheduleFeedOnce()` returns `not_configured` (`:387-389`). |
| Network topology | `tailscale funnel status`: `https://laptop-pfvh73qk.buru-degree.ts.net` → `http://127.0.0.1:5003`. Port 5003 listens on `::` (all interfaces); port 443 is owned by `tailscaled`. Vite proxies `/api` → `http://localhost:5003` and does **not** set `xfwd: true`. |
| Why XFF exists in rows | Funnel connects from loopback but live audit rows contain public and Tailscale `100.x` IPs. That is only possible if Funnel supplies `X-Forwarded-For`; Tailscale community/issue reports confirm it sets the header. The final proof is the live Funnel audit row in §2.5. |
| Auth today | `authenticateToken` accepts header, then `req.query.token`, then the `accessToken` cookie (`server/src/middleware/auth.ts:26-28`). |
| SSE routes today | Exactly three: `/api/admin/logs/stream` (`audit.ts:224`), `/api/admin/settings/stream` (`system.ts:1258`), `/api/integration/sync/stream` (`integration.ts:58`). |
| SSE clients today | No client appends `?token=` any more. The three EventSource call sites use same-origin cookies: `src/pages/admin/AuditLogs.tsx:231`, `src/contexts/ThemeContext.tsx:324`, `src/pages/admin/SystemSettings.tsx:101`. `useSyncStream` uses `fetch` + Bearer, not EventSource. |
| Cookie shape | `httpOnly`, `secure` when `NODE_ENV=production`, `SameSite=Lax`, `path=/`, 15 min (`server/src/lib/tokens.ts:80-86`). |
| Test DB guard | `server/vitest.config.ts` refuses any DB whose name does not match `*_test*`. `pnpm test` also runs `server/scripts/require-test-db.js`. The test DB needs the new enum values before the new tests run. |
| Known test trap 1 | `server/src/__tests__/audit-routes.test.ts:129-132` deletes audit rows by `target contains SUFFIX`, then deletes the test user. A new `VIEW` row with target “Audit Log” would survive and make the user delete fail on the FK. |
| Known test trap 2 | `server/src/__tests__/audit-facets.test.ts:93` asserts an exact actor total of 3. Logging a view on `/facets` before the count would change it. |
| Known e2e behavior | `e2e/audit-logs.spec.ts` is read-only apart from the login row. It does not assert an exact global total, so one extra view row does not break its current assertions. |

### Correction to the accepted-gap text

The accepted-gap note says “`pg_dump` is not installed on this machine”. That is **not true**. It is installed at `C:\Program Files\PostgreSQL\18\bin\pg_dump.exe`; it is simply not on `PATH`. Gap #3 is therefore a **backup + rehearsal** task, not a tooling blocker.

---

## 1. Gap #1 — the audit log does not record who reads or exports the audit log

### 1.1 What is true today

- `GET /api/admin/logs` (`server/src/routes/admin-sub/audit.ts:15-121`) reads and filters the audit trail, but writes no audit row.
- `GET /api/admin/logs/facets` (`:125-221`) returns staff activity and target-type counts, but writes no audit row.
- `GET /api/admin/logs/export` (`:244-280`) returns a CSV of up to 5,000 rows, but writes no audit row.
- There are no `VIEW` or `EXPORT` enum values. The only alternative in the current schema is `CONFIG`.
- The dashboard’s recent-activity feed takes the latest 10 audit rows unfiltered (`server/src/routes/admin-sub/dashboard.ts:91-94`). If audit views are logged, that feed will fill with “viewed the audit log” rows unless it is filtered.

### 1.2 Decision required

**Recommended: add `VIEW` and `EXPORT` to `AuditAction`.**

Why:
- The action filter, action badge, CSV action column, and dashboard labels key off the action; staff activity totals will also include the new rows. `CONFIG` would label a view/export as “Configured”, which is semantically wrong and makes the trail harder to defend.
- `ALTER TYPE … ADD VALUE` is additive and metadata-only in PostgreSQL 18. It does not rewrite `AuditLog`. Prisma’s migration API documents `addNativeEnumValue` as additive and emits exactly this SQL.
- The existing plan (`AUDIT_UI_REMEDIATION_PLAN.md` F12/D2) deferred the enum because of the one-way migration. The owner is now closing the gap; the migration cost is one extra additive migration in the same maintenance window as gap #3.

**Fallback if the owner rejects any schema change:** use `AuditAction.CONFIG`, `targetType: "AuditLog"`, and special-case the UI label by target type. This avoids a migration but permanently overloads `CONFIG`; not recommended.

### 1.3 Proposed changes

#### A. Schema + migration

- `server/prisma/schema.prisma:862` — add `VIEW` and `EXPORT` to `enum AuditAction`.
- New migration folder: `server/prisma/migrations/20261205120000_add_audit_view_export_actions/migration.sql`.

```sql
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'VIEW';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'EXPORT';
```

Do not use the values in the same migration. The code deploy is separate, so there is no “new enum value used in the same transaction” problem. The rehearsal in §3 proves this on PostgreSQL 18 before the live apply.

#### B. `createAuditLog` needs a silent mode

`server/src/lib/audit.ts:9-28` currently always broadcasts to the audit SSE clients (`:89-120`). A view row logged before `res.json` would be broadcast before the client’s fetch resolves; `fetchLogs` replaces the table (`src/pages/admin/AuditLogs.tsx:166-190`), so the live row would flash and disappear.

Add an optional final argument:

```ts
interface AuditLogOptions {
  /** Default true. Set false for meta events that must not race the page fetch. */
  broadcast?: boolean;
}
```

Skip the `broadcastLog(...)` block when `options?.broadcast === false`. Existing call sites are unchanged. `VIEW` uses `{ broadcast: false }`; `EXPORT` keeps the default broadcast (an export is security-relevant and does not race the table).

#### C. Log the view on `/logs` only

Do **not** log `/facets` in this phase. The page loads `/logs` and `/facets` together; logging both would either double-count or require a second throttle key. The page-open event is the `/logs` read. Document this as an accepted limitation.

In `server/src/routes/admin-sub/audit.ts`, build the response payload first, then log, then `res.json(payload)`. The current handler builds the payload inline inside `res.json`; extracting it keeps the view row out of the current response while making the write deterministic. After the log query has succeeded and before `res.json`:

```ts
const page = Math.floor(offset / limit) + 1;
if (
  req.user &&
  shouldLogCondition(`audit-view:${req.user.id}`, AUDIT_VIEW_THROTTLE_MS)
) {
  await createAuditLog(
    AuditAction.VIEW,
    req.user,
    "Audit Log",
    "AuditLog",
    `Viewed audit logs (page ${page}, ${limit} events per page)`,
    req.ip,
    AuditSeverity.INFO,
    undefined,
    { page, limit },
    "success",
    { broadcast: false },
  );
}
```

- `AUDIT_VIEW_THROTTLE_MS = 5 * 60 * 1000`.
- The throttle reuses `shouldLogCondition` from `server/src/lib/auditThrottle.ts`. It is in-memory; a restart resets it (one row per restart is acceptable, same as the existing sync-warning throttle).
- Do not put the raw search string in `details` or `metadata`; search text can contain student data. Page + page size is enough.
- Invalid queries (`action=bogus`, negative offset) are rejected by `validate(auditLogQuerySchema)` before the handler, so they do not create rows.

#### D. Log the export on `/logs/export`

After `rows` is computed and before the CSV is sent:

```ts
if (req.user) {
  await createAuditLog(
    AuditAction.EXPORT,
    req.user,
    "Audit Log Export",
    "AuditLog",
    `Exported ${rows.length} audit event(s) to CSV${truncated ? " (truncated to 5,000)" : ""}`,
    req.ip,
    AuditSeverity.WARNING,
    undefined,
    { exported: rows.length, truncated },
    "success",
  );
}
```

- The export query runs before this write, so the export row is not inside its own CSV. The next unfiltered export includes it.
- `EXPORT` uses `WARNING` because it is data egress. `VIEW` uses `INFO`. If the owner prefers all `INFO`, change one constant; do not mix severity and outcome.
- The export route is already capped at 5,000 rows and sets `X-Audit-Export-Count` / `X-Audit-Export-Truncated`; the audit row reuses the same `rows.length` and `truncated` values.

#### E. Query contract and category

- `server/src/schemas/audit.ts:16-19` — add `"VIEW"` and `"EXPORT"` to `actionSchema`.
- `server/src/lib/auditQuery.ts:90-105` — add `contains("audit")` to the `system` category filter. This puts `targetType: "AuditLog"` under “System settings”.
- `src/pages/admin/components/auditHelpers.tsx:146-162` — add `type.includes("audit")` to the client-side `resolveAuditCategory` so the badge matches the server filter. There are currently 0 existing target types containing “audit”, so no historical row moves category.
- Do not add a new category. Adding one would change the facet count from the verified 8 categories and add UI surface for one target type.
- The `/logs` response `counts` object only maps `CREATE`/`UPDATE`/`DELETE`/`LOGIN`/`LOGOUT`; new actions are intentionally not added to the existing KPI cards. They are visible through the action filter and the rows themselves. Adding a “Views/Exports” KPI would be a separate UI change.
- The existing audit retention cleanup deletes by age, not by action; `VIEW`/`EXPORT` rows follow the same retention policy. No special handling is needed.

#### F. UI

- `src/lib/api.ts:2341-2343` — add `"view" | "export"` to `AdminAuditLog["action"]`.
- `src/pages/admin/components/auditHelpers.tsx:26-42` — add labels and icons:
  - `view`: “Viewed”, `Eye`
  - `export`: “Exported”, `Download`
- `src/pages/admin/components/AuditFilterBar.tsx:77-85` — add `{ value: "view", label: "Viewed" }` and `{ value: "export", label: "Exported" }`.
- `src/pages/admin/Dashboard.tsx:59-82` — add the two icon and past-tense entries. The `ACTION_PAST_TENSE` record is typed by `AdminAuditLog["action"]`, so TypeScript will fail if this is missed. `getActionIcon` has no default; add cases so an export row is never icon-less.
- `src/pages/admin/components/AuditLogDetailDialog.tsx` — no change; it already reads `actionLabels`.
- `src/pages/admin/AuditLogs.tsx` — no change to the table logic; the badge uses `actionLabels`/`actionIcons`. The page’s live counter will show the export row live; the view row is silent.

#### G. Dashboard noise

Exclude only audit views from the dashboard’s recent feed:

```ts
const recentLogs = await prisma.auditLog.findMany({
  where: { NOT: { action: AuditAction.VIEW, targetType: "AuditLog" } },
  take: 10,
  orderBy: { createdAt: "desc" },
});
```

This keeps exports visible on the dashboard (security-relevant) while preventing “viewed the audit log” from occupying the top 10. The audit page still shows both. If the owner prefers to hide both, use `where: { targetType: { not: "AuditLog" } }` instead.

### 1.4 Tests and cleanup

- **Test DB first:** apply the two enum values to the `*_test*` DB before running tests. `createAuditLog` swallows DB errors, so a missing enum value would look like “no row was written”, not a crash. Use `psql` with the two `ALTER TYPE … ADD VALUE IF NOT EXISTS` statements, or `prisma db push` on the test DB only.
- **`server/src/__tests__/audit-routes.test.ts`:**
  - Call `resetAuditThrottle()` in `beforeAll`/`afterAll`.
  - Assert that the first successful `/logs` call creates exactly one `VIEW` row for the test user, with `targetType: "AuditLog"`, `target: "Audit Log"`, `severity: INFO`, and no raw search text in `details`/`metadata`.
  - Assert that a second `/logs` call inside the throttle window does not create a second row.
  - Assert that `/logs/export?search=SUFFIX` creates one `EXPORT` row with `metadata.exported` equal to the fixture row count and `severity: WARNING`.
  - Assert that `category=system&search=Audit Log` includes the view row and `category=other&search=Audit Log` does not.
  - **Cleanup fix:** before deleting the test user, run `await prisma.auditLog.deleteMany({ where: { userId } })` (or at least `{ targetType: "AuditLog", userId }`). Without this, the `User` delete fails on the FK.
- **`server/src/__tests__/audit-facets.test.ts`:** do not log `/facets`; no change needed. If the owner later wants facet views logged, compute the facets first, log after, use the same throttle key, and update this test’s exact-total assertion and cleanup.
- **`e2e/audit-logs.spec.ts`:** the existing assertions do not depend on an exact global total. Add a manual or new e2e check that the “Viewed” filter exists and that a view row appears after a refresh. Do not add an assertion that counts all rows; the login/view rows are intentionally dynamic.
- **Regression check:** after the first view/export, the existing action counts (720/332/30/1) must be unchanged and the new rows must be the only additions. No role-named or numeric-action rows.

### 1.5 Gates

1. Enum values exist in the live DB and the test DB.
2. `pnpm prisma:generate` ran; `pnpm run build` passes (the `AdminAuditLog` union forces the UI map updates).
3. First `/logs` call → exactly one `VIEW` row; second call within 5 min → still one.
4. `/logs/export` → one `EXPORT` row; CSV content is unchanged except that it does not yet contain its own export row.
5. `category=system` includes the audit rows; `category=other` does not.
6. Audit page shows “Viewed”/“Exported” badges, labels, and filter options; no raw lower-case action text.
7. Dashboard recent feed does not fill with audit views; export rows are still allowed.
8. Full backend suite: same 2 pre-existing `atlas-c3-filters.test.ts` failures, all new tests pass.

### 1.6 Rollback

- Code rollback is a normal revert. The enum values can stay; removing enum values is not necessary and PostgreSQL cannot drop a single enum value safely. Leaving unused `VIEW`/`EXPORT` values is harmless.
- If the owner chooses the `CONFIG` fallback instead, no enum migration is needed and the rollback is just the code revert.

---

## 2. Gap #2 — `X-Forwarded-For` is trusted from any peer

### 2.1 What is true today

- `server/src/index.ts:59` sets `app.set("trust proxy", 1)`. A numeric trust setting trusts the immediate peer as a proxy, so `req.ip` is taken from `X-Forwarded-For` even for a direct client.
- `server/src/lib/requestContext.ts:136-141` goes further and reads the **first** `X-Forwarded-For` hop directly, before `req.ip`. A direct client can send `X-Forwarded-For: 1.2.3.4` and the audit row records `1.2.3.4`.
- Many routes pass `req.ip` explicitly to `createAuditLog` (for example `server/src/routes/admin-sub/grading.ts`, `registrar/*`, `auth.ts`, `sso.ts`); fixing only `requestContext` would leave those routes spoofable. The trust setting must be fixed globally.
- `server/src/middleware/rateLimiter.ts:40,50` and `server/src/routes/auth.ts:43` key rate limits on `req.ip`. The same spoofing can rotate rate-limit keys.

### 2.2 Confirmed topology

- Funnel: `https://laptop-pfvh73qk.buru-degree.ts.net` → `http://127.0.0.1:5003`. The direct peer is loopback.
- Vite dev proxy: `localhost:5173` → `http://localhost:5003`. The direct peer is loopback; the config does not set `xfwd: true`.
- The server listens on `::` (all interfaces). A direct client that the Windows firewall permits has a non-loopback peer (`100.x`, `192.168.x`, `10.x`, or public); a client that the firewall blocks cannot exploit the header. Confirm reachability before using the direct-peer live gate.
- Therefore the correct trust set is **loopback only**: Funnel and Vite are trusted; direct clients are not.

### 2.3 Proposed changes

1. New `server/src/config/proxy.ts`:

```ts
/**
 * Funnel and the Vite dev proxy both connect from loopback. Direct LAN and
 * Tailscale clients do not. Express walks X-Forwarded-For from right to left
 * and returns the first untrusted address, so a client-supplied left-hand hop
 * is ignored.
 */
export const TRUST_PROXY = "loopback" as const;
```

2. `server/src/index.ts:58-59`:

```ts
import { TRUST_PROXY } from "./config/proxy";
app.set("trust proxy", TRUST_PROXY);
```

3. `server/src/lib/requestContext.ts:136-141`:

```ts
const ip = normalizeIp(req.ip || req.socket?.remoteAddress);
```

Remove the raw `x-forwarded-for` read entirely. Express has already resolved the trusted-proxy chain into `req.ip`; reading the raw header here reintroduces the bug even if the trust setting is correct. Keep `normalizeIp` as-is (it still unwraps IPv4-mapped IPv6 and handles a comma list for callers that pass one).

4. No changes to `auditContextMiddleware`, `createAuditLog`, or the explicit `req.ip` call sites. They inherit the corrected `req.ip`. That is the point of fixing the trust setting globally instead of patching one helper.

### 2.4 Tests

- **`server/src/__tests__/requestContext.test.ts`:** add `buildAuditContext` cases:
  - `req.ip = "203.0.113.50"`, raw XFF `"1.2.3.4"`, socket `"203.0.113.50"` → `ipAddress = "203.0.113.50"`, network `"Public Internet"`. This proves the raw header is ignored.
  - `req.ip = undefined`, socket `"::ffff:192.168.1.5"` → `"192.168.1.5"`, `"School LAN"`.
  - `req.ip = "100.64.0.9"` → `"Tailscale"`.
  - Keep the `normalizeIp` tests unchanged.
- **`server/src/__tests__/audit-enrichment.test.ts`:** change `fakeReq` to set both `req.ip` and `req.socket.remoteAddress`:
  - Funnel simulation: `ip: "100.64.0.9"`, socket `"127.0.0.1"`, XFF `"1.2.3.4, 100.64.0.9"` → row IP `100.64.0.9`, network `Tailscale`.
  - Direct-client forgery: `ip: "203.0.113.50"`, socket `"203.0.113.50"`, XFF `"1.2.3.4"` → row IP `203.0.113.50`, not `1.2.3.4`.
- **New `trust-proxy` test** (can live in `requestContext.test.ts`): build a tiny Express app, `app.set("trust proxy", TRUST_PROXY)`, return `req.ip`/`req.ips`, and send `X-Forwarded-For: "198.51.100.99, 203.0.113.7"` from supertest’s loopback socket. Expect `req.ip = "203.0.113.7"` (the rightmost untrusted hop), not the spoofed leftmost value. This guards the exact Express setting. Use the shared `TRUST_PROXY` constant so the test cannot drift from `index.ts`.
- **Do not** add a test that relies on a non-loopback socket; supertest always connects from loopback. The direct-peer case is covered by the `buildAuditContext` unit test (it receives the already-resolved `req.ip`) and by the live gate below.

### 2.5 Live gate

1. **Funnel path:** from a phone or another machine, log in through `https://laptop-pfvh73qk.buru-degree.ts.net`. Confirm the new `LOGIN` audit row’s `ipAddress` is the client’s public/Tailscale address, not `127.0.0.1`. This proves Funnel’s XFF still resolves.
2. **Direct forged path:** first confirm the Windows firewall permits a direct connection to `:5003` from a second device. If it does, call `http://100.93.66.120:5003` with `X-Forwarded-For: 203.0.113.99` on an audited request (for example a login with a temporary test user) and confirm the row records the device’s real `100.x`/LAN address, not `203.0.113.99`. Delete the test row/user afterward. If the firewall blocks direct access, record that fact: the spoof path is not reachable from that network, and the unit test remains the gate.
3. **Rate limiter:** confirm the login rate limiter still returns `429` after repeated failures from the same real client; a forged XFF must no longer reset the bucket.

Use a dedicated test user and delete its audit rows before deleting the user, or you will hit the same FK trap as gap #1.

### 2.6 Rollback and risks

- Rollback: revert the three code changes; no DB change. `trust proxy 1` can be restored if a new proxy is discovered, but that re-opens the spoof.
- If a new reverse proxy is added later, add its peer range to the trust setting deliberately; do not go back to a numeric hop count.
- Dev-side audit rows will show `127.0.0.1` / “Localhost” through the Vite proxy because Vite does not send XFF. That is correct for a local proxy; it is not a regression.
- Direct `:5003` clients will now show their real socket IP. That is the fix.
- `req.protocol`/`req.hostname` also become safer: direct clients can no longer spoof `X-Forwarded-Proto`/`Host`. No current code depends on the old behavior; SSO/CORS URLs come from env, not `req.hostname`.

---

## 3. Gap #3 — the ATLAS schedule-feed migration is pending

### 3.1 What is true today

- `server/prisma/migrations/20261203090000_add_atlas_schedule_feed_cursor/migration.sql` exists and creates `"AtlasScheduleFeedCursor"` plus its unique index. It is additive; it does not touch schedules, grades, or locks.
- The live DB does not have the table, and `_prisma_migrations` has no row for it.
- The feed is inert because `SMART_SCHEDULE_FEED_SECRET` is unset. The poller returns before `loadCursorRow` (`server/src/lib/atlasScheduleFeed.ts:477-485`), so there is no runtime failure today.
- If someone sets the secret without the table, `loadCursorRow` (`:169-185`) throws on the missing table; the poller catches, logs a throttled warning, and keeps polling. It will not crash the server, but the feed will never work.
- `server/.env.example` documents ATLAS connection vars but not `SMART_SCHEDULE_FEED_SECRET` or `SMART_SCHEDULE_FEED_POLL_MS`.

### 3.2 Preflight and backup (required)

1. Confirm the target DB and size: `smart_db`, 115 MB, PG 18.3. Do not print `DATABASE_URL` in logs or chat.
2. Take a custom-format backup:

```powershell
cd server
pnpm db:backup
```

`server/scripts/backup.ts` finds `pg_dump` even when it is not on PATH. It writes `server/backups/smart_db_<timestamp>.dump` and prints the restore command. `server/backups/` is gitignored because it contains student data.

3. Verify the backup is readable and contains the expected tables:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" --list "backups\smart_db_<timestamp>.dump" |
  Select-String 'TABLE public "AuditLog"|TABLE public "_prisma_migrations"'
```

Do not proceed if the dump is zero bytes, the list fails, or the expected tables are absent.

### 3.3 Scratch-DB rehearsal (required)

The point of this step is to prove the migration and the Prisma history behavior on a copy, not on `smart_db`.

1. Create a scratch DB (current user is superuser/createdb):

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" "$env:DATABASE_URL" -c 'CREATE DATABASE smart_restore_check_20261205'
```

2. Build the scratch connection URL by replacing only the database name; keep the host/port/credentials/query string. Do not echo it.
3. Restore:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" --no-owner --no-privileges `
  --dbname "$scratchUrl" "backups\smart_db_<timestamp>.dump"
```

4. Point `DATABASE_URL` at the scratch DB for the rehearsal and apply:

```powershell
$env:DATABASE_URL = $scratchUrl
cd server
pnpm exec prisma migrate deploy
```

5. Verify on scratch:

```sql
SELECT to_regclass('public."AtlasScheduleFeedCursor"');
SELECT count(*) FROM "AtlasScheduleFeedCursor";
SELECT finished_at FROM _prisma_migrations
 WHERE migration_name = '20261203090000_add_atlas_schedule_feed_cursor';
```

Expected: the table name, `0` rows, and a non-null `finished_at`.

6. Drop the scratch DB and restore `DATABASE_URL` to the live value:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" $liveUrl -c 'DROP DATABASE smart_restore_check_20261205'
```

If `migrate deploy` refuses because of the squashed history, use the fallback in §3.5. Do not run `migrate dev` or `migrate reset`.

### 3.4 Live apply

1. Take a fresh backup immediately before the live apply (the rehearsal backup is pre-rehearsal; a second dump is cheap at 115 MB).
2. Apply:

```powershell
cd server
pnpm exec prisma migrate deploy
```

Expected output: one migration applied, `20261203090000_add_atlas_schedule_feed_cursor`, and a successful finish. The command prints the datasource; confirm it is `smart_db`, not the scratch DB.
3. No server restart is required for the table to work because the Prisma client already has the model from the existing schema. Restarting is still safe; the feed remains disabled without the secret.

### 3.5 Fallback if deploy refuses

Prisma documents that `migrate deploy` ignores applied migrations that are missing locally, so a refusal is not expected. If it happens:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\psql.exe" "$env:DATABASE_URL" `
  -f "prisma\migrations\20261203090000_add_atlas_schedule_feed_cursor\migration.sql"
pnpm exec prisma migrate resolve --applied 20261203090000_add_atlas_schedule_feed_cursor
```

Only use this after verifying the table and unique index exist. `migrate resolve --applied` does not run SQL; it records that the manual SQL matched the migration.

### 3.6 Documentation

Add to `server/.env.example` under the ATLAS section (do not touch `server/.env`):

```dotenv
# ATLAS signed schedule-event feed (leave unset to keep the 5-minute sync as the source of truth)
SMART_SCHEDULE_FEED_SECRET=
SMART_SCHEDULE_FEED_POLL_MS=60000
```

### 3.7 Gates

- `to_regclass('public."AtlasScheduleFeedCursor"')` returns the table name.
- `SELECT count(*) FROM "AtlasScheduleFeedCursor"` is `0`.
- The `_prisma_migrations` row has a non-null `finished_at` and no `rolled_back_at`.
- `prisma migrate status` still exits `1` because of the old squashed history; **do not** treat that as a failure. Verify the migration row directly.
- `/api/health` returns `200`.
- `pm2 logs server --lines 50` shows the existing `[ScheduleFeed] disabled — SMART_SCHEDULE_FEED_SECRET is not set` line after restart, and no table-missing errors.
- `SMART_SCHEDULE_FEED_SECRET` is still unset. Do not enable the feed as part of this gap.

### 3.8 Rollback

- Preferred: restore the pre-apply backup.
- If the feed was never enabled and the table is empty: `DROP TABLE "AtlasScheduleFeedCursor";` and delete the migration row only if the migration will be re-applied later. If the feed was enabled, export/record the cursor first; dropping the table loses the cursor and forces a resync.
- The migration is additive, so a code rollback does not require a DB rollback.

---

## 4. Gap #4 — the server still accepts `?token=` on every route

### 4.1 What is true today

- `server/src/middleware/auth.ts:26-28` checks header → `req.query.token` → cookie.
- All three SSE routes use this middleware. The client no longer appends `?token=`, but an old cached PWA bundle may still do so.
- Cookies are same-origin and `EventSource` sends same-origin cookies automatically. The production origin is the Funnel HTTPS URL; the dev origin is the Vite proxy, both same-origin to `/api`.
- `secure: true` in production means a direct `http://100.x:5003` client will not store/send the access cookie. That is the main reason to keep a scoped fallback for now.
- No repo code or docs use `?token=` on a non-SSE route. External integrations use `x-api-key` / service auth (`serviceAuth`, `aimsServiceAuth`). The owner should still confirm that no external consumer relies on the query token on a non-SSE route; if one exists, migrate it to header/cookie/service auth before removing the global fallback.

### 4.2 Proposed changes

1. Refactor `server/src/middleware/auth.ts` into a shared implementation with an explicit flag:

```ts
function authenticate(req, res, next, allowQueryToken: boolean) { ... }

export const authenticateToken = (req, res, next) =>
  authenticate(req, res, next, false);

export const authenticateSseToken = (req, res, next) =>
  authenticate(req, res, next, true);
```

Header and cookie remain accepted by both. `?token=` is accepted only by `authenticateSseToken`.
2. Update exactly three routes:
   - `server/src/routes/admin-sub/audit.ts:224` `/logs/stream` → `authenticateSseToken`
   - `server/src/routes/admin-sub/system.ts:1258` `/settings/stream` → `authenticateSseToken`
   - `server/src/routes/integration.ts:58` `/sync/stream` → `authenticateSseToken`
3. Optional but recommended: when the SSE middleware falls back to the query token, log a throttled warning with the path and user id — never the token. Use `shouldLogCondition` with a 1-hour key. This tells you when it is safe to remove the fallback.
4. Do not change token lifetime, cookie options, CSRF, or the client hooks in this phase. The client already uses cookies.

### 4.3 Tests

- New `server/src/__tests__/auth-token-source.test.ts` with a real active user in the test DB:
  - Tiny Express app with `/header` using `authenticateToken` and `/sse` using `authenticateSseToken`, both returning `{ ok: true, user: req.user.id }`.
  - `GET /header?token=<valid>` → `401`.
  - `GET /sse?token=<valid>` → `200`.
  - `GET /header` + `Authorization: Bearer <valid>` → `200`.
  - `GET /sse` + `Authorization: Bearer <valid>` → `200`.
  - `GET /header` + `Cookie: accessToken=<valid>` → `200`.
  - `GET /sse` + `Cookie: accessToken=<valid>` → `200`.
  - Invalid/expired token → `403` in both.
  - Delete the test user in `afterAll`.
- Add one real-route assertion in `server/src/__tests__/audit-routes.test.ts`: `GET /admin/logs?token=<valid>` without an `Authorization` header → `401`. This proves the actual admin route no longer accepts the query token.
- Do not mount the real `/logs/stream` in supertest without an abort; it is an infinite SSE response. The custom middleware route is sufficient for the source-selection contract.

### 4.4 Gates

- `rg "req\.query\.token" server/src` returns only `authenticateSseToken`.
- `rg "token=" src` returns no stream URL (the CSRF cookie code is unrelated).
- Playwright network capture contains no `/stream?token=`.
- Open the audit page in one tab, perform an admin login in another; the new row arrives live via cookie.
- `GET /api/admin/logs?token=<valid>` → `401`; `GET /api/admin/logs/stream?token=<valid>` still opens a `text/event-stream` response for a stale client.
- Header and cookie auth still work on all three streams.

### 4.5 Rollback and deprecation

- Rollback: revert the middleware split and the three route imports; no DB change.
- Keep the scoped SSE fallback for at least one release. Remove it only after the throttled query-token warning has been quiet for a full release and the network gate stays clean.
- Do not remove cookie auth or change `SameSite`/`secure` in this phase.

---

## 5. Connected-code checklist

This is the “strictly check each connected code” list. It is intentionally broader than the changed lines.

### Gap #1

| Area | Files | Why it matters | Check |
|---|---|---|---|
| Enum + client types | `server/prisma/schema.prisma:862`, `src/lib/api.ts:2341` | Prisma client and UI union must know `VIEW`/`EXPORT`. | `prisma generate`; `tsc` fails if the UI still has the old union in a `Record`. |
| Migration | new `server/prisma/migrations/...` | Additive enum values; no table rewrite. | Scratch rehearsal, then live `migrate deploy`. |
| Audit write | `server/src/lib/audit.ts:9-120` | Silent mode prevents the view row from racing `fetchLogs`. | Unit/route test for `broadcast: false`. |
| Audit routes | `server/src/routes/admin-sub/audit.ts:15-280` | The three reads/exports are the gap. | View/export rows; facets deliberately not logged. |
| Query schema | `server/src/schemas/audit.ts:16-19` | `action=view/export` must validate. | Route test `action=view`/`export` → 200. |
| Category | `server/src/lib/auditQuery.ts:90-105`, `auditHelpers.tsx:146-162` | `AuditLog` must be filterable and badge consistently. | `category=system` includes, `category=other` excludes. |
| UI | `auditHelpers.tsx:26-42`, `AuditFilterBar.tsx:77-85`, `Dashboard.tsx:59-82`, `AuditLogs.tsx:341-374` | Labels/icons/filters must not show raw lower-case actions. | Manual + build. |
| Staff/detail UI | `AuditStaffActivity.tsx`, `AuditLogDetailDialog.tsx` | Totals and labels must render the new actions without hardcoded types. | No action-specific logic found; manual + build. |
| Dashboard | `server/src/routes/admin-sub/dashboard.ts:91-94` | Prevent the recent feed from filling with audit views. | Query excludes `VIEW` + `AuditLog`, keeps `EXPORT`. |
| Tests | `audit-routes.test.ts:129-132`, `audit-facets.test.ts:93` | FK cleanup and exact staff count are real regression traps. | Add `deleteMany({ userId })`; do not log facets. |
| E2E | `e2e/audit-logs.spec.ts` | Page must still paginate/filter; extra view row must not break assertions. | Existing 3/3 plus manual filter check. |

### Gap #2

| Area | Files | Why it matters | Check |
|---|---|---|---|
| Trust setting | `server/src/index.ts:58-59`, new `config/proxy.ts` | A numeric hop count trusts any direct peer. | `trust proxy = "loopback"`. |
| Context builder | `server/src/lib/requestContext.ts:136-141` | Raw XFF is spoofable even if `req.ip` is fixed. | Use `req.ip`/socket only. |
| Explicit IP callers | `admin-sub/*`, `grades-sub/*`, `registrar/*`, `auth.ts`, `sso.ts` | They pass `req.ip` directly; the global setting must be correct. | Unit + live gate; no per-route edits. |
| Rate limiters | `middleware/rateLimiter.ts:40,50`, `routes/auth.ts:43` | Same spoof could rotate rate-limit keys. | Repeated failures → `429`. |
| Tests | `requestContext.test.ts`, `audit-enrichment.test.ts` | Old tests encode the first-XFF-hop behavior. | Update fake req; add forgery case. |
| Topology | `vite.config.ts`, `tailscale funnel status`, port 5003 | Confirms loopback is the only trusted peer. | Document in the plan/runbook. |

### Gap #3

| Area | Files | Why it matters | Check |
|---|---|---|---|
| Schema/model | `server/prisma/schema.prisma:1052` | The client already knows the model. | `prisma generate` is already current. |
| Migration | `server/prisma/migrations/20261203090000.../migration.sql` | Additive table + unique index. | Scratch rehearsal, then live. |
| Poller | `server/src/lib/atlasScheduleFeed.ts:87-99,169-185,477-504` | Missing table only fails when the secret is set. | Keep secret unset; verify `disabled` log. |
| Startup | `server/src/index.ts:43,310,347` | Starts/stops the poller. | Restart and check logs. |
| Env docs | `server/.env.example` (ATLAS section) | Operators need the secret/poll keys documented. | Add commented keys only. |
| Backup | `server/scripts/backup.ts` | Finds `pg_dump` even off PATH. | Non-zero dump + `pg_restore --list`. |
| Tests | `atlas-schedule-feed.test.ts` | Pure contract tests; no DB dependency. | Still pass; no secret set. |

### Gap #4

| Area | Files | Why it matters | Check |
|---|---|---|---|
| Middleware | `server/src/middleware/auth.ts:18-59` | The query fallback is global today. | Split into `authenticateToken` / `authenticateSseToken`. |
| SSE routes | `audit.ts:224`, `system.ts:1258`, `integration.ts:58` | These are the only routes that need the fallback. | Import the SSE variant. |
| Clients | `AuditLogs.tsx:231`, `ThemeContext.tsx:324`, `SystemSettings.tsx:101` | EventSource must authenticate by cookie. | No `token=` in URLs; live row test. |
| Sync hook | `src/hooks/useSyncStream.ts` | Uses fetch + Bearer, not EventSource. | Unchanged; still works. |
| Cookies | `server/src/lib/tokens.ts:80-86`, `index.ts:69-73` | Same-origin cookie auth is the replacement. | Header/cookie tests. |
| Tests/e2e | new `auth-token-source.test.ts`, `audit-logs.spec.ts` | Prove the source boundary and live stream. | Non-stream 401; stream 200; live row. |

---

## 6. Recommended execution order

| Phase | Gap | DB change? | Why this order | Rollback |
|---|---|---|---|---|
| 0 | Baseline | No | Clean tree, `pnpm prisma:generate`, build, test baseline, backup if any DB phase is next. | n/a |
| 1 | G2 XFF trust | No | Smallest code-only fix; corrects every audit IP and rate-limit key at once. | Revert code. |
| 2 | G4 query-token scope | No | Small middleware split; keeps stale SSE clients working. | Revert code. |
| 3 | G3 ATLAS migration | Yes | Backup + scratch rehearsal + live apply; feed stays off. | Restore backup. |
| 4 | G1 audit-of-audit | Yes | Enum migration + route/UI logging; depends on the backup discipline from phase 3. | Revert code; enum values may remain. |
| 5 | Verification | No | Full suite, e2e, live gates, docs update. | n/a |

**If the presentation is the constraint:** do G2 + G1 first (they directly improve audit credibility), then G4; G3 can wait because the feed is inert. Do not apply G1’s enum migration without the backup/rehearsal from §3.

**Commit shape:** one branch, four commits (`fix: use resolved client IP`, `fix: scope query token to SSE`, `chore: apply ATLAS feed cursor migration`, `feat: audit log views and exports`). Each commit is independently revertible. DB rollback is separate from git rollback; document it in the merge commit.

---

## 7. Regression gates (run all before merge)

### 7.1 Static/build

```powershell
pnpm install
cd server; pnpm install; pnpm prisma:generate
cd ..
pnpm run typecheck
pnpm run build
pnpm run lint
cd server; pnpm run build
```

The server build must pass with the new enum values and the UI union. `server/tsconfig.json` already disables declaration emit (previous TS2883 fix); do not re-enable it as part of this work.

### 7.2 Backend tests

The suite refuses to run against `smart_db`. Set the test DB URL first and apply the enum values to that DB:

```powershell
$env:DATABASE_URL = "postgresql://.../smart_test_db"
# apply VIEW/EXPORT to the test DB once (psql or prisma db push)
cd server
pnpm test
```

Expected: the same 2 pre-existing `atlas-c3-filters.test.ts` failures as the baseline, all new tests pass, no new skipped tests. If the test DB is missing the enum, the new view/export tests will fail with “no row” because `createAuditLog` swallows the DB error; fix the test DB, do not weaken the assertion.

### 7.3 E2E

```powershell
pnpm exec playwright test e2e/audit-logs.spec.ts e2e/sync-partial.spec.ts
```

Expected: 3/3. Inspect the network log for `/stream?token=`; there must be none. The audit page may show one new “Viewed” row; that is expected.

### 7.4 Live gates

- **G1:** one view row per 5 minutes per admin; one export row per export; `category=system` includes both; dashboard recent feed excludes views but allows exports; CSV unchanged except for the absence of its own export row.
- **G2:** Funnel login records the client IP; direct `:5003` login with a forged XFF records the real peer; repeated failures still rate-limit.
- **G3:** table exists, zero rows, migration row finished; `/api/health` 200; no feed errors; secret still unset.
- **G4:** non-stream `?token=` 401; stream `?token=` 200; header/cookie 200; live audit row via cookie; no token in Playwright URLs.
- **Global:** no new pm2 errors; existing action counts unchanged except for the intentional `VIEW`/`EXPORT` additions.

---

## 8. Open decisions (owner input)

> **Resolved:** D1–D7 were approved as recommended and implemented. D1 = `VIEW`/`EXPORT` enum; D2 = 5-minute view throttle; D3 = `WARNING` export; D4 = exclude audit views only; D5 = backup + scratch restore approved; D6 = keep the SSE query fallback for one release; D7 = treat direct peers as untrusted (no additional proxy found). See the closure section in `docs/AUDIT_REMEDIATION_PROGRESS.md`.

| ID | Decision | Recommended | Impact if different |
|---|---|---|---|
| D1 | Add `VIEW`/`EXPORT` enum (recommended) or use `CONFIG` + `AuditLog` target? | Enum | Fallback avoids a migration but mislabels the action and overloads `CONFIG`. |
| D2 | View throttle TTL? | 5 minutes | Shorter = more rows/noise; longer = fewer records of repeat access. |
| D3 | Export severity? | `WARNING` | `INFO` is quieter but understates data egress. |
| D4 | Dashboard recent feed: exclude audit views only, or all audit rows? | Exclude views only | Excluding all hides exports from the dashboard. |
| D5 | Is a backup + scratch-restore maintenance window approved? | Yes | Without it, do not apply G1’s or G3’s migrations. |
| D6 | Keep SSE query-token fallback for one release? | Yes | Removing it now can break stale PWA bundles and direct-HTTP clients. |
| D7 | Any non-Funnel/non-Vite proxy or client that must reach `:5003`? | Treat direct peers as untrusted | If a real proxy exists, add its peer range to the trust setting before deploying G2. |

---

## 9. Evidence commands used for this plan

These are read-only checks; they are recorded so the next pass can reproduce the facts.

```powershell
# Live enum + DB facts (script under %TEMP%\opencode)
node pg-gap-facts.js
# → smart_db, 115 MB, postgres superuser; enum CREATE/UPDATE/DELETE/LOGIN/LOGOUT/CONFIG;
#   VIEW/EXPORT = 0; targetType containing "audit" = 0; Atlas table migration applied = 0

# Migration status
cd server; pnpm exec prisma migrate status
# → 7 local migrations; last common 20261202030000; pending 20261203090000;
#   legacy DB names listed; exit code 1 is expected

# Topology
tailscale funnel status
# → https://laptop-pfvh73qk.buru-degree.ts.net (Funnel on) |-- / proxy http://127.0.0.1:5003
Get-NetTCPConnection -State Listen -LocalPort 5003,443,5173
# → 5003 on ::; 443 owned by tailscaled

# Binary availability (not on PATH)
Get-ChildItem 'C:\Program Files\PostgreSQL\18\bin' |
  Where-Object { $_.Name -in @('pg_dump.exe','pg_restore.exe','psql.exe','createdb.exe','dropdb.exe') }

# Client token search
Get-ChildItem src -Recurse -Include *.ts,*.tsx | Select-String -Pattern 'token='
# → no stream `?token=`; only the CSRF cookie code

# SSE route search
Get-ChildItem server/src -Recurse -Include *.ts | Select-String -Pattern 'text/event-stream'
# → audit.ts:225, system.ts:1259, integration.ts:59
```

---

## 10. Definition of done

- All four gaps are either fixed or explicitly re-accepted with an owner-signed reason.
- G1: a view and an export produce rows with the correct actor, IP, target, severity, and metadata; the audit page can filter them; the dashboard is not flooded.
- G2: a forged XFF from a direct peer no longer changes the audit IP or the rate-limit key; Funnel still records the real client.
- G3: the table exists, the migration row is recorded, the feed is still off, and the backup is restorable.
- G4: `?token=` works only on `/stream` routes; the client never sends it; header/cookie auth still works; the fallback is documented for one release.
- The build, lint, backend suite, and 3/3 Playwright gate pass with only the known pre-existing failures.
- `docs/AUDIT_REMEDIATION_PROGRESS.md` is updated with the closure evidence and any remaining accepted gaps.
