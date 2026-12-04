import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as backfill from "../src/cron/backfill";
import { runHighFrequency } from "../src/cron/high-frequency";
import { runHourly } from "../src/cron/hourly";
import worker from "../src/index";
import { fetchDevices, fetchHeight, fetchSleep, fetchWeight } from "../src/ingest/fetchers";
import { createFakeEnv } from "./helpers/fake-env";

const date = { year: 2026, month: 12, day: 4 };
const civil = { date };
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T03:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function mock(body: unknown) {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body)));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("Google Health collection", () => {
  it("re-polls minute-normalized HR and activity idempotently across the Tokyo boundary", async () => {
    const env = createFakeEnv();
    vi.spyOn(backfill, "oldestMissingDate").mockResolvedValue(null);
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("heart-rate")) {
        expect(JSON.parse(init.body as string).range.startTime).toBe("2026-12-03T15:00:00.000Z");
        return new Response(
          JSON.stringify({
            rollupDataPoints: [
              {
                startTime: "2026-12-03T15:00:15Z",
                endTime: "2026-12-03T15:01:15Z",
                heartRate: { beatsPerMinuteAvg: 65 },
              },
            ],
          }),
        );
      }
      return new Response(
        JSON.stringify({
          rollupDataPoints: [
            {
              civilStartTime: civil,
              civilEndTime: civil,
              steps: { countSum: "100" },
            },
          ],
        }),
      );
    });
    vi.stubGlobal("fetch", fetch);
    await runHighFrequency(env);
    await runHighFrequency(env);
    expect(fetch).toHaveBeenCalledTimes(12);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first()).toEqual({ n: 1 });
    expect(await env.DB.prepare("SELECT timestamp FROM vitals").first()).toEqual({
      timestamp: "2026-12-03T15:00:00.000Z",
    });
    expect(
      await env.DB.prepare("SELECT date, metric_type, value FROM vitals_daily").all(),
    ).toMatchObject({ results: [{ date: "2026-12-04", metric_type: "steps", value: 100 }] });
  });
  it("writes nothing for unworn days", async () => {
    const env = createFakeEnv();
    mock({ rollupDataPoints: [] });
    await runHighFrequency(env);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals_daily").first()).toEqual({
      n: 0,
    });
  });
  it("keys processed main sleep by wake-up date and does not duplicate it", async () => {
    const env = createFakeEnv();
    const sleep = {
      interval: {
        startTime: "2026-12-03T14:00:00Z",
        endTime: "2026-12-03T22:00:00Z",
        civilEndTime: civil,
      },
      metadata: { mainSleep: true, processed: true },
      summary: { minutesAsleep: "450", minutesInSleepPeriod: "480" },
      stages: [],
    };
    mock({ dataPoints: [{ sleep }] });
    await fetchSleep(env, "t", "2026-12-04");
    await fetchSleep(env, "t", "2026-12-04");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals_daily").first()).toEqual({
      n: 4,
    });
    expect(
      await env.DB.prepare(
        "SELECT date, value FROM vitals_daily WHERE metric_type = 'sleep_duration'",
      ).first(),
    ).toEqual({ date: "2026-12-04", value: 28800 });
    mock({
      dataPoints: [{ sleep: { ...sleep, metadata: { mainSleep: true, processed: false } } }],
    });
    await fetchSleep(env, "t", "2026-12-04");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals_daily").first()).toEqual({
      n: 4,
    });
  });
  it("replaces devices including an empty set", async () => {
    const env = createFakeEnv();
    for (const name of ["old", "new"]) {
      mock({
        pairedDevices: [
          {
            name: `users/me/pairedDevices/${name}`,
            deviceType: "TRACKER",
            lastSyncTime: "2026-12-04T00:00:00Z",
          },
        ],
      });
      await fetchDevices(env, "t");
    }
    expect(await env.DB.prepare("SELECT id FROM devices").all()).toMatchObject({
      results: [{ id: "new" }],
    });
    mock({ pairedDevices: [] });
    await fetchDevices(env, "t");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM devices").first()).toEqual({ n: 0 });
  });
  it("derives BMI from separately collected weight and height, omitting absent height", async () => {
    const env = createFakeEnv();
    mock({
      dataPoints: [
        { weight: { sampleTime: { physicalTime: "2026-12-04T00:00:00Z" }, weightGrams: 70000 } },
      ],
    });
    await fetchWeight(env, "t", "2026-12-04");
    mock({ dataPoints: [] });
    await fetchHeight(env, "t", "2026-12-04");
    expect(
      await env.DB.prepare("SELECT value FROM vitals_daily WHERE metric_type = 'bmi'").first(),
    ).toBeNull();
    mock({
      dataPoints: [
        {
          height: {
            sampleTime: { physicalTime: "2026-12-01T00:00:00Z" },
            heightMillimeters: "1750",
          },
        },
      ],
    });
    await fetchHeight(env, "t", "2026-12-04");
    expect(
      (
        await env.DB.prepare("SELECT value FROM vitals_daily WHERE metric_type = 'bmi'").first<{
          value: number;
        }>()
      )?.value,
    ).toBeCloseTo(22.857);
  });
  it.each(["*/15 * * * *", "0 * * * *", "0 */4 * * *"])(
    "scheduled %s calls only Google upstreams",
    async (cron) => {
      const env = createFakeEnv();
      const fetch = vi.fn(async (url: string) => {
        expect(["health.googleapis.com", "oauth2.googleapis.com"]).toContain(new URL(url).hostname);
        return new Response(
          JSON.stringify(
            url.includes("pairedDevices")
              ? { pairedDevices: [] }
              : (url.includes(":") && url.includes("rollUp")) || url.includes("dailyRollUp")
                ? { rollupDataPoints: [] }
                : { dataPoints: [] },
          ),
        );
      });
      vi.stubGlobal("fetch", fetch);
      let pending: Promise<unknown> | undefined;
      await worker.scheduled({ cron } as ScheduledController, env, {
        waitUntil: (p) => {
          pending = p;
        },
      } as ExecutionContext);
      await pending;
      expect(fetch).toHaveBeenCalledTimes(
        cron === "*/15 * * * *" ? 22 : cron === "0 * * * *" ? 21 : 0,
      );
    },
  );
  it("isolates a permanent source failure, skips it on later ticks, and polls other sources", async () => {
    const env = createFakeEnv();
    const fetch = vi.fn(async (url: string) =>
      url.includes("/heart-rate/")
        ? new Response("{}", { status: 410 })
        : new Response(JSON.stringify({ rollupDataPoints: [] })),
    );
    vi.stubGlobal("fetch", fetch);
    await runHighFrequency(env);
    await runHighFrequency(env);
    expect(fetch.mock.calls.filter(([url]) => url.includes("/heart-rate/"))).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(41);
  });
  it("reports total outages, then skips gated sources without throwing", async () => {
    const env = createFakeEnv();
    const fetch = vi.fn(async () => new Response("{}", { status: 410 }));
    vi.stubGlobal("fetch", fetch);
    await expect(runHighFrequency(env)).rejects.toThrow("All attempted sources failed");
    await expect(runHighFrequency(env)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(16);
  });
  it("stops the run after a 401 without a same-run refresh or second data request", async () => {
    const env = createFakeEnv();
    const fetch = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    await expect(runHourly(env)).rejects.toThrow("All attempted sources failed");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
