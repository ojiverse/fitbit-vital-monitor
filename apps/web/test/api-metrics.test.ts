import { METRIC_SOURCES } from "@fitbit-vital-monitor/contract";
import type { MetricType } from "@fitbit-vital-monitor/contract";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { recordFailure, recordSuccess } from "../../worker/src/db/collector-status";
import { insertIntradaySamples, upsertDaily } from "../../worker/src/db/vitals";
import { UpstreamError } from "../../worker/src/google-health/errors";
import { addDays, todayInTimezone } from "../../worker/src/util/time";
import { createFakeEnv } from "../../worker/test/helpers/fake-env";
import { metricsApp } from "../src/api/metrics";
import type { HonoEnv } from "../src/types";

function buildApp() {
  const app = new Hono<HonoEnv>();
  app.route("/metrics", metricsApp);
  return app;
}

describe("GET /metrics", () => {
  it("returns Prometheus exposition with the expected content type", async () => {
    const env = createFakeEnv();
    await insertIntradaySamples(env.DB, [
      { timestamp: "2024-06-15T11:55:00.000Z", metricType: "heart_rate", value: 72 },
    ]);
    await upsertDaily(env.DB, "2024-06-15", "steps", 8000);
    await env.DB.prepare("INSERT INTO rate_limit_state VALUES (1, 150, 140, ?, ?)")
      .bind(new Date().toISOString(), new Date().toISOString())
      .run();
    await env.DB.prepare("INSERT INTO oauth_state VALUES (1, ?, '', 'fingerprint', ?)")
      .bind("2024-06-15T20:00:00.000Z", new Date().toISOString())
      .run();
    await recordSuccess(
      env.DB,
      "steps",
      "fingerprint",
      "version",
      new Date("2024-06-15T12:00:00Z"),
    );
    await recordFailure(
      env.DB,
      "sleep",
      new UpstreamError("permanent", 403, "PERMISSION_DENIED"),
      "fingerprint",
      "version",
      new Date(),
    );
    const res = await buildApp().request("/metrics", {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type") ?? "").toContain("text/plain");
    const body = await res.text();
    expect(body).toContain("fitbit_heart_rate_bpm 72");
    expect(body).toContain("fitbit_steps_today 8000");
    expect(body).not.toContain("fitbit_api_rate_limit_");
    expect(body).toContain("fitbit_token_expires_at_timestamp_seconds 1718481600");
    expect(body).toContain('fitbit_collector_up{source="steps"} 1');
    expect(body).toContain('fitbit_collector_up{source="sleep"} 0');
    expect(body).toContain(
      'fitbit_collector_last_success_timestamp_seconds{source="steps"} 1718452800',
    );
  });

  it("includes sleep stages from the most recent sleep_duration meta", async () => {
    const env = createFakeEnv();
    const meta = {
      startIso: "2024-06-14T23:00:00.000Z",
      endIso: "2024-06-15T07:00:00.000Z",
      stages: { deep: 3600, light: 14400, rem: 7200, wake: 1800 },
    };
    // Seed for "yesterday" in the same timezone the handler queries against
    // (env.USER_TIMEZONE = Asia/Tokyo). Using UTC date arithmetic here makes
    // the assertion flaky between 15:00 UTC (= 00:00 JST next day) and
    // midnight UTC, when the test's "yesterday" lags the handler's by 1 day.
    const ymd = addDays(todayInTimezone(env.USER_TIMEZONE), -1);
    await upsertDaily(env.DB, ymd, "sleep_duration", 28800, meta);
    const res = await buildApp().request("/metrics", {}, env);
    const body = await res.text();
    expect(body).toContain('fitbit_sleep_stage_seconds{stage="deep"} 3600');
    expect(body).toContain('fitbit_sleep_stage_seconds{stage="rem"} 7200');
  });

  it("keeps the complete legacy metric family set except rate-limit gauges", async () => {
    const env = createFakeEnv();
    await insertIntradaySamples(env.DB, [
      { metricType: "heart_rate", timestamp: "2024-06-15T12:00:00.000Z", value: 72 },
    ]);
    for (const metric of Object.keys(METRIC_SOURCES) as MetricType[]) {
      if (metric !== "heart_rate")
        await upsertDaily(
          env.DB,
          todayInTimezone(env.USER_TIMEZONE),
          metric,
          1,
          metric === "sleep_duration" ? { stages: { deep: 60 } } : undefined,
        );
    }
    await env.DB.prepare(
      "INSERT INTO oauth_state VALUES (1, '2024-06-15T20:00:00.000Z', '', 'fingerprint', '2024-06-15')",
    ).run();
    await env.DB.prepare(
      "INSERT INTO devices VALUES ('test', 'TRACKER', 80, '2024-06-15T12:00:00Z', '2024-06-15T12:00:00Z')",
    ).run();
    await recordSuccess(
      env.DB,
      "steps",
      "fingerprint",
      "version",
      new Date("2024-06-15T12:00:00Z"),
    );
    const body = await (await buildApp().request("/metrics", {}, env)).text();
    const families = [...body.matchAll(/^# TYPE (\S+) gauge$/gm)].map((m) => m[1]).sort();
    expect(families).toMatchSnapshot();
  });

  it("tolerates an empty database", async () => {
    const env = createFakeEnv();
    const res = await buildApp().request("/metrics", {}, env);
    expect(res.status).toBe(200);
    // No metrics emitted but the response should still be well-formed text
    expect(res.headers.get("Content-Type") ?? "").toContain("text/plain");
  });
});
