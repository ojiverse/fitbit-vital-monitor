import { SELF, applyD1Migrations, env } from "cloudflare:test";
import { beforeAll, expect, it } from "vitest";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.prepare("INSERT INTO vitals_daily (date, metric_type, value) VALUES (?, ?, ?)")
    .bind("2026-12-04", "steps", 321)
    .run();
  await env.ARCHIVE.put(
    "archive/2026-12-04.jsonl",
    JSON.stringify({
      metricType: "heart_rate",
      timestamp: "2026-12-04T02:57:00Z",
      value: 70,
    }),
  );
});

function rpc(method: string, params: Record<string, unknown> = {}, extra: HeadersInit = {}) {
  return SELF.fetch("https://vital.oldbigbuddha.dev/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
      ...extra,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

it("runs tools/list and every tool under workerd against local D1 and R2 without auth", async () => {
  const list = await rpc("tools/list");
  expect(list.status).toBe(200);
  expect((await list.json<{ result: { tools: unknown[] } }>()).result.tools).toHaveLength(5);
  const cases = [
    ["get_latest_vitals", {}],
    ["get_daily_series", { metric: "steps", from: "2026-12-04", to: "2026-12-04" }],
    ["get_intraday_series", { metric: "heart_rate", date: "2026-12-04" }],
    ["get_sleep_sessions", { from: "2026-12-04", to: "2026-12-04" }],
    ["get_collection_status", {}],
  ] as const;
  for (const [name, args] of cases) {
    const response = await rpc("tools/call", { name, arguments: args });
    expect(response.status).toBe(200);
    const body = await response.json<{
      error?: unknown;
      result: {
        isError?: boolean;
        structuredContent: {
          timezone: string;
          points: { value: number }[];
          coverage: { sampleCount: number };
        };
      };
    }>();
    expect(body.error).toBeUndefined();
    expect(body.result.isError).not.toBe(true);
    expect(body.result.structuredContent.timezone).toBe("Asia/Tokyo");
    if (name === "get_daily_series")
      expect(body.result.structuredContent.points[0]?.value).toBe(321);
    if (name === "get_intraday_series")
      expect(body.result.structuredContent.coverage.sampleCount).toBe(1);
  }
});

it("rejects untrusted Host and Origin without adding CORS", async () => {
  expect((await SELF.fetch("https://evil.example/mcp", { method: "POST" })).status).toBe(404);
  const bad = await rpc("tools/list", {}, { Origin: "https://evil.example" });
  expect(bad.status).toBe(403);
  expect(bad.headers.get("Access-Control-Allow-Origin")).toBeNull();
  expect((await rpc("tools/list", {}, { Origin: "null" })).status).toBe(403);
  expect((await rpc("tools/list", {}, { Origin: "https://chatgpt.com" })).status).toBe(200);
  expect((await SELF.fetch("https://vital.oldbigbuddha.dev/mcp")).status).toBe(405);
});

it("caps actual streamed body bytes, including requests without Content-Length", async () => {
  const response = await SELF.fetch("https://vital.oldbigbuddha.dev/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(" ".repeat(32768)));
        controller.enqueue(new TextEncoder().encode(" ".repeat(32769)));
        controller.close();
      },
    }),
  });
  expect(response.status).toBe(413);
});

it("rejects legacy batches so one request cannot multiply archive reads", async () => {
  const response = await SELF.fetch("https://vital.oldbigbuddha.dev/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get_intraday_series",
          arguments: { metric: "heart_rate", date: "2026-12-04" },
        },
      },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    ]),
  });
  expect(response.status).toBe(400);
  expect(await response.text()).toContain("one JSON-RPC message");
});

it("returns 429 after exhausting the real Cloudflare rate-limit binding", async () => {
  for (let i = 0; i < 60; i++) await env.MCP_RATE_LIMIT.limit({ key: "public-mcp" });
  const response = await rpc("tools/list");
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("60");
});
