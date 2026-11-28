# EnrollPro → SMART Rollover Webhook Contract

**Status:** agreed (v1) — implemented on both sides
**Owner:** SMART
**Audience:** EnrollPro integration team
**EnrollPro implementation:** `ENROLLPRO-TO-SMART-ROLLOVER-WEBHOOK.md` (durable outbox + worker, 2026-11-28)
**Related:** `server/src/routes/integration-sub/rolloverWebhook.ts`, `docs/ENROLLPRO_REMEDIAL_CONTRACT.md`

## Purpose

When a school-year rollover is committed in EnrollPro, EnrollPro notifies SMART so SMART can run the same unified sync as **Admin → System Settings → Sync All** without an admin clicking anything. The result is that SMART switches to the new active year and refreshes sections, learners, teaching loads and branding immediately after the rollover.

SMART keeps its existing 5-minute scheduler as a fallback; the webhook only makes the update immediate.

## Endpoint

```
POST {SMART_BASE_URL}/api/integration/rollover-webhook
Content-Type: application/json
X-EnrollPro-API-Key: <shared secret>
```

- `SMART_BASE_URL` is the SMART backend origin (for example `https://smart.school.example`).
- The shared secret is the value of SMART's `ENROLLPRO_API_KEY` environment variable — the same key EnrollPro already sends on `sync-grades` callbacks. EnrollPro ops must obtain it out-of-band; never commit it.
- SMART fails closed: if the key is not configured server-side, every request receives `401`.
- CSRF middleware exempts this path because it contains `-webhook`; the API key is the authentication mechanism.

## Payload

| Field | Type | Required | Notes |
|---|---|---|---|
| `toYear` | string | **yes** | Incoming school year label, e.g. `"2027-2028"`. Must match EnrollPro's live active year. Normalization ignores case, whitespace and a leading `SY`, so `"SY 2027-2028"` matches `"2027-2028"`. |
| `eventId` | string | recommended | Stable delivery ID (max 128 chars). EnrollPro always sends a UUID v4 generated once inside the rollover transaction and reused on every retry. SMART treats it as optional for forwards compatibility and falls back to a `toYear` + `occurredAt` dedupe key. |
| `fromYear` | string | no | Outgoing school year label, e.g. `"2026-2027"`. EnrollPro always sends it; SMART uses it for audit only. |
| `event` | string | no | Defaults to `"school-year.rollover"`. EnrollPro always sends `"school-year.rollover"`. |
| `occurredAt` | string | no | ISO-8601 timestamp of the rollover commit, e.g. `"2026-11-28T10:00:00.000Z"`. EnrollPro always sends it; SMART uses it for audit only. |

```json
{
  "event": "school-year.rollover",
  "eventId": "9f0c2b6e-6a1e-4c55-9f2c-6a0f3f1c2d10",
  "fromYear": "2026-2027",
  "toYear": "2027-2028",
  "occurredAt": "2026-11-28T10:00:00Z"
}
```

## Responses

| Status | Body | Meaning |
|---|---|---|
| `202` | `{ "status": "accepted", "eventId": "...", "toYear": "2027-2028" }` | Notification accepted. Sync runs in the background. |
| `200` | `{ "status": "duplicate", "eventId": "..." }` | Same `eventId` was processed within the last 10 minutes. No second sync. |
| `400` | `{ "code": "INVALID_PAYLOAD", "errors": [...] }` | Missing/invalid `toYear` or malformed timestamp. Do not retry until fixed. |
| `401` | `{ "error": "..." }` | Missing/wrong key, or SMART has no key configured. Do not retry blindly. |
| `5xx` | — | Transient SMART failure. Retry with backoff. |

EnrollPro should treat `200` and `202` as success.

## SMART-side behavior

