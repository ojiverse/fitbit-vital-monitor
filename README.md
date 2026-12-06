# fitbit-vital-monitor

A single-tenant, self-hosted Fitbit-device vitals monitor using **Google Health API v4**, Cloudflare Workers, D1 and R2. It provides a Svelte dashboard, read-only JSON API and Prometheus exporter.

## Features

- Cron polling: HR and activity every 15 minutes; devices and daily health/sleep/body measurements hourly for today and yesterday.
- Durable Object-serialized OAuth refresh with no same-run retry, per-source error gates and safe status metadata.
- Idempotent daily upserts and minute-normalized intraday keys; existing D1/R2 history retained.
- Public read-only endpoints and GUI. **Measurements are public**: deploy only if that is acceptable. There is no login or write endpoint.
- Existing `fitbit_` metric names retained for compatibility. See [metric definitions](docs/metrics.md) for upstream cutover differences.

```text
Google Health API ← collector Worker → D1 → web Worker → JSON / Prometheus / GUI
Google OAuth      ← TokenStore DO        ↘ R2 intraday archive
HTTP → collector Worker ── WEB binding ──→ web Worker (until domain cutover)
```

See [design](docs/DESIGN.md), [infrastructure](docs/architecture.md), and [Google Health mapping](docs/google-health-api.md).

## Prerequisites and owner setup

- Node 24 LTS, pnpm 9, a Cloudflare account with Workers/D1/R2, and `cf` authentication.
- A Fitbit account migrated/linked to the Google account in the Google Health mobile app.
- A Google Cloud project with `health.googleapis.com` enabled. Project creation and API enablement may use `gcloud`; OAuth client creation cannot.
- In the Google Cloud Console, configure Google Auth Platform branding/support email, **External** audience and these Data Access scopes:
  - `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
  - `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
  - `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
  - `https://www.googleapis.com/auth/googlehealth.settings.readonly`
- Set the consent screen to **In production**, even while unverified. A single-user app may use the unverified-app consent warning (100-user cap); Testing refresh tokens expire after seven days. Create an OAuth client of type **Desktop app**, and keep its ID/secret private.

## Getting started

### 1. Provision resources

```sh
pnpm install --frozen-lockfile
pnpm --filter @fitbit-vital-monitor/worker exec cf login
export CLOUDFLARE_ACCOUNT_ID=<your-account-id>
pnpm --filter @fitbit-vital-monitor/worker exec cf d1 create --name fitbit_vital_monitor
pnpm --filter @fitbit-vital-monitor/worker exec cf r2 buckets create --name fitbit-vital-monitor-archive
```

Set the returned D1 ID in both `apps/worker/cloudflare.config.ts` and `apps/web/cloudflare.config.ts`, and update resource names and D1 migration scripts/workflow if hosting your own copy. **For an existing deployment, reuse the existing D1, R2 and TokenStore; do not create replacements.** Resource commands require an explicit account ID if your login sees multiple accounts.

### 2. Run local OAuth consent

Set `GOOGLE_HEALTH_CLIENT_ID` and `GOOGLE_HEALTH_CLIENT_SECRET` in your local environment securely, then run:

```sh
pnpm bootstrap
```

The script opens Google consent and listens on `http://127.0.0.1:48125/callback` (override with `PORT`). Approve all four read-only scopes and proceed through the unverified-app warning. It checks account linking and granted scopes, writes the refresh token to a mode-0600 temporary file, and prints a `cf` command using that file. Tokens are not printed. Complete bootstrap on the machine with your browser/loopback connection.

### 3. Store secrets and migrate

Run resource operations from `apps/worker`. Use protected files rather than shell-history values:

```sh
cd apps/worker
pnpm exec cf workers secrets update GOOGLE_HEALTH_CLIENT_ID --worker fitbit-vital-monitor --type secret_text < /secure/client-id
pnpm exec cf workers secrets update GOOGLE_HEALTH_CLIENT_SECRET --worker fitbit-vital-monitor --type secret_text < /secure/client-secret
# Use the actual protected refresh-token path printed by bootstrap:
pnpm exec cf workers secrets update GOOGLE_HEALTH_REFRESH_TOKEN --worker fitbit-vital-monitor --type secret_text < /secure/refresh-token
pnpm exec cf d1 migrations apply da06585e-d2c6-42ee-b2cc-4e2f125be900 --dir ../../migrations
cd ../..
```

