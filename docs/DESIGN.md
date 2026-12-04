# Design: fitbit-vital-monitor

## Purpose and access model

One deployment serves one Google Health account. The Worker collects Fitbit-device vitals through Google Health API v4 and serves a public, read-only dashboard, JSON API and Prometheus exporter. This is not a multi-tenant service. Do not deploy it publicly unless publishing these measurements is acceptable.

HTTP reads never collect upstream data. OAuth runs locally through `scripts/bootstrap.ts`; no public login, token, mutation or webhook endpoint exists. CORS is `*` on `/api/*` and `/metrics`.

## Collection flow

`scheduled` → `cron/index.ts` → `collector/run-collection.ts` → `collector/run-source.ts` → `ingest/fetchers.ts` → Google Health endpoints → D1.

| Schedule (UTC) | Job | Sources |
| :-- | :-- | :-- |
| `*/15 * * * *` | high-frequency | Today's 60-second HR rollup; steps, distance, floors, total-calories, active-zone-minutes daily rollups |
| `0 * * * *` | hourly | Paired devices; today and yesterday's sleep, RHR, HRV, respiratory rate, oxygen saturation, sleep temperature, VO2 max, weight, body fat and height |
| `0 */4 * * *` | archive | Move intraday records older than seven days to R2 |

`USER_TIMEZONE` (default `Asia/Tokyo`) determines civil-day boundaries. Every upstream data source is a separate, sequential step. Each step makes at most one upstream request; there is no in-run retry or pagination loop. An unexpected next-page token is a transient error, not a successful truncated result. Hourly requests both days even when the device has not synced: an empty successful response means no newer data, not an outage.

The old daily-fallback schedule and Fitbit subscription handler are removed. Cron is the only collection trigger. The `CollectionStep` source abstraction and `collector_status` table do not depend on Cron; a future Google Health event trigger could reuse them. Webhooks and subscriber registration are not implemented.

## Authentication

The Desktop OAuth client uses loopback redirect, PKCE S256 and four read-only Google Health scopes. The consent screen must be **In production**, even while unverified, to avoid Testing's seven-day refresh-token expiry. See [setup](../README.md) and [API mapping](google-health-api.md).

Secrets are `GOOGLE_HEALTH_CLIENT_ID`, `GOOGLE_HEALTH_CLIENT_SECRET` and `GOOGLE_HEALTH_REFRESH_TOKEN`. The singleton `TokenStore` Durable Object serializes refresh, caches access tokens and refreshes five minutes before expiry. A refresh response may optionally rotate the refresh token; the DO saves it before any D1 mirror write. There is no seed fallback. Credential fingerprint is the first 16 hex characters of SHA-256(client ID + configured refresh token).

D1 `oauth_state` contains only expiry, scopes, fingerprint and update time, never tokens. Migration 0003 purges `auth_tokens`; the legacy table remains for schema compatibility. TokenStore deletes its legacy storage key. Existing vitals and archives are retained.

## Status and failure isolation

`collector_status.source` is an upstream data type (plus `oauth` and `paired-devices`), not a cron name. It stores state, last attempt/success, safe HTTP status/reason, error start, next attempt, credential fingerprint and worker version.

- Success records `ok` even when upstream returns no measurements.
- Network errors, 429 and 5xx record `transient_error`. Retry-After takes precedence; otherwise back-off doubles from 15 minutes up to four hours. Only a later tick retries.
- A data 401 invalidates the cached access token once and ends upstream work for that run. Refresh occurs on the next tick, without replaying the failed call.
- Missing credentials, invalid_grant, invalid_client, missing scope and ACCOUNT_NOT_LINKED require updated consent/credentials. An OAuth gate blocks all sources.
- Other permanent 4xx (including 404/410) gate only that source until credentials or worker version change.
- Skipped gated steps are not failures. A run throws when every attempted source failed; a fully gated run completes without network calls.

Response bodies, token values and measurement values are not logged by the collector. Errors expose only source, status and allowlisted reason. D1 write failures are transient; idempotent writes allow subsequent ticks to recover.

## Storage invariants

- `vitals_daily`: upsert on `(date, metric_type)`. Sleep uses the local **wake-up date**; only processed main sessions are ingested.
- `vitals`: `INSERT OR IGNORE` on `(metric_type, timestamp)`. Heart-rate timestamps are minute-start UTC ISO strings (`YYYY-MM-DDTHH:MM:00.000Z`), compatible with historic keys.
- Missing/unworn activity fields write nothing, not zero.
- Devices are replaced as one transactional D1 batch after each successful pairedDevices response, including an empty set.
- Weight and height are separate upstream steps. BMI uses that day's stored weight and latest height available before the next civil day. Missing height omits BMI.
- R2 retains `archive/<UTC date>.jsonl` with the existing record format. Idempotent archive merging and gap backfill from 2026-11-02 belong to the separate history/backfill step; collection cutover alone does not replay the gap.

## Serving

`/healthz`, `/api/vitals/latest`, `/api/vitals/daily`, `/api/vitals/intraday`, `/metrics` and GUI assets remain read-only. Metrics keep the `fitbit_` prefix for consumer compatibility. Collector-state display and rate-limit gauge removal are a separate serving-layer change. Measurement definition differences at cutover are documented in [metrics](metrics.md).
