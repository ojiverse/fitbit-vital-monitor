import { createReadModel } from "@fitbit-vital-monitor/read-model";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { recordSuccess } from "../../worker/src/db/collector-status";
import { insertIntradaySamples, upsertDaily } from "../../worker/src/db/vitals";
import { createFakeEnv } from "../../worker/test/helpers/fake-env";
import { civilDayWindow, createVitalsMcpServer } from "../src/mcp";
import { envelope, outputs } from "../src/mcp/schemas";

const now = new Date("2026-12-04T03:00:00Z");
async function fixture(era: "modern" | "legacy", timezone = "Asia/Tokyo") {
  const env = createFakeEnv({ USER_TIMEZONE: timezone });
  await upsertDaily(env.DB, "2026-12-04", "steps", 321);
  await upsertDaily(env.DB, "2026-12-04", "sleep_duration", 7200, {
    startIso: "2026-12-03T20:00:00Z",
    endIso: "2026-12-03T22:00:00Z",
    stages: { deep: 1800, light: 1800, rem: 1800, wake: 1800 },
    segments: [{ startIso: "2026-12-03T20:00:00Z", seconds: 1800, level: "deep" }],
  });
  await upsertDaily(env.DB, "2026-12-03", "sleep_duration", 6000, { levels: { summary: {} } });
  await upsertDaily(env.DB, "2026-12-04", "sleep_efficiency", 75);
  await recordSuccess(env.DB, "steps", "private", "v1", now);
  await recordSuccess(env.DB, "heart-rate", "private", "v1", now);
  await insertIntradaySamples(env.DB, [
    { metricType: "heart_rate", timestamp: "2026-12-04T02:58:00.000Z", value: 60 },
    { metricType: "heart_rate", timestamp: "2026-12-04T02:59:00.000Z", value: 80 },
  ]);
  await env.ARCHIVE.put(
    "archive/2026-12-04.jsonl",
    [
      { metricType: "heart_rate", timestamp: "2026-12-04T02:58:00Z", value: 999 },
      { metricType: "heart_rate", timestamp: "2026-12-04T02:57:00Z", value: 70 },
      { metricType: "heart_rate", timestamp: "2026-12-05T00:00:00Z", value: 999 },
      { metricType: "steps", timestamp: "2026-12-04T02:58:00Z", value: 999 },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n"),
  );
  const model = createReadModel({
    db: env.DB,
    archive: env.ARCHIVE,
    timezone: env.USER_TIMEZONE,
    now: () => now,
  });
  const handler = createMcpHandler(
    () => createVitalsMcpServer(model, { timezone: env.USER_TIMEZONE, now: () => now }),
    {
      legacy: "stateless",
      responseMode: "json",
      maxRequestBodySize: 65536,
    },
  );
  async function rpc(method: string, params: Record<string, unknown> = {}) {
    const meta =
      era === "modern"
        ? {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          }
        : {};
    const response = await handler.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": era === "modern" ? "2026-07-28" : "2025-11-25",
          "Mcp-Method": method,
          ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
          ...(typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, ...meta } }),
      }),
    );
    const text = await response.text();
    expect(response.status, text).toBe(200);
    const result = JSON.parse(
      text.startsWith("event:") ? (text.split("data: ")[1]?.split("\n")[0] ?? "{}") : text,
    );
    return result;
  }
  if (era === "legacy") {
    const init = await rpc("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    expect(init.result.serverInfo.name).toBe("fitbit-vital-monitor");
  }
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await rpc("tools/call", { name, arguments: args })).result;
  return { env, model, rpc, call, handler };
}