Migration 0003 purges dead Fitbit tokens, creates OAuth metadata and source-status tables, and retains vitals/archive history. Google credentials require fresh consent; old Fitbit tokens cannot be migrated. Remove temporary credential files once stored securely.

### 4. Deploy and verify

```sh
pnpm build:gui
pnpm --filter @fitbit-vital-monitor/web exec cf build
pnpm --filter @fitbit-vital-monitor/worker exec cf build
pnpm --filter @fitbit-vital-monitor/web exec cf deploy --prebuilt --dry-run
pnpm --filter @fitbit-vital-monitor/worker exec cf deploy --prebuilt --dry-run
# Operator-approved production deployment only, after migrations; web must come first:
pnpm --filter @fitbit-vital-monitor/web exec cf deploy --prebuilt
pnpm --filter @fitbit-vital-monitor/worker exec cf deploy --prebuilt
```

Cron fires at the next quarter-hour/hour. Verify `collector_status` source states and last-success times, newest measurement timestamps and counts across two ticks, and archive object keys. Record the first successful Google collection timestamp as the definition cutover. Do not put measurements or credentials in logs/issues. After cutover verification, the operator deletes the four obsolete Fitbit Worker secrets with `cf workers secrets delete`; no subscriptions need registration. Legacy notification URLs now return 404 without upstream calls.

### Domain cutover (operator only)

The collector retains the existing `fitbit-vital-monitor` script, Google secrets, crons and TokenStore. The new `fitbit-vital-monitor-web` script serves all HTTP interfaces and GUI assets. Its environment has no Google secrets or TokenStore. Before the domain move, the collector forwards HTTP requests over its `WEB` service binding, so existing URLs remain unchanged. Do not copy secrets or recreate resources.

After both deployments are verified, the operator moves **both** `vital.oldbigbuddha.dev` and `vital.oldbigbuddha.net` custom domains from the collector to `fitbit-vital-monitor-web` in Cloudflare's Worker domain settings. Domains are intentionally not declared in either config; deploying this code does not perform the move. Check `/`, a compiled `/assets/*.js` URL, `/healthz`, `/api/vitals/latest` and `/metrics` on each domain before and after the move. Check the existing collector workers.dev hostname as well: it continues forwarding to web. Confirm collector cron last-success metadata still advances, without manually triggering production writes.

To roll back domain routing, reattach each custom domain to `fitbit-vital-monitor`. Keep the `WEB` binding and web deployment available: rollback still uses the pass-through. If web itself is faulty, roll back the web deployment separately. A web-only build/deploy updates a separate script and does **not** change the collector's `WORKER_VERSION` or release permanent-error gates; for interface-only changes, deploy just web.

## Usage

| Route | Purpose |
| :-- | :-- |
| `/` | Dashboard |
| `/healthz` | Health check |
| `POST /mcp` | Public read-only MCP Streamable HTTP for ChatGPT developer mode ([setup and limits](docs/mcp.md)); no authentication |
| `/api/vitals/latest` | Latest intraday/daily values and devices |
| `/api/vitals/daily?from=YYYY-MM-DD&to=YYYY-MM-DD&metric=steps` | Daily history |
| `/api/vitals/intraday?date=YYYY-MM-DD&metric=heart_rate` | Intraday history |
| `/metrics` | Prometheus text |

Scrape every 30–60 seconds if desired; scraping never triggers upstream calls. Data freshness depends on watch → phone → Google Health sync, with a 15-minute polling cadence, not scrape frequency.

### Backfilling

The 15-minute cron automatically backfills one local day per tick, starting at **2026-11-02** (the last partially collected day) and ending at yesterday. It selects the oldest day without a completion record in D1's `backfill_completed_days` table. Completion is recorded only after every collection step for that day succeeds, including successful empty responses. Existing measurements and archive objects do not imply completion.

Each selected day fetches the daily metrics and minute-level HR. Daily writes upsert and recent HR inserts ignore duplicate timestamps. HR samples older than seven days go directly to R2. The archive merges by `(metricType, timestamp)`, preserves existing measurements, and sorts JSONL rows without changing object keys or format. The retention sweep processes at most three UTC days per run and deletes D1 rows only after successful archive writes. No backfill date before 2026-11-02 is selected; a Tokyo day can add samples to the previous UTC day's archive object while preserving its older measurements.