1. **Cache invalidation first.** `schoolYearResolver`'s in-process cache and all `enrollpro:schoolYear:*` cache entries are dropped before anything else.
2. **Active-year verification.** SMART calls its normal read-only `GET /api/integration/v1/school-year` (authenticated with `X-Integration-Key`) and checks that the returned `yearLabel` matches `toYear`.
   - Default retry schedule: immediate, then 5s, 15s, 30s. Override with `ROLLOVER_WEBHOOK_RETRY_DELAYS_MS` (comma-separated milliseconds).
   - If EnrollPro still reports the outgoing year, SMART does **not** sync; it writes a warning audit log and allows a later webhook retry or the 5-minute scheduler to catch up.
   - If EnrollPro is unreachable on every attempt, SMART still triggers the sync; the unified sync has its own dependency guards and skips cleanly when EnrollPro is down.
3. **Wait for idle.** If a sync cycle is already running, SMART waits up to 90s (`ROLLOVER_WEBHOOK_IDLE_WAIT_MS`) for it to finish, then runs a fresh cycle so the rollover is not missed by an in-flight cycle that resolved the old year.
4. **Unified sync.** Runs `runUnifiedSync({ source: "enrollpro-rollover", forceBranding: true })` — the same pipeline as Sync All: EnrollPro → prune → transferees → Atlas → branding → student profiles → AIMS.
5. **Visibility.** The cycle writes a `SyncHistory` row (source `enrollpro-rollover`, with the webhook payload in `metadata.rolloverWebhook`), broadcasts `SYNC_STARTED`/`SYNC_COMPLETE` over SSE (all portals auto-refresh), and writes an audit log entry. Logged-in users also see a toast: **"School year {toYear} is now active"** on success, or an error toast if the cycle was skipped or blocked. On a successful rollover the client invalidates React Query caches, refetches public settings (active year/branding), and remounts the current page so axios/useEffect views reload — no browser refresh required.
6. **Rollover guard still applies.** SMART's existing `rolloverBlocked` fail-closed check (pending remedial, unfinalized EOSY, etc.) can block the rollover. In that case the sync cycle is recorded as failed, the blocker appears in the Rollover Status page, and SMART remains on the outgoing year until the blocker is resolved.

SMART never writes to EnrollPro; this flow is inbound-only.

## EnrollPro delivery semantics (implemented 2026-11-28)

- The notification is written to EnrollPro's `rollover_webhook_deliveries` table inside the rollover transaction, then delivered by a background worker after commit.
- Retry schedule: 5s → 15s → 60s → every 5 minutes, capped at 12 attempts or 30 minutes.
- `200`/`202` = delivered; `400`/`401`/other `4xx` = terminal; network errors, `408`, `429`, `5xx` = retry.
- Delivery is at-least-once. Every retry reuses the same `eventId`.
- If SMART accepted a delivery but the response was lost, the retry receives `200 duplicate` inside the 10-minute window and no second sync runs.

## Deployment prerequisites (SMART)

- Deploy the route and confirm `POST /api/integration/rollover-webhook` returns `401` without a key.
- `ENROLLPRO_API_KEY` must be set on SMART (inbound authentication for EnrollPro callbacks).
- SMART's EnrollPro integration key must be configured — `ENROLLPRO_INTEGRATION_KEY` or **Admin → System Settings** — so the active-year verification call can read `GET /api/integration/v1/school-year`. Without it, verification reports "unreachable" and the sync still runs as "unverified" after the retry schedule.
- The EnrollPro egress host must reach the SMART origin over HTTPS.

## Known caveats

- `eventId` dedupe is in-memory with a 10-minute window. A SMART restart clears it; an EnrollPro retry after a restart may run one extra (idempotent) sync. This does not affect EnrollPro's outbox because `200` and `202` both mean delivered.
- The generic `POST /api/integration/enrollpro-webhook` route is implemented (2026-11-28) and accepts both `X-EnrollPro-API-Key` and the legacy `X-API-Key`. EnrollPro suppresses it during rollover, so rollover traffic only hits the dedicated endpoint.

## Security

- HTTPS only in production.
- Shared key via `X-EnrollPro-API-Key`, compared in constant time, fail-closed when unset.
- v1 relies on TLS plus the shared key. A future v2 may add an `X-EnrollPro-Signature` HMAC over the raw body with a timestamp to prevent replay if the key ever leaks.
