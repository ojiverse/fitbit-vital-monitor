import { Hono } from "hono";
import { afterEach, expect, it, vi } from "vitest";
import { classifyCollectionFreshness, classifyFreshness } from "../../gui/src/lib/format";
import { recordSuccess } from "../../worker/src/db/collector-status";
import { upsertDevice } from "../../worker/src/db/devices";
import { insertIntradaySamples, upsertDaily } from "../../worker/src/db/vitals";
import { createFakeEnv } from "../../worker/test/helpers/fake-env";
import { metricsApp } from "../src/api/metrics";
import { vitalsApp } from "../src/api/vitals";
import type { HonoEnv } from "../src/types";

afterEach(() => vi.useRealTimers());

it("preserves complete REST bodies, metrics text, and dashboard freshness", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2024-06-15T12:00:00Z"));
  const env = createFakeEnv();
  await insertIntradaySamples(env.DB, [
    { metricType: "heart_rate", timestamp: "2024-06-15T11:55:00.000Z", value: 72 },
  ]);
  await upsertDaily(env.DB, "2024-06-15", "steps", 8000);
  await upsertDaily(env.DB, "2024-06-15", "sleep_duration", 28800, {
    startIso: "2024-06-14T23:00:00Z",
    endIso: "2024-06-15T07:00:00Z",
    stages: { deep: 3600, light: 14400, rem: 7200, wake: 1800 },
  });
  await upsertDevice(env.DB, {
    id: "dev1",
    type: "TRACKER",
    batteryLevel: 55,
    lastSyncAt: "2024-06-15T11:50:00Z",
  });
  await recordSuccess(env.DB, "steps", "private", "v1", new Date());
  const app = new Hono<HonoEnv>();
  app.route("/api/vitals", vitalsApp);
  app.route("/metrics", metricsApp);
  const responses = [];
  for (const url of [
    "/api/vitals/latest",
    "/api/vitals/daily?metric=steps&from=2024-06-14&to=2024-06-15",
    "/api/vitals/intraday?metric=heart_rate&date=2024-06-15",
    "/api/vitals/daily?metric=unknown&from=2024-06-14&to=2024-06-15",
    "/api/vitals/daily?from=bad&to=bad",
    "/api/vitals/intraday?metric=heart_rate&date=bad",
    "/metrics",
  ]) {
    const response = await app.request(url, {}, env);
    responses.push({
      url,
      status: response.status,
      contentType: response.headers.get("Content-Type"),
      body: await response.text(),
    });
  }
  expect(responses).toMatchInlineSnapshot(`
    [
      {
        "body": "{"intraday":[{"metricType":"heart_rate","timestamp":"2024-06-15T11:55:00.000Z","value":72}],"daily":[{"metricType":"sleep_duration","timestamp":"2024-06-15","value":28800,"meta":"{\\"startIso\\":\\"2024-06-14T23:00:00Z\\",\\"endIso\\":\\"2024-06-15T07:00:00Z\\",\\"stages\\":{\\"deep\\":3600,\\"light\\":14400,\\"rem\\":7200,\\"wake\\":1800}}"},{"metricType":"steps","timestamp":"2024-06-15","value":8000,"meta":null}],"devices":[{"id":"dev1","type":"TRACKER","batteryLevel":55,"lastSyncAt":"2024-06-15T11:50:00Z","updatedAt":"2024-06-15T12:00:00.000Z"}],"collection":{"sources":[{"source":"steps","state":"ok","lastSuccessAt":"2024-06-15T12:00:00.000Z","lastAttemptAt":"2024-06-15T12:00:00.000Z","errorStatus":null,"errorReason":null}],"metricSources":{"heart_rate":"heart-rate","heart_rate_resting":"daily-resting-heart-rate","hrv_rmssd":"daily-heart-rate-variability","hrv_deep_rmssd":"daily-heart-rate-variability","breathing_rate":"daily-respiratory-rate","spo2":"daily-oxygen-saturation","skin_temperature_relative":"daily-sleep-temperature-derivations","cardio_score":"daily-vo2-max","steps":"steps","distance":"distance","calories":"total-calories","floors":"floors","azm_fat_burn":"active-zone-minutes","azm_cardio":"active-zone-minutes","azm_peak":"active-zone-minutes","azm_total":"active-zone-minutes","sleep_duration":"sleep","sleep_efficiency":"sleep","sleep_score":"sleep","sleep_start":"sleep","sleep_end":"sleep","weight":"weight","body_fat":"body-fat","bmi":"weight"}}}",
        "contentType": "application/json",
        "status": 200,
        "url": "/api/vitals/latest",
      },
      {
        "body": "{"metric":"steps","points":[{"date":"2024-06-15","metricType":"steps","value":8000,"meta":null}]}",
        "contentType": "application/json",
        "status": 200,
        "url": "/api/vitals/daily?metric=steps&from=2024-06-14&to=2024-06-15",
      },
      {
        "body": "{"metric":"heart_rate","date":"2024-06-15","points":[{"timestamp":"2024-06-15T11:55:00.000Z","value":72}]}",
        "contentType": "application/json",
        "status": 200,
        "url": "/api/vitals/intraday?metric=heart_rate&date=2024-06-15",
      },
      {
        "body": "{"metric":"unknown","points":[]}",
        "contentType": "application/json",
        "status": 200,
        "url": "/api/vitals/daily?metric=unknown&from=2024-06-14&to=2024-06-15",
      },
      {
        "body": "{"error":"invalid_query","issues":[{"code":"invalid_type","expected":"string","received":"undefined","path":["metric"],"message":"Required"},{"validation":"regex","code":"invalid_string","message":"Invalid","path":["from"]},{"validation":"regex","code":"invalid_string","message":"Invalid","path":["to"]}]}",
        "contentType": "application/json",
        "status": 400,
        "url": "/api/vitals/daily?from=bad&to=bad",
      },
      {
        "body": "{"error":"invalid_query","issues":[{"validation":"regex","code":"invalid_string","message":"Invalid","path":["date"]}]}",
        "contentType": "application/json",
        "status": 400,
        "url": "/api/vitals/intraday?metric=heart_rate&date=bad",
      },
      {
        "body": "# HELP fitbit_heart_rate_bpm Current heart rate (bpm) from the most recent intraday sample.
    # TYPE fitbit_heart_rate_bpm gauge
    fitbit_heart_rate_bpm 72
    # HELP fitbit_sleep_duration_seconds Duration of the last main sleep session (s).
    # TYPE fitbit_sleep_duration_seconds gauge
    fitbit_sleep_duration_seconds 28800
    # HELP fitbit_steps_today Steps accumulated today.
    # TYPE fitbit_steps_today gauge
    fitbit_steps_today 8000
    # HELP fitbit_sleep_stage_seconds Seconds spent in each sleep stage during the last main sleep.
    # TYPE fitbit_sleep_stage_seconds gauge
    fitbit_sleep_stage_seconds{stage="deep"} 3600
    fitbit_sleep_stage_seconds{stage="light"} 14400
    fitbit_sleep_stage_seconds{stage="rem"} 7200
    fitbit_sleep_stage_seconds{stage="wake"} 1800
    # HELP fitbit_collector_up Whether the last collection attempt for a source succeeded (1 or 0).
    # TYPE fitbit_collector_up gauge
    fitbit_collector_up{source="steps"} 1
    # HELP fitbit_collector_last_success_timestamp_seconds Unix timestamp of the last successful collection for a source.
    # TYPE fitbit_collector_last_success_timestamp_seconds gauge
    fitbit_collector_last_success_timestamp_seconds{source="steps"} 1718452800
    # HELP fitbit_device_battery_percent Reported battery level (%) for each linked Fitbit device.
    # TYPE fitbit_device_battery_percent gauge
    fitbit_device_battery_percent{device_id="dev1",device_type="TRACKER"} 55
    # HELP fitbit_device_last_sync_timestamp_seconds Unix timestamp of the last sync for each linked Fitbit device.
    # TYPE fitbit_device_last_sync_timestamp_seconds gauge
    fitbit_device_last_sync_timestamp_seconds{device_id="dev1",device_type="TRACKER"} 1718452200
    # HELP fitbit_data_freshness_seconds Seconds since the most recent sample for a given metric was observed.
    # TYPE fitbit_data_freshness_seconds gauge
    fitbit_data_freshness_seconds{metric="heart_rate"} 300
    fitbit_data_freshness_seconds{metric="sleep_duration"} 43200
    fitbit_data_freshness_seconds{metric="steps"} 43200
    ",
        "contentType": "text/plain; version=0.0.4",
        "status": 200,
        "url": "/metrics",
      },
    ]
  `);
  expect(
    ["2024-06-15T11:55:00Z", "2024-06-15T11:00:00Z", "bad"].map((iso) => ({
      sample: classifyFreshness(iso, "intraday", new Date()),
      legacy: classifyCollectionFreshness(iso, "intraday", "heart_rate", undefined, new Date()),
    })),
  ).toMatchInlineSnapshot(`
    [
      {
        "legacy": {
          "ageSeconds": 300,
          "level": "live",
        },
        "sample": {
          "ageSeconds": 300,
          "level": "live",
        },
      },
      {
        "legacy": {
          "ageSeconds": 3600,
          "level": "fresh",
        },
        "sample": {
          "ageSeconds": 3600,
          "level": "fresh",
        },
      },
      {
        "legacy": {
          "ageSeconds": Infinity,
          "level": "unknown",
        },
        "sample": {
          "ageSeconds": Infinity,
          "level": "unknown",
        },
      },
    ]
  `);
});
