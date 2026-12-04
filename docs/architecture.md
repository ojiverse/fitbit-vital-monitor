# Infrastructure architecture

## Single Worker deployment

```text
Google Health API v4          Google OAuth token endpoint
            ^                          ^
            | collection               | refresh
Cloudflare scheduled handler ---- TokenStore Durable Object
            |                          | SQLite private token cache
            v
       source gates / ingest
            |
            v
      D1 (vitals, daily summaries, devices, collector_status, oauth_state)
            |                             |
            | archive sweep               | read-only queries
            v                             v
      R2 archive                    JSON / Prometheus / Svelte GUI
```

One Worker serves one account. There is no public collection endpoint and no Google Health subscriber. Cron polls every 15 minutes and hourly; a four-hour job archives old intraday records. Source status is transport-independent so future triggers can share the same gate without changing its schema. See [DESIGN.md](DESIGN.md) for the schedule and failure semantics.

## Bindings and ownership

`apps/worker/cloudflare.config.ts` defines these resources:

| Binding | Role |
| :-- | :-- |
| `DB` | Existing D1 database; permanent daily summaries, seven-day intraday retention, devices and collector/OAuth metadata |
| `ARCHIVE` | Existing R2 bucket; `archive/<UTC date>.jsonl`, long-term intraday history |
| `TOKEN_STORE` | Singleton SQLite-backed Durable Object, exported as `TokenStore` |
| `USER_TIMEZONE` | Civil-day boundary, `Asia/Tokyo` by default |
| `GOOGLE_HEALTH_CLIENT_ID` | Desktop OAuth client ID secret |
| `GOOGLE_HEALTH_CLIENT_SECRET` | OAuth client secret |
| `GOOGLE_HEALTH_REFRESH_TOKEN` | Owner-consented refresh token secret |

TokenStore's DO storage is the only persisted access/rotated-refresh-token store. D1 mirrors expiry/scopes/fingerprint but not credentials. Migration 0003 removes legacy tokens while retaining vitals, devices, schema history and archives. Updating the configured client ID or refresh token changes the fingerprint and releases credential-dependent gates.

HTTP handlers are stateless, public and read-only. API and exporter read D1; neither requests Google Health data. The Worker serves built GUI assets through Workers Assets. Device replacement is transactional to prevent renamed/removed devices from leaving stale series.

## Source modules

- `google-health/`: HTTP/OAuth clients, schemas and domain mapping.
- `collector/`: run context, source gates, failure isolation; independent of trigger transport.
- `ingest/fetchers.ts`: domain values → idempotent D1 writes.
- `cron/`: schedules and archive maintenance.
- `db/`: parameterized D1 queries.
- `api/`, `metrics/`: read-only serving layer.
- `scripts/bootstrap.ts`: local loopback + PKCE consent; not included in the Worker bundle.

The GUI is Svelte/Vite and the repository uses pnpm workspaces. Unit tests use Node with synthetic fixtures and fake D1/R2. Runtime smoke tests use the Cloudflare Vitest plugin and local bindings.

## Operations

All operations use `cf`. `wrangler` remains an internal bundler dependency only. `cf build` bundles the Worker and GUI assets; CI runs a prebuilt dry-run for pull requests. Main applies D1 migrations then deploys. See [README](../README.md) for exact commands.

Resource commands use the account ID explicitly when the login can see multiple accounts. D1 migrations retain their existing `d1_migrations` history. Never recreate the database or archive bucket during cutover. Back up D1 and retain R2 before schema changes; restoring consent does not require deleting measurement history or the DO namespace.

Different cron schedules may run concurrently. TokenStore serializes refresh; D1 unique keys prevent duplicate intraday samples and daily rows. No claims of cross-job transactionality are made. Archive merging/backfill concurrency is handled by the separate archive/backfill implementation.

Expected steady-state collection is 6 requests per 15-minute run plus 21 hourly (about 1,100/day), well below Google's 300/minute/user limit. Freshness still depends on device-to-Google sync. Scrape frequency does not alter collection cadence.
