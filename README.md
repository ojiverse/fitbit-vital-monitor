# fitbit-vital-monitor

[![CI/CD](https://github.com/ojiverse/fitbit-vital-monitor/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/ojiverse/fitbit-vital-monitor/actions/workflows/ci-cd.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Runs on Cloudflare](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-f38020.svg)](https://workers.cloudflare.com/)

A **single-tenant, self-hosted** Fitbit vitals wrapper, Prometheus exporter and dashboard. One
`cf deploy` gives you a dashboard, a `/metrics` scrape endpoint, and a JSON API — all
running inside the Cloudflare free tier (Workers + D1 + Durable Objects + R2).

## Features

- **Webhook-first ingestion**: Fitbit Subscription notifications drive sleep / activities / body
  fetches; cron is reduced to 4 jobs handling only what webhooks can't (heart-rate intraday,
  device info, daily fallback for missed deliveries, and the R2 archive sweep). Total ~6 req/h —
  ~96 % of the 150 req/h Fitbit quota stays free.
- **Signed webhook endpoint**: `POST /webhook/fitbit` verifies `HMAC-SHA1(body,
  FITBIT_CLIENT_SECRET)` before accepting any payload, preserving the "no auth-protected
  endpoints" invariant for the rest of the API.
- **Durable Object**-serialised OAuth refresh so concurrent cron / webhook invocations can never
  burn a one-shot `refresh_token`.
- **Prometheus `/metrics`** with freshness, rate-limit, and token-expiry gauges for true
  observability (see [`docs/metrics.md`](./docs/metrics.md)).
- **Svelte 5 + uPlot** dashboard served from the same Worker as static assets — Dashboard view
  with latest cards, History view with selectable metric / date range / intraday day.
- **R2 long-term archive** for intraday data beyond the 7-day retention window (zero egress cost).
- **139 tests**: 131 Worker unit tests on an in-memory fake D1/R2, 4
  `@cloudflare/vitest-plugin` smoke tests running in a real miniflare runtime, and 4
  backfill CLI regression tests using synthetic subprocess responses.
- **GitHub Actions CI/CD** that lints, type-checks, tests, builds, applies D1 migrations and
  deploys on every push to `main`.

## Architecture at a glance

```
Fitbit Web API ─── OAuth 2.0 (PKCE) ───┐
       │ POST /webhook/fitbit (signed) │
       ▼                               ▼
   ┌─────────── Cloudflare Worker ───────────┐   HTTPS
   │  Webhook + Cron (×4) ─► TokenStore (DO) │◄──────── Prometheus / Grafana (/metrics)
   │      │                  │      │        │
   │      │                  ▼      ▼        │
   │      └─► D1 (vitals / daily / tokens)   │◄──────── Svelte GUI (/, /#history)
   │                         │                │
   │                         └─► R2 archive   │◄──────── Any HTTP client (/api/vitals/*)
   └──────────────────────────────────────────┘
```

See [`docs/DESIGN.md`](./docs/DESIGN.md) for the full design,
[`docs/architecture.md`](./docs/architecture.md) for the infra breakdown,
[`docs/fitbit-api.md`](./docs/fitbit-api.md) for the Fitbit API cheat-sheet,
and [`docs/metrics.md`](./docs/metrics.md) for the Prometheus metrics catalog.

## Prerequisites

- **Node.js 24 LTS** and **pnpm** (this repo pins `pnpm@9.12.0`)
- **Cloudflare** account with Workers + D1 + R2 enabled (free tier is sufficient)
- **Fitbit Developer** account with a **Personal** application:
  - OAuth 2.0 Application Type: `Personal` *(required — gives automatic Intraday API access)*
  - Callback URL: `http://localhost:48125/callback`
  - **Subscriber** created for the same app: dev.fitbit.com → your app → **Subscriber Endpoints**
    → create a Subscriber **without filling in the endpoint URL yet**. Fitbit issues a
    *Subscriber ID* (numeric) and a *Verification Code* — keep both. The URL is added later in
    step 5, *after* the Worker is deployed, so Fitbit's first verification GET hits a live
    `/webhook/fitbit` route.

## Getting started

### 1. Provision Cloudflare resources

```sh
pnpm install
pnpm --filter @fitbit-vital-monitor/worker d1:create
pnpm --filter @fitbit-vital-monitor/worker r2:create
```

Copy the printed **D1 `id`** into `DB` in `apps/worker/cloudflare.config.ts`, and replace the
D1 ID in the worker's `d1:migrate:*` scripts and `.github/workflows/ci-cd.yml`.
For remote resource commands, set `CLOUDFLARE_ACCOUNT_ID` explicitly (especially when your
login can access multiple accounts). Authenticate locally with
`pnpm --filter @fitbit-vital-monitor/worker exec cf auth login`, or supply `CLOUDFLARE_API_TOKEN`.

`cloudflare.config.ts` defines bindings, the SQLite `TokenStore` export, and cron schedules.
`wrangler.config.ts` supplies bundler settings (including `../gui/dist` assets). Wrangler
remains a devDependency because `cf build` delegates bundling to it. Both cf and the tests
use `cloudflare.config.ts`; the legacy `wrangler.toml` has been removed after CI validation.

### 2. Run the OAuth bootstrap

```sh
FITBIT_CLIENT_ID=xxxxxx FITBIT_CLIENT_SECRET=yyyyyy pnpm bootstrap
```

The CLI spins up a loopback HTTP server on port 48125, opens the Fitbit consent screen in your
browser and completes the Authorization Code + PKCE flow. The legacy bootstrap still prints
Wrangler commands; use the equivalent cf commands below to store the credentials.

### 3. Store the secrets and apply migrations

```sh
cd apps/worker
# Each cf secret update reads its value from stdin. Use protected files, not shell history.
pnpm exec cf workers secrets update FITBIT_REFRESH_TOKEN_SEED --worker fitbit-vital-monitor --type secret_text < /secure/refresh-token
pnpm exec cf workers secrets update FITBIT_CLIENT_ID --worker fitbit-vital-monitor --type secret_text < /secure/client-id
pnpm exec cf workers secrets update FITBIT_CLIENT_SECRET --worker fitbit-vital-monitor --type secret_text < /secure/client-secret
pnpm exec cf workers secrets update FITBIT_SUBSCRIBER_VERIFY --worker fitbit-vital-monitor --type secret_text < /secure/subscriber-verify
cd ../..
pnpm --filter @fitbit-vital-monitor/worker d1:migrate:remote
```

### 4. Deploy

```sh
pnpm deploy:worker   # builds the GUI then runs `cf deploy`
```

> `pnpm deploy` is a pnpm built-in — use `deploy:worker` or `pnpm run deploy:worker`.

### 5. Verify the Subscriber endpoint and register Subscriptions

Now that the Worker is live, point Fitbit at it and register the per-collection subscriptions.

**5a. Add the endpoint URL in the Fitbit Developer portal.** Open your Subscriber from the
Prerequisites step and set its endpoint URL to
`https://<your-worker>.workers.dev/webhook/fitbit` (Type: `JSON`). Fitbit immediately sends a
verification `GET /webhook/fitbit?verify=<code>`; the Worker matches it against
`FITBIT_SUBSCRIBER_VERIFY` and returns 204. The endpoint should turn green / **Verified**. If it
stays red, the secret value doesn't match the portal's Verification Code — re-run
`pnpm --filter @fitbit-vital-monitor/worker secret:put FITBIT_SUBSCRIBER_VERIFY < /secure/subscriber-verify` and re-trigger verification.

**5b. Register the `sleep` / `activities` / `body` subscriptions.** Pass an access token
(printed by `pnpm bootstrap`) and the **Subscriber ID** from the portal:

```sh
FITBIT_ACCESS_TOKEN=<access_token from bootstrap> \
FITBIT_SUBSCRIBER_ID=<subscriber id from dev.fitbit.com> \
pnpm subscribe
```

This is idempotent — re-running it against the same subscription IDs is a no-op on Fitbit's side.

The first webhook delivery (within minutes of your next watch sync) populates the dashboard and
exposes `/metrics`. Heart-rate intraday and device info still arrive via cron on their own
cadence.

## Usage

After deployment the Worker URL (`https://<name>.workers.dev`) serves:

| Path | What |
| :-- | :-- |
| `/` | Svelte dashboard (latest cards + devices) |
| `/#history` | Metric history with daily / intraday toggle |
| `/api/vitals/latest` | Latest intraday + daily values + devices (JSON) |
| `/api/vitals/daily?metric=…&from=YYYY-MM-DD&to=YYYY-MM-DD` | Daily series |
| `/api/vitals/intraday?metric=…&date=YYYY-MM-DD` | Intraday samples for a given day (7-day retention) |
| `/metrics` | Prometheus exposition (see `docs/metrics.md`) |
| `/webhook/fitbit` | Fitbit Subscription notification receiver (signed) + verification challenge |
| `/healthz` | Liveness probe |

Point Prometheus at `/metrics` with a 30–60 s scrape interval — scrape frequency and Fitbit
pull frequency are independent.

### Upgrading an existing (cron-only) deployment to webhook-first

If you deployed a pre-webhook version of this Worker, migrate without downtime. D1 / R2 /
`auth_tokens` are untouched. The order matters: the Worker must be live with `/webhook/fitbit`
*before* you register the endpoint URL on Fitbit's side, otherwise Fitbit's verification GET
will hit the old worker (no such route → 404 → endpoint marked unverified). Set
`CLOUDFLARE_ACCOUNT_ID` for all remote cf resource commands below; replace the explicit
D1 ID if you use a different database.

**1. Create a Subscriber on the Fitbit side — without an endpoint URL**

[dev.fitbit.com/apps](https://dev.fitbit.com/apps) → your app → **Subscriber Endpoints** →
create a new Subscriber and **leave the endpoint URL field empty for now**. Copy the issued
**Verification Code** and **Subscriber ID** (numeric). Filling the URL at this stage would
trigger Fitbit's verification immediately against your still-old Worker, which would fail.

**2. Add the new secret and deploy the new Worker**

```sh
git pull
cd apps/worker
pnpm exec cf workers secrets update FITBIT_SUBSCRIBER_VERIFY --worker fitbit-vital-monitor --type secret_text < /secure/subscriber-verify
cd ../..
pnpm deploy:worker
```

`cloudflare.config.ts` cron schedules are unchanged at the time-slot level (`*/15`, `0 *`, `0 23`,
`0 */4`); the deploy just swaps each handler for its slimmed-down replacement and exposes
`/webhook/fitbit`. The secret takes effect immediately for new requests — no second deploy
needed.

**3. Add the endpoint URL → Fitbit verifies → register Subscriptions**

Back in the Fitbit Developer portal, edit the Subscriber from step 1 and set the endpoint URL
to `https://<your-worker>.workers.dev/webhook/fitbit`. Fitbit sends a verification GET against
the now-live Worker — the endpoint should turn green / **Verified**. If it stays red, the
secret value doesn't match the portal's Verification Code; re-set it with
`pnpm --filter @fitbit-vital-monitor/worker secret:put FITBIT_SUBSCRIBER_VERIFY < /secure/subscriber-verify`
and re-trigger verification from the portal.

Then fetch the current access token from D1 and register the per-collection subscriptions
(idempotent):

```sh
ACCESS_TOKEN=$(pnpm --filter @fitbit-vital-monitor/worker exec cf d1 query \
  da06585e-d2c6-42ee-b2cc-4e2f125be900 --sql "SELECT access_token FROM auth_tokens WHERE id=1" \
  | jq -er '.[0].results[0].access_token')

FITBIT_ACCESS_TOKEN="$ACCESS_TOKEN" \
FITBIT_SUBSCRIBER_ID=<subscriber id from Fitbit portal> \
pnpm subscribe

unset ACCESS_TOKEN
```

Tail the Worker (`pnpm --filter @fitbit-vital-monitor/worker exec cf observability tail --worker fitbit-vital-monitor`) and sync your
watch — you should see `POST /webhook/fitbit 204` lines as `activities`/`sleep`/`body`
notifications arrive.

> **Rollback**: `git checkout` the previous commit and re-deploy. The Subscription registrations
> remain on Fitbit's side; notifications hit the old worker and 404 harmlessly. To purge them,
> `DELETE /1/user/-/{collection}/apiSubscriptions/{id}.json` against Fitbit (small edit to
> `scripts/subscribe.ts`).

### Backfilling intraday data

When the high-frequency cron misses a window (CPU limit, deploy outage, transient
failure) and the gap is still inside Fitbit's 7-day intraday retention, replay it
through `INSERT OR IGNORE`:

```sh
# Required for remote D1 access, including the token read in dry-run mode.
export CLOUDFLARE_ACCOUNT_ID=<your-cloudflare-account-id>

# Dry-run: reads the token and fetches Fitbit samples, prints SQL, writes nothing.
pnpm backfill:intraday -- --date 2026-04-19 --from 20:00

# Apply for real:
pnpm backfill:intraday -- --date 2026-04-19 --from 20:00 --apply
```

The script reads the current `access_token` from D1, calls Fitbit's 1-minute
intraday endpoint, filters to `[--from, --to]` (local time in `--tz`, default
`Asia/Tokyo` / full day) and writes via `cf d1 raw <database-id> --batch @<file.json>`.
The script uses the explicit D1 ID `da06585e-d2c6-42ee-b2cc-4e2f125be900`; update it when
using a different database. The JSON batch is stored in a temporary mode-0600 file and
removed afterward. Existing rows are no-ops thanks to the
`UNIQUE(metric_type, timestamp)` constraint. cf D1 commands are remote by default; the
backfill script's dry run skips the write but still reads the current remote OAuth token.

### Re-bootstrapping

If the `auth_tokens` row is lost, Fitbit revokes consent, or the Worker is idle long enough for
the `refresh_token` to expire: re-run `pnpm bootstrap`, overwrite `FITBIT_REFRESH_TOKEN_SEED`,
then delete the `auth_tokens` row so the Worker falls back to the new seed on the next cron
tick.

```sh
pnpm --filter @fitbit-vital-monitor/worker exec cf d1 query \
  da06585e-d2c6-42ee-b2cc-4e2f125be900 --sql "DELETE FROM auth_tokens"
```

If consent was revoked, the Subscription registrations on Fitbit's side are dropped too — re-run
`pnpm subscribe` after the new bootstrap completes.

## Development

### Local dev server

Two terminals — Vite proxies `/api/*` and `/metrics` to `cf dev`:

```sh
# Terminal 1: Worker on :8787
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
# fill in FITBIT_CLIENT_ID / FITBIT_CLIENT_SECRET / FITBIT_REFRESH_TOKEN_SEED / FITBIT_SUBSCRIBER_VERIFY
pnpm --filter @fitbit-vital-monitor/worker d1:migrate:local
pnpm dev:worker

# Terminal 2: Svelte GUI on :5173 with HMR
pnpm dev:gui
```

Crons don't fire automatically in `cf dev`. Open the Local Explorer at
`http://localhost:8787/cdn-cgi/local/explorer` to invoke the configured scheduled triggers:
`*/15 * * * *` (heart-rate intraday), `0 * * * *` (devices), `0 23 * * *`
(daily fallback, 08:00 JST), and `0 */4 * * *` (R2 archive sweep).

Webhook notifications can't be exercised against `localhost` — Fitbit pushes to a public URL.
Two options for testing:

- **Tunnel**: expose `cf dev` via [`cloudflared tunnel`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) and temporarily point your Subscriber Endpoint at the tunnel URL.
- **Replay locally**: copy a real signed payload (or sign one with `apps/worker/src/fitbit/webhook-signature.ts`) and `curl` it at `http://localhost:8787/webhook/fitbit` with the `X-Fitbit-Signature` header.

### Checks

```sh
pnpm lint        # biome
pnpm typecheck   # tsc on worker + scripts + svelte-check on gui
pnpm test        # Worker unit/runtime tests + synthetic backfill CLI regression tests
```

The worker package has two test suites:

- `test:unit` — Node tests backed by an in-memory fake D1 (better-sqlite3) and fake R2.
- `test:workers` — real Workers runtime via `@cloudflare/vitest-plugin` (miniflare), loading
  `cloudflare.config.ts` with explicit synthetic secrets and local D1 migrations.

The scripts package also tests the backfill CLI's dry-run/apply command construction, cf raw
response parsing, protected batch file cleanup, and failure cases without contacting remote
services. Its `--apply` test mocks the subprocess boundary; it never writes production data.

### CI/CD

[`.github/workflows/ci-cd.yml`](./.github/workflows/ci-cd.yml) verifies pushes to `main` and
PRs targeting `main` using Node 24 LTS. It installs the pinned dependencies, lints, type-checks,
builds the GUI, runs both test suites, runs `cf build`, and validates the build with
`cf deploy --prebuilt --dry-run` without Cloudflare credentials.

On `main`, a separate job downloads that exact Build Output Specification artifact, applies
D1 migrations with `cf d1 migrations apply <database-id> --dir ../../migrations`, and runs
`cf deploy --prebuilt`. Only the migration and deploy steps receive Cloudflare credentials.
`CF_SEND_TELEMETRY=false` is set for the workflow. The `d1_migrations` table remains compatible
with Wrangler's migration history; existing migrations are not re-applied.

Required GitHub repository secrets:

| Secret | How to obtain |
| :-- | :-- |
| `CLOUDFLARE_API_TOKEN` | [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens) → **Create Token** → use the "Edit Cloudflare Workers" template, then add **D1 : Edit** and **R2 Storage : Edit** on the same account. (The newer R2 SQL / R2 Data Catalog permissions are not required.) |
| `CLOUDFLARE_ACCOUNT_ID` | Shown in the Cloudflare dashboard sidebar. Required explicitly for remote resource commands. |

Fitbit secrets (`FITBIT_CLIENT_ID` / `FITBIT_CLIENT_SECRET` / `FITBIT_REFRESH_TOKEN_SEED` /
`FITBIT_SUBSCRIBER_VERIFY`) are **not** managed by CI — they live as Worker Secrets and are
untouched by `cf deploy` unless explicitly supplied through `--secrets-file`.

## Troubleshooting

**Fitbit returns `403 PERMISSION_DENIED` on intraday endpoints.** Your app is not registered
as `Personal`. Open [dev.fitbit.com/apps](https://dev.fitbit.com/apps) → your app → set
**OAuth 2.0 Application Type** to `Personal` and save. Existing tokens keep working after the
change.

**No pending migrations on first `d1:migrate:remote`.** The `d1_migrations` metadata table
already records the files. Verify from `apps/worker` with
`pnpm exec cf d1 query da06585e-d2c6-42ee-b2cc-4e2f125be900 --sql "SELECT name FROM d1_migrations"`.
`cf d1 migrations apply` is remote by default; always add `--local` for local development.
Local scripts use `.cloudflare/state`, shared with `cf dev`.

**cf cannot find a resource or asks for an account.** Export `CLOUDFLARE_ACCOUNT_ID` before
remote D1, R2, or secret commands. cf resource commands use IDs (not D1 binding names) and do
not infer the account from the project configuration.

**cf build asks for Wrangler.** Keep `wrangler` installed in `apps/worker/node_modules`;
cf uses it as the bundler, while `wrangler.config.ts` provides its build settings. Build the
GUI first (`pnpm build:gui`) so the assets directory exists.

**Dashboard shows empty `intraday` but `daily` is populated.** The Fitbit cloud hasn't received
any new 1-minute samples since the last watch sync — this is normal and resolves at the next
watch↔phone↔cloud sync (~15 min cadence).

**Nothing happens after deploy.** Cron triggers fire on their own schedule — `*/15` at the next
`:00 / :15 / :30 / :45`. Check `pnpm --filter @fitbit-vital-monitor/worker exec cf observability tail --worker fitbit-vital-monitor`
for live logs.

**Webhook isn't pushing.** Confirm in the Fitbit Developer portal that the Subscriber Endpoint
URL points at `https://<your-worker>.workers.dev/webhook/fitbit` and shows a green
**Verified** status. If it's red, the verification challenge failed — check that
`FITBIT_SUBSCRIBER_VERIFY` matches the *Verification Code* shown in the portal exactly. After
fixing, re-trigger verification from the portal. Then run `pnpm subscribe` to (re)register the
collection-level subscriptions.

**Webhook returns 401.** The signature check rejected the request — usually `FITBIT_CLIENT_SECRET`
in the Worker doesn't match the OAuth app credentials Fitbit signs with. Re-set the secret with
`pnpm --filter @fitbit-vital-monitor/worker secret:put FITBIT_CLIENT_SECRET < /secure/client-secret`.

## License

MIT. See [`LICENSE`](./LICENSE).