describe.each(["modern", "legacy"] as const)("MCP %s HTTP", (era) => {
  it("advertises five read-only tools with object schemas and a catalog", async () => {
    const { rpc } = await fixture(era);
    const { result } = await rpc("tools/list");
    expect(result.tools).toHaveLength(5);
    for (const tool of result.tools) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.outputSchema.type).toBe("object");
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
        idempotentHint: true,
      });
    }
    expect((await rpc("resources/list")).result.resources[0].uri).toBe(
      "fitbit-vital-monitor://catalog",
    );
    const catalog = JSON.parse(
      (await rpc("resources/read", { uri: "fitbit-vital-monitor://catalog" })).result.contents[0]
        .text,
    );
    expect(
      catalog.metrics.find((m: { metric: string }) => m.metric === "heart_rate"),
    ).toMatchObject({ unit: "bpm", dateSemantics: "instant" });
    expect(catalog.historicalDifferences.length).toBeGreaterThan(3);
  });

  it("calls every tool and returns schema-valid structured and textual data", async () => {
    const { call } = await fixture(era);
    const cases = [
      ["get_latest_vitals", { metrics: ["steps"] }, outputs.latest],
      [
        "get_daily_series",
        { metric: "steps", from: "2026-12-03", to: "2026-12-04" },
        outputs.daily,
      ],
      ["get_intraday_series", { metric: "heart_rate", date: "2026-12-04" }, outputs.intraday],
      [
        "get_sleep_sessions",
        { from: "2026-12-03", to: "2026-12-04", includeSegments: true },
        outputs.sleep,
      ],
      ["get_collection_status", {}, outputs.status],
    ] as const;
    for (const [name, args, schema] of cases) {
      const result = await call(name, args);
      expect(result.isError).not.toBe(true);
      expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent);
      expect(schema.extend(envelope).safeParse(result.structuredContent).success).toBe(true);
      expect(result.structuredContent).toMatchObject({
        generatedAt: now.toISOString(),
        timezone: "Asia/Tokyo",
      });
    }
    const latest = (await call("get_latest_vitals", { metrics: ["steps"] })).structuredContent;
    expect(latest.measurements).toHaveLength(1);
    expect(latest.measurements[0]).toMatchObject({
      value: 321,
      collector: { state: "ok" },
      freshness: { level: "live" },
    });
    const daily = (
      await call("get_daily_series", { metric: "steps", from: "2026-12-03", to: "2026-12-04" })
    ).structuredContent;
    expect(daily.coverage).toEqual({ first: "2026-12-04", last: "2026-12-04", count: 1 });
    const intraday = (
      await call("get_intraday_series", { metric: "heart_rate", date: "2026-12-04" })
    ).structuredContent;
    expect(intraday.coverage.sampleCount).toBe(3);
    expect(intraday.buckets).toEqual([
      { start: "2026-12-04T02:55:00.000Z", avg: 70, min: 60, max: 80, samples: 3 },
    ]);
    const sleep = (
      await call("get_sleep_sessions", {
        from: "2026-12-03",
        to: "2026-12-04",
        includeSegments: true,
      })
    ).structuredContent;
    expect(sleep.sessions).toHaveLength(1);
    expect(sleep.sessions[0]).toMatchObject({
      efficiencyPercent: 75,
      segments: [{ start: "2026-12-03T20:00:00.000Z", seconds: 1800, stage: "deep" }],
    });
  });

  it.each([
    ["get_latest_vitals", { metrics: ["not_a_metric"] }],
    ["get_latest_vitals", { metrics: Array(25).fill("steps") }],
    ["get_daily_series", { metric: "steps", from: "2025-01-01", to: "2026-12-04" }],
    ["get_daily_series", { metric: "steps", from: "2026-12-04", to: "2026-12-03" }],
    ["get_daily_series", { metric: "heart_rate", from: "2026-12-04", to: "2026-12-04" }],
    ["get_daily_series", { metric: "steps", from: "2026-02-30", to: "2026-03-01" }],
    ["get_intraday_series", { metric: "steps", date: "2026-12-04" }],
    ["get_intraday_series", { metric: "heart_rate", date: "2026-12-04", resolutionMinutes: 2 }],
    ["get_intraday_series", { metric: "heart_rate", date: "2026-13-01" }],
    ["get_sleep_sessions", { from: "2026-01-01", to: "2026-02-01" }],
    ["get_sleep_sessions", { from: "2026-01-01", to: "2026-01-08", includeSegments: true }],
    ["get_sleep_sessions", { from: "2026-12-04", to: "2026-12-03" }],
  ])("returns tool-level errors for invalid %s inputs %j", async (name, args) => {
    const { call } = await fixture(era);
    const result = await call(name, args);
    expect(result.isError).toBe(true);
    expect(result.content[0].text.length).toBeGreaterThan(10);
  });

  it("accepts inclusive maximum ranges and all supported resolutions", async () => {
    const { call } = await fixture(era);
    for (const [name, args] of [
      ["get_daily_series", { metric: "steps", from: "2024-01-01", to: "2024-12-31" }],
      ["get_sleep_sessions", { from: "2026-01-01", to: "2026-01-31" }],
      ["get_sleep_sessions", { from: "2026-01-01", to: "2026-01-07", includeSegments: true }],
    ] as const)
      expect((await call(name, args)).isError).not.toBe(true);
    for (const resolutionMinutes of [1, 5, 15, 60]) {
      const result = await call("get_intraday_series", {
        metric: "heart_rate",
        date: "2026-12-04",
        resolutionMinutes,
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent.coverage.sampleCount).toBe(3);
      expect(result.structuredContent.buckets.length).toBeLessThanOrEqual(1440);
    }
  });

  it("requires coarser buckets for a 25-hour DST day", async () => {
    const { call } = await fixture(era, "America/New_York");
    const args = { metric: "heart_rate", date: "2026-11-01" };
    expect((await call("get_intraday_series", { ...args, resolutionMinutes: 1 })).isError).toBe(
      true,
    );
    expect((await call("get_intraday_series", { ...args, resolutionMinutes: 5 })).isError).not.toBe(
      true,
    );
  });

  it("exposes only allowlisted machine error reasons", async () => {
    const { model, call } = await fixture(era);
    const latest = await model.latest();
    const first = latest.collection.sources[0];
    if (!first) throw new Error("Missing fixture source");
    latest.collection.sources[0] = { ...first, errorReason: "PRIVATE diagnostic text" };
    vi.spyOn(model, "latest").mockResolvedValue(latest);
    const result = await call("get_collection_status");
    expect(result.structuredContent.sources[0].errorReason).toBe("UPSTREAM_ERROR");
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });

  it("serves archive-only historical data and hides R2 failures", async () => {
    const { env, call } = await fixture(era);
    await env.ARCHIVE.put(
      "archive/2020-01-01.jsonl",
      JSON.stringify({ metricType: "heart_rate", timestamp: "2020-01-01T01:00:00Z", value: 55 }),
    );
    const get = vi.spyOn(env.ARCHIVE, "get");
    const historical = await call("get_intraday_series", {
      metric: "heart_rate",
      date: "2020-01-01",
    });
    expect(historical.structuredContent.coverage.sampleCount).toBe(1);
    expect(historical.structuredContent.buckets[0].avg).toBe(55);
    expect(get).toHaveBeenCalledTimes(2);
    get.mockRejectedValueOnce(new Error("PRIVATE R2 DETAIL"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await call("get_intraday_series", { metric: "heart_rate", date: "2020-01-01" });
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toContain("PRIVATE");
    log.mockRestore();
  });

  it("handles missing data, storage failures, and unknown tools without data leaks", async () => {
    const { call, rpc, model } = await fixture(era);
    const empty = await call("get_daily_series", {
      metric: "weight",
      from: "2026-01-01",
      to: "2026-01-01",
    });
    expect(empty.structuredContent.coverage).toEqual({ first: null, last: null, count: 0 });
    expect(empty.structuredContent.freshness).toEqual({ level: "unknown", ageSeconds: null });
    expect((await rpc("tools/call", { name: "unknown", arguments: {} })).error).toBeDefined();
    vi.spyOn(model, "latest").mockRejectedValueOnce(new Error("PRIVATE DATABASE DETAIL"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await call("get_latest_vitals");
    expect(failed.isError).toBe(true);
    expect(JSON.stringify(failed)).not.toContain("PRIVATE");
    const entry = JSON.parse(log.mock.calls[0]?.[0] as string);
    expect(entry).toEqual({
      tool: "get_latest_vitals",
      outcome: "storage_error",
      durationMs: expect.any(Number),
    });
    log.mockRestore();
  });
});

it("converts local civil days using configured timezone and DST boundaries", () => {
  expect(civilDayWindow("2026-12-04", "Asia/Tokyo")).toEqual({
    from: "2026-12-03T15:00:00.000Z",
    to: "2026-12-04T15:00:00.000Z",
  });
  const { from, to } = civilDayWindow("2026-11-01", "America/New_York");
  expect(Date.parse(to) - Date.parse(from)).toBe(25 * 3600_000);
  expect(() => civilDayWindow("2011-12-30", "Pacific/Apia")).toThrow("does not exist");
});

it("reads archived history older than retention with bounded get calls and no duplicates", async () => {
  const { env, model } = await fixture("modern");
  await env.ARCHIVE.put(
    "archive/2020-01-01.jsonl",
    JSON.stringify({ metricType: "heart_rate", timestamp: "2020-01-01T01:00:00Z", value: 55 }),
  );
  const get = vi.spyOn(env.ARCHIVE, "get");
  expect(
    await model.intradaySeries("heart_rate", "2020-01-01T00:00:00Z", "2020-01-02T00:00:00Z", {
      archive: true,
    }),
  ).toEqual([{ timestamp: "2020-01-01T01:00:00.000Z", value: 55 }]);
  expect(get).toHaveBeenCalledTimes(1);
  await expect(
    model.intradaySeries("heart_rate", "2020-01-01T00:00:00Z", "2020-01-16T00:00:00Z", {
      archive: true,
    }),
  ).rejects.toThrow("14 days");
  expect(get).toHaveBeenCalledTimes(1);
});
