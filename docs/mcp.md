# Public MCP interface

`https://vital.oldbigbuddha.dev/mcp` (also `.net`) is a **public, read-only** MCP endpoint. No authentication, Cloudflare Access application, JWT, bearer token or OAuth setup is required. Measurements are already public through REST and the GUI. Connecting an AI client sends these measurements to that provider, where they can appear in conversation history and logs. This is not a medical device.

## ChatGPT developer mode

1. In ChatGPT on the web, open **Settings → Apps → Advanced settings** and enable **Developer mode**. Availability depends on your plan and workspace administrator.
2. Create an app for the remote MCP server, give it a name, and enter `https://vital.oldbigbuddha.dev/mcp` as the server URL.
3. Select **No authentication**. The transport is **streaming HTTP** (MCP Streamable HTTP), not the legacy SSE endpoint transport.
4. Add the app to a conversation and ask it to list the available tools, then ask for the latest measurements or a specific day's heart rate. If the client warns about an unverified app, review the public-data implications before proceeding.

The server uses stateless JSON replies over Streamable HTTP; a persistent SSE connection is not needed. It supports modern MCP 2026-07-28 requests and the SDK's stateless legacy initialize flow. `GET` and `DELETE /mcp` return 405; use POST for JSON-RPC. There are no write tools, prompts or sessions.

OpenAI documentation checked on 2026-12-06:
- [Developer mode](https://platform.openai.com/docs/guides/developer-mode): streaming HTTP and no-auth remote MCP apps are supported.
- [Build an MCP server](https://developers.openai.com/apps-sdk/build/mcp-server/): expose a remote Streamable HTTP endpoint. ChatGPT's remote connection is server-to-server; browser CORS is not required. No fixed Origin header is documented as required.

## Tools and catalog

| Tool | Inputs and limits |
| :-- | :-- |
| `get_latest_vitals` | Optional metric filter; values, units, observation times, freshness and device status |
| `get_daily_series` | A daily metric, inclusive local dates `from` and `to`, at most 366 days |
| `get_intraday_series` | `heart_rate`, one local `date`, optional `resolutionMinutes` 1, 5 (default), 15 or 60; at most 1,440 buckets |
| `get_sleep_sessions` | Wake-up dates `from` and `to`, at most 31 days; `includeSegments` only for ranges up to 7 days |
| `get_collection_status` | No arguments; collector health and the distinction between delayed and unavailable data |

`fitbit-vital-monitor://catalog` is an `application/json` resource describing units, date semantics and historical Fitbit differences. Tool results include `generatedAt` and `timezone` (`Asia/Tokyo` in this deployment). Daily dates use that timezone; sleep dates are wake-up dates. Invalid inputs return actionable tool errors; storage failures do not disclose database diagnostics. Delayed data means the collector is healthy but the device/upstream has nothing newer, not that collection has failed.

## Request and cost limits

- POST bodies are limited to **65,536 bytes**, including streamed bodies without Content-Length. Larger bodies return 413.
- The request URL Host must be `vital.oldbigbuddha.dev`, `vital.oldbigbuddha.net`, `localhost` or `127.0.0.1` (the last two are for local development). Other hosts, including workers.dev, return 404. The collector preserves the original URL while forwarding, so both custom domains work before operator cutover.
- Origin-less server requests are allowed. A present Origin must exactly equal the request's origin, `https://chatgpt.com`, or `https://chat.openai.com`; other origins, including `null`, return 403. `/mcp` sends no CORS headers. Existing REST and metrics CORS is unchanged.
- The Cloudflare rate-limit binding allows **60 POST requests per 60 seconds per Cloudflare location**, shared by all callers, including initialize, list and tool calls. Excess requests return 429 with `Retry-After: 60`. A shared key, rather than an IP key, bounds cost even if source IPs rotate; a public caller can consume the shared allowance. This is an approximate per-location limiter, not a global billing cap or abuse protection across all locations.
- JSON-RPC batches (including legacy batches) are rejected with 400: send one message per POST so a request cannot multiply the storage budget.
- Only `get_intraday_series` reads R2: one local day intersects at most **two UTC archive objects in Asia/Tokyo**. There is no R2 listing, write or retry. Other tools make zero R2 calls. D1 wins when live and archived samples overlap. At continuous use from one location, 60 calls/minute × 2 gets is about 5.36 million Class B operations per 31 days, below R2's 10 million/month free allowance, before other bucket usage. Multi-location abuse and other applications can exceed the free tier; monitor usage. If changing timezone, DST can require three objects for a long civil day.

R2 does not offer a read-only Worker binding setting. Web exposes only `Pick<R2Bucket, "get">` in its environment and the read-model guard checks for write paths. D1 is likewise SELECT-only by code boundary, not by a permission-level binding. The web Worker has no Google credentials, TokenStore or collection triggers.

## Local verification

Run `pnpm build:gui`, `pnpm test` and `pnpm typecheck` with Node 24. Web runtime tests use local D1/R2 and the actual Cloudflare rate-limit binding under workerd. They list tools, call every tool, verify archived data, reject untrusted Host/Origin, and exercise 413 and 429. Successful tools/list and tools/call under workerd also prove the SDK's workerd validator path runs without dynamic code generation. No production data or writes are needed.
