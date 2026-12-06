# MCP read-only module (S4)

This change provides a server factory, **not an HTTP route**. Until S5 mounts it in the web Worker, `/mcp` is not available. The temporary location is `apps/worker/src/mcp/` so the module can be developed independently of the Worker split. S5 should move it (and its tests/dependencies) into `apps/web`, without importing collector modules.

## Integration contract

```ts
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createReadModel } from "@fitbit-vital-monitor/read-model";
import { createVitalsMcpServer } from "./mcp";

const readModel = createReadModel({
  db: env.DB,
  archive: env.ARCHIVE,
  timezone: env.USER_TIMEZONE,
});
const handler = createMcpHandler(
  () => createVitalsMcpServer(readModel, {
    timezone: env.USER_TIMEZONE,
    now: () => new Date(),
  }),
  { legacy: "stateless", responseMode: "json", maxRequestBodySize: 65536 },
);
// S5 calls handler.fetch(request) only after origin and rate-limit checks.
```

The SDK is pinned to `@modelcontextprotocol/server@2.4.0`. The temporary worker package imports Zod 4 through `zod4` (`npm:zod@4.3.6`) so the collector's Zod 3 schemas remain unchanged. The web package can retain that alias or use its own Zod 4 dependency when moving the module. The read model needs only D1 SELECT and R2 `get`; MCP does not hold Google credentials or trigger collection.

The owner chose **public MCP without authentication**, consistent with the already public REST and GUI interfaces. This replaces the architecture proposal's Access/OAuth recommendation. Routing, origin checks, request-size limits and rate limiting are S5 work; the server factory does not provide those protections itself. No deployment or production data access is part of S4.

## Tools and resource

All tools declare object input/output schemas and `readOnlyHint`, `idempotentHint`, `destructiveHint: false`, and `openWorldHint: false`. Results contain `generatedAt` and `timezone`, `structuredContent`, and one text block with the same JSON. Argument violations return `isError: true`; storage failures return a generic temporary-unavailability message without exception details. Unknown tool names remain SDK JSON-RPC errors.

| Tool | Inputs and limits | Interpretation |
| --- | --- | --- |
| `get_latest_vitals` | Optional `metrics` enum array, at most the catalog size. | Observed values, units, kind, age/freshness, collector health and device sync. Omitted measurements are not zeros. |
| `get_daily_series` | Daily `metric`, inclusive `from` and `to`, at most 366 days. | Civil dates in the configured timezone; sleep uses wake-up dates. Coverage counts stored points. Freshness describes the latest stored measurement, not the historical window. |
| `get_intraday_series` | `metric: "heart_rate"`, one local civil `date`, optional `resolutionMinutes: 1, 5, 15, 60` (default 5). | Merges D1 and archived UTC-day JSONL, deduplicating equivalent instants with D1 winning. UTC-aligned buckets contain average, minimum, maximum and sample count. Coverage counts raw samples; freshness describes the newest returned sample. Maximum 1,440 buckets; a 25-hour DST day requires resolution 5 or coarser. |
| `get_sleep_sessions` | Inclusive wake-up `from` and `to`, at most 31 days; optional `includeSegments` reduces the maximum to 7 days. | Session boundaries are UTC instants; stage/segment durations are seconds. Unknown Fitbit-era metadata yields null stages. Rows without usable boundaries are omitted, not fabricated. Freshness describes the latest sleep measurement. |
| `get_collection_status` | No arguments. | Source health, machine-code error reasons from an explicit public allowlist (other reasons become `UPSTREAM_ERROR`), token expiry metadata, device sync, and delayed/unavailable explanation. No token values or device IDs. |

`fitbit-vital-monitor://catalog` is an `application/json` resource with metric units, kinds, date semantics and the definition differences documented in `docs/metrics.md`. There are no prompts. This service is not a medical device.

## Archive cost bounds

The public tool deliberately retains the design's **one civil day per call**, stricter than the owner's maximum of 14 days. It can read data older than D1's seven-day retention. It fetches each intersecting UTC archive object once, sequentially, without listing, retries or writes. An ordinary 24-hour local day needs at most **two R2 GETs**; the conservative DST/non-hour-offset worst case is **three GETs per tool call**. Empty/missing archive objects still count toward the request bound. Responses contain only the requested metric/window. At one-minute resolution a normal day has at most 1,440 samples/buckets; the collector stores minute rollups.

The read model independently rejects archive windows longer than 14 elapsed days **before any storage operation**. That lower-level maximum requires at most **15 GETs**, including partial UTC days. REST continues to use `archive: false` and its existing SELECT-only behavior.

R2 Standard's free tier currently includes 10 million Class B operations/month. GET is Class B. At three GETs/call this allows approximately 3.33 million calls/month **only if no other Class B usage consumes the budget**. A per-call cap alone cannot guarantee zero charges on an unlimited public endpoint; S5 must rate-limit aggregate traffic and the operator must account for collector/other usage. For example, a globally enforced 60 calls/minute budget over 31 days would permit at most 8,035,200 GETs/month at the conservative bound. A per-location Cloudflare limiter is not a global billing hard cap. Infrequent Access has no free tier and must not be used for this requirement.

## ChatGPT compatibility check

OpenAI documentation checked on 2026-12-06:

- [Developer mode](https://developers.openai.com/api/docs/guides/developer-mode) explicitly supports streaming HTTP and **No authentication**. The intended setup is a custom MCP app/connector in developer mode with the stable HTTPS `/mcp` URL and No authentication selected. Available plans/workspace settings can restrict developer mode; these are client/operator prerequisites.
- [Build an MCP server](https://developers.openai.com/apps-sdk/build/mcp-server) accepts data-only tools without UI, recommends output schemas and useful `structuredContent`/`content`, and uses read-only/open-world annotations for model safety behavior. These five snake_case tools use object-root schemas, named properties and enum arguments; there are no UI resources, elicitation requirements, custom credentials or server-initiated requests.
- [Building MCP servers for plugins and API integrations](https://developers.openai.com/api/docs/mcp) requires standard `search` and `fetch` shapes for **deep research/company knowledge compatibility**, not arbitrary developer-mode tool use. This server intentionally has five domain-specific tools instead. It is **not a company knowledge/deep research connector**. Adding search/fetch is a separate product decision, not something to fake by renaming vitals tools.

The handler tests exercise both legacy initialization/tool calls (needed by clients using 2025 revisions) and 2026-07-28 per-request metadata. Modern requests also need matching `Mcp-Method` and, where applicable, `Mcp-Name` headers; the SDK enforces those. ChatGPT's actual negotiated revision is not assumed. No live ChatGPT connection was tested because the route is not mounted/deployed in S4. An end-to-end ChatGPT developer-mode connection remains an S5/operator check.

Cost reference: [Cloudflare R2 pricing](https://developers.cloudflare.com/r2/pricing/) (checked 2026-12-06).
