# Infrastructure architecture

## Collector and web Workers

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
      R2 archive                    web Worker → JSON / Prometheus / Svelte GUI

HTTP → collector Worker ── WEB service binding ──→ web Worker
       fitbit-vital-monitor                      fitbit-vital-monitor-web
```

Two independently deployable Workers serve one account. The collector retains the existing script name, crons, secrets and TokenStore identity. The web Worker owns every HTTP interface and built GUI assets. There is no public collection endpoint and no Google Health subscriber. Cron polls every 15 minutes and hourly; a four-hour job archives old intraday records. Source status is transport-independent so future triggers can share the same gate without changing its schema. See [DESIGN.md](DESIGN.md) for the schedule and failure semantics.

## Bindings and ownership

`apps/worker/cloudflare.config.ts` defines these resources:

| Binding | Role |
| :-- | :-- |
| `DB` | Existing D1 database; permanent daily summaries, seven-day intraday retention, devices and collector/OAuth metadata |
| `ARCHIVE` | Existing R2 bucket; `archive/<UTC date>.jsonl`, long-term intraday history |
| `TOKEN_STORE` | Singleton SQLite-backed Durable Object, exported as `TokenStore` |
| `USER_TIMEZONE` | Civil-day boundary, `Asia/Tokyo` by default |
| `WORKER_VERSION` | Collector deployment version; releases permanent-error gates |
| `WEB` | Service binding to `fitbit-vital-monitor-web`; forwards the complete HTTP Request |
| `GOOGLE_HEALTH_CLIENT_ID` | Desktop OAuth client ID secret |
| `GOOGLE_HEALTH_CLIENT_SECRET` | OAuth client secret |
| `GOOGLE_HEALTH_REFRESH_TOKEN` | Owner-consented refresh token secret |

TokenStore's DO storage is the only persisted access/rotated-refresh-token store. D1 mirrors expiry/scopes/fingerprint but not credentials. Migration 0003 removes legacy tokens while retaining vitals, devices, schema history and archives. Updating the configured client ID or refresh token changes the fingerprint and releases credential-dependent gates.

`apps/web/cloudflare.config.ts` binds the same D1 database, `USER_TIMEZONE`, R2 `ARCHIVE` (get-only in web code) and the Cloudflare MCP rate limiter; `apps/web/wrangler.config.ts` supplies `../gui/dist` as Workers Assets. The web environment has no Google secrets or TokenStore. HTTP handlers are stateless, public and read-only. The [MCP endpoint](mcp.md) serves ChatGPT developer mode without authentication, with Host/Origin checks, a 64 KiB body cap and a shared per-location request limit. API and exporter use the SELECT-only read model; neither requests Google Health data. D1 bindings are not permission-level read-only: the code boundary and tests enforce that restriction. Device replacement remains a collector-owned transactional batch.

The collector forwards `fetch` to `env.WEB.fetch(request)`, including headers, URL and body. Static assets are served by the web Worker's asset router even through the binding; runtime tests exercise HTML and its compiled JavaScript. Existing custom domains and the collector's workers.dev hostname keep working before and after the operator domain move. A web-only deployment updates a different script, so it does not change the collector's `WORKER_VERSION` or release permanent-error gates.

## Source modules

- `google-health/`: HTTP/OAuth clients, schemas and domain mapping.
- `collector/`: run context, source gates, failure isolation; independent of trigger transport.
- `ingest/fetchers.ts`: domain values → idempotent D1 writes.
- `cron/`: schedules and archive maintenance.
- `apps/worker/src/db/`: collector writes and collection-maintenance queries.
- `packages/contract`: shared metric types, catalog and freshness rules.
- `packages/read-model`: SELECT-only interpretation of stored facts.
- `apps/web/src/api/`, `apps/web/src/metrics/`: REST and Prometheus adapters; no collector imports.
- `scripts/bootstrap.ts`: local loopback + PKCE consent; not included in the Worker bundle.

The GUI is Svelte/Vite and the repository uses pnpm workspaces. Unit tests use Node with synthetic fixtures and fake D1/R2. Runtime smoke tests use the Cloudflare Vitest plugin and local bindings.

## Operations

All operations use `cf`. `wrangler` remains an internal bundler dependency only. `cf build` bundles each Worker separately (GUI assets belong only to web); CI builds and dry-runs both without credentials for pull requests. Main applies D1 migrations, deploys web first so the binding target exists, then deploys the collector. Artifacts contain both Workers' separate `.cloudflare/output` directories. Operators may deploy web alone for interface-only changes.

The later operator cutover moves both custom domains to web; it does not rename the collector, migrate its DO, or copy its secrets. Rollback is reattaching each domain to the collector, whose pass-through remains in place. The README contains the verification and rollback runbook. See [README](../README.md) for exact commands.

Resource commands use the account ID explicitly when the login can see multiple accounts. D1 migrations retain their existing `d1_migrations` history. Never recreate the database or archive bucket during cutover. Back up D1 and retain R2 before schema changes; restoring consent does not require deleting measurement history or the DO namespace.

Different cron schedules may run concurrently. TokenStore serializes refresh; D1 unique keys prevent duplicate intraday samples and daily rows. No claims of cross-job transactionality are made. Archive merging/backfill concurrency is handled by the separate archive/backfill implementation.

Expected steady-state collection is 6 requests per 15-minute run plus 21 hourly (about 1,100/day), well below Google's 300/minute/user limit. Freshness still depends on device-to-Google sync. Scrape frequency does not alter collection cadence.