No manual CLI replay or production write is needed to start backfill after deployment. Approximately 33 available days take 8–9 hours of ticks. A genuinely empty day completes without placeholder measurements and does not block later dates. Failed, skipped, or interrupted steps leave the day pending for a later tick. Source error gates and back-off still apply, and failed sources are not retried within a run. Completed dates are not automatically revisited for delayed upstream sync; replaying a date is idempotent. Google has no history-age limit, but migrated data availability varies. One-day rollups avoid the 14/90-day range caps. See [API limits](docs/google-health-api.md#history-and-backfill-limits).

### Re-consent and failures

If consent is revoked, refresh credentials expire, or scopes were withheld, rerun bootstrap and replace the configured refresh-token secret. Its credential fingerprint releases auth gates automatically; no DO reset or measurement deletion is required. ACCOUNT_NOT_LINKED requires linking the account in the mobile app first. A transient error backs off until a later tick; permanent per-source failures stay gated instead of retrying every tick.

## Development

```sh
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
# Fill the three GOOGLE_HEALTH_* values privately; never commit this file.
# Run from the repository root; use one absolute persistence path for both Workers.
pnpm --filter @fitbit-vital-monitor/worker exec cf d1 migrations apply da06585e-d2c6-42ee-b2cc-4e2f125be900 --dir ../../migrations --local --persist-to "$PWD/.cloudflare/local-state"
pnpm build:gui
pnpm --filter @fitbit-vital-monitor/web exec cf dev --persist-to "$PWD/.cloudflare/local-state"
# In another terminal at the repository root, start the collector for local scheduled events:
pnpm --filter @fitbit-vital-monitor/worker exec cf dev --persist-to "$PWD/.cloudflare/local-state"
# In a third terminal, optional GUI hot reload:
pnpm dev:gui
```

Use `cf dev` Local Explorer (`/cdn-cgi/local/explorer`) to exercise scheduled events. Local migrations require `--local`; remote migration is the CLI default. Both dev servers must use the same absolute `--persist-to` directory to share D1; defaults are separate `.cloudflare/state` directories beside each config. No webhook replay tooling is needed.

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build:gui
```

Build GUI assets before `pnpm test`. Tests use synthetic Google Health fixtures, fake D1/R2 unit tests and Workers-runtime tests for both scripts. The runtime suite builds web, loads its real bundle as a service-binding target and tests routes, GUI HTML and compiled assets through the collector and directly. Use Node 24 consistently with native better-sqlite3 dependencies.

### CI/CD

[CI](.github/workflows/ci-cd.yml) uses Node 24 LTS, installs pinned dependencies, lints, type-checks, builds GUI, runs unit/runtime tests, builds both Workers with `cf build`, and validates both with `cf deploy --prebuilt --dry-run` without credentials. On main, a separate job applies D1 migrations, deploys the exact web build artifact first, then the collector artifact. Only migration/deploy steps receive `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`; telemetry is disabled. Existing `d1_migrations` history is retained.

The API token needs Workers Scripts Edit, D1 Edit and R2 Storage Edit on the same account. Google Health secrets live in Worker Secrets, not CI. `wrangler` stays installed as cf's internal bundler; operations use **cf only**.

## Troubleshooting

- **Auth required:** Check Google publishing status, all granted scopes, account linking and the three configured Google secrets; re-consent if necessary. Do not repeatedly delete status rows to bypass gates.
- **No pending migrations:** Query `d1_migrations`; the schema may already be applied. Use `--local` only for development.
- **cf asks for an account/resource:** Export `CLOUDFLARE_ACCOUNT_ID`; use D1 IDs rather than binding names.
- **cf build asks for Wrangler/assets:** Keep the worker's bundler dependency installed and run `pnpm build:gui` first.
- **Old measurements with successful collectors:** Sync the watch and Google Health app. A successful empty response is not a collector failure.
- **No data immediately after deploy:** Wait for scheduled ticks. Inspect source-state metadata and `cf observability tail --worker fitbit-vital-monitor` from the worker directory.

## License

MIT — see [LICENSE](LICENSE).
