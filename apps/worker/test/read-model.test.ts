import { createReadModel, extractSleepStages } from "@fitbit-vital-monitor/read-model";
import { expect, it } from "vitest";
import { recordFailure, recordSuccess } from "../src/db/collector-status";
import { upsertDaily } from "../src/db/vitals";
import { UpstreamError } from "../src/google-health/errors";
import { createFakeEnv } from "./helpers/fake-env";

it("returns typed domain values alongside the unchanged raw rows", async () => {
  const env = createFakeEnv();
  const now = new Date("2026-12-04T16:00:00Z");
  await upsertDaily(env.DB, "2026-12-04", "steps", 100);
  await upsertDaily(env.DB, "2026-12-02", "sleep_duration", 200, { legacy: true });
  await recordSuccess(env.DB, "steps", "private", "v1", now);
  await recordFailure(
    env.DB,
    "sleep",
    new UpstreamError("transient", 503, "INTERNAL_ERROR"),
    "private",
    "v1",
    now,
  );
  const model = createReadModel({ db: env.DB, timezone: env.USER_TIMEZONE, now: () => now });
  const latest = await model.latest();
  expect(latest.daily.find((row) => row.metric === "steps")).toEqual({
    metric: "steps",
    value: 100,
    observedAt: "2026-12-04",
    freshness: { level: "fresh", ageSeconds: 86400 },
  });
  expect(latest.daily.find((row) => row.metric === "sleep_duration")?.freshness).toEqual({
    level: "unavailable",
    reason: "upstream_error",
    ageSeconds: 259200,
  });
  expect(latest.raw.daily.find((row) => row.metricType === "sleep_duration")?.meta).toBe(
    '{"legacy":true}',
  );
  expect(JSON.stringify(latest)).not.toContain("private");
  expect((await model.collectionStatus()).generatedAt).toBe(now.toISOString());
  expect(
    (await model.collectionStatus()).sources.find((s) => s.source === "sleep")?.nextAttemptAfter,
  ).toBe("2026-12-04T16:15:00.000Z");
  expect(await model.dailySeries("unknown", "2026-12-01", "2026-12-05")).toEqual([]);
  expect(
    await model.intradaySeries("heart_rate", "2026-12-04T00:00:00Z", "2026-12-05T00:00:00Z", {
      archive: false,
    }),
  ).toEqual([]);
});

it("tolerates absent, corrupt, and Fitbit-era sleep metadata", () => {
  for (const meta of [null, "{", "null", "{}", '{"levels":{"summary":{}}}'])
    expect(extractSleepStages(meta)).toEqual([]);
  expect(extractSleepStages('{"stages":{"deep":60}}')).toEqual([{ stage: "deep", seconds: 60 }]);
});
