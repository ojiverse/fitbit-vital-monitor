import { afterEach, describe, expect, it, vi } from "vitest";
import * as api from "../src/google-health/endpoints";

const date = { year: 2026, month: 12, day: 4 };
const civil = { date };
function mock(body: unknown) {
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body)),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
function point(key: string, value: unknown) {
  return { dataPoints: [{ [key]: value }] };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("Google Health endpoints (synthetic v4 fixtures)", () => {
  it("uses minute rollups over the local day, retaining UTC minute keys", async () => {
    const fetch = mock({
      rollupDataPoints: [
        {
          startTime: "2026-12-03T15:00:00Z",
          endTime: "2026-12-03T15:01:00Z",
          heartRate: { beatsPerMinuteAvg: 65 },
        },
        { startTime: "2026-12-03T15:01:00Z", endTime: "2026-12-03T15:02:00Z" },
      ],
    });
    expect(await api.getHeartRateIntraday("t", "2026-12-04", "Asia/Tokyo")).toEqual([
      { timestamp: "2026-12-03T15:00:00.000Z", value: 65 },
    ]);
    const body = JSON.parse(fetch.mock.calls[0]?.[1].body as string);
    expect(body).toMatchObject({
      windowSize: "60s",
      range: { startTime: "2026-12-03T15:00:00.000Z", endTime: "2026-12-04T15:00:00.000Z" },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("maps activity units and the reference AZM rollup fields, and omits unworn values", async () => {
    mock({
      rollupDataPoints: [
        {
          civilStartTime: civil,
          civilEndTime: civil,
          steps: { countSum: "100" },
          distance: { millimetersSum: "123456" },
          floors: { countSum: "3" },
          totalCalories: { kcalSum: 2010.5 },
          activeZoneMinutes: {
            sumInFatBurnHeartZone: "10",
            sumInCardioHeartZone: "6",
            sumInPeakHeartZone: "4",
          },
        },
      ],
    });
    expect(await api.getActivityRollup("t", "active-zone-minutes", "2026-12-04")).toEqual({
      steps: 100,
      distanceMeters: 123.456,
      floors: 3,
      calories: 2010.5,
      azm: { fatBurn: 10, cardio: 6, peak: 4, total: 20 },
    });
    mock({ rollupDataPoints: [{ civilStartTime: civil, civilEndTime: civil, steps: {} }] });
    expect(await api.getActivityRollup("t", "steps", "2026-12-04")).toEqual({
      steps: null,
      distanceMeters: null,
      floors: null,
      calories: null,
      azm: null,
    });
  });
  it("maps every daily health metric and confidence bounds", async () => {
    mock(point("dailyRestingHeartRate", { date, beatsPerMinute: "60" }));
    expect(await api.getRestingHeartRate("t", "2026-12-04")).toBe(60);
    mock(
      point("dailyHeartRateVariability", {
        date,
        averageHeartRateVariabilityMilliseconds: 45,
        deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: 50,
      }),
    );
    expect(await api.getHrv("t", "2026-12-04")).toEqual({ dailyRmssd: 45, deepRmssd: 50 });
    mock(point("dailyRespiratoryRate", { date, breathsPerMinute: 16 }));
    expect(await api.getBreathingRate("t", "2026-12-04")).toBe(16);
    mock(
      point("dailyOxygenSaturation", {
        date,
        averagePercentage: 97,
        lowerBoundPercentage: 95,
        upperBoundPercentage: 99,
      }),
    );
    expect(await api.getSpo2Daily("t", "2026-12-04")).toEqual({
      avg: 97,
      lowerBound: 95,
      upperBound: 99,
    });
    mock(
      point("dailySleepTemperatureDerivations", {
        date,
        nightlyTemperatureCelsius: 34,
        baselineTemperatureCelsius: 33.5,
      }),
    );
    expect(await api.getSkinTemp("t", "2026-12-04")).toBe(0.5);
    mock(point("dailySleepTemperatureDerivations", { date, nightlyTemperatureCelsius: 34 }));
    expect(await api.getSkinTemp("t", "2026-12-04")).toBeNull();
    mock(point("dailyVo2Max", { date, vo2Max: 45.5 }));
    expect(await api.getCardioScore("t", "2026-12-04")).toBe(45.5);
  });
  it("maps body measurements and derives BMI only with height", async () => {
    const sampleTime = { physicalTime: "2026-12-04T00:00:00Z" };
    mock(point("weight", { sampleTime, weightGrams: 70000 }));
    expect(await api.getWeight("t", "2026-12-04")).toEqual({
      weight: 70,
      observedAt: sampleTime.physicalTime,
    });
    mock(point("bodyFat", { sampleTime, percentage: 20 }));
    expect(await api.getBodyFat("t", "2026-12-04")).toBe(20);
    const fetch = mock(point("height", { sampleTime, heightMillimeters: "1750" }));
    expect(await api.getHeight("t", "2026-12-04")).toBe(1750);
    expect(new URL(fetch.mock.calls[0]?.[0] ?? "").searchParams.get("filter")).toBe(
      'height.sample_time.civil_time < "2026-12-05"',
    );
    expect(api.computeBmi(70, 1750)).toBeCloseTo(22.857);
    expect(api.computeBmi(70, null)).toBeNull();
  });
  it("keys processed main sleep by civil wake-up date and derives efficiency and stages", async () => {
    const sleep = {
      interval: {
        startTime: "2026-12-03T14:00:00Z",
        endTime: "2026-12-03T22:00:00Z",
        civilEndTime: civil,
      },
      metadata: { mainSleep: true, processed: true },
      summary: { minutesAsleep: "450", minutesInSleepPeriod: "480" },
      stages: ["AWAKE", "RESTLESS", "LIGHT", "ASLEEP", "DEEP", "REM"].map((type) => ({
        type,
        startTime: "2026-12-03T14:00:00Z",
        endTime: "2026-12-03T14:01:00Z",
      })),
    };
    const fetch = mock(point("sleep", sleep));
    expect(await api.getSleep("t", "2026-12-04")).toMatchObject({
      date: "2026-12-04",
      durationSeconds: 28800,
      efficiency: 93.75,
      stages: { wake: 120, light: 120, deep: 60, rem: 60 },
    });
    expect(new URL(fetch.mock.calls[0]?.[0] ?? "").searchParams.get("filter")).toContain(
      "sleep.interval.civil_end_time",
    );
    mock(point("sleep", { ...sleep, metadata: { processed: false, mainSleep: true } }));
    expect(await api.getSleep("t", "2026-12-04")).toBeNull();
  });
  it.each([
    { endTime: "2026-12-03T22:00:00Z", endUtcOffset: "32400s" },
    { endTime: "2026-12-05T02:00:00Z", endUtcOffset: "-18000s" },
    { endTime: "2026-12-04T08:00:00Z", endUtcOffset: "0s" },
  ])("uses the wake-up offset when v4 omits civilEndTime ($endUtcOffset)", async (end) => {
    const startTime = new Date(Date.parse(end.endTime) - 28800000).toISOString();
    const sleep = {
      interval: { startTime, startUtcOffset: end.endUtcOffset, ...end },
      type: "STAGES",
      metadata: { stagesStatus: "SUCCEEDED", processed: true, mainSleep: true },
      summary: { minutesInSleepPeriod: "480", minutesAsleep: "450" },
      stages: [
        {
          startTime,
          endTime: new Date(Date.parse(startTime) + 60000).toISOString(),
          startUtcOffset: end.endUtcOffset,
          endUtcOffset: end.endUtcOffset,
          type: "DEEP",
        },
      ],
    };
    const fetch = mock({
      dataPoints: [{ name: "users/me/dataTypes/sleep/dataPoints/test", sleep }],
    });
    expect(await api.getSleep("t", "2026-12-04")).toEqual({
      date: "2026-12-04",
      durationSeconds: 28800,
      efficiency: 93.75,
      startIso: startTime,
      endIso: end.endTime,
      stages: { deep: 60, light: 0, rem: 0, wake: 0 },
      segments: [{ startIso: startTime, seconds: 60, level: "deep" }],
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(new URL(fetch.mock.calls[0]?.[0] ?? "").searchParams.get("filter")).toBe(
      'sleep.interval.civil_end_time >= "2026-12-04" AND sleep.interval.civil_end_time < "2026-12-05"',
    );
    expect(await api.getSleep("t", "2026-12-03")).toBeNull();
  });
  it("accepts optional sleep fields without ingesting unprocessed or non-main sessions", async () => {
    const interval = {
      startTime: "2026-12-03T14:00:00Z",
      endTime: "2026-12-03T22:00:00Z",
      startUtcOffset: "32400s",
      endUtcOffset: "32400s",
    };
    const main = {
      interval,
      metadata: { processed: true, mainSleep: true },
      summary: { minutesInSleepPeriod: "480", minutesAsleep: "450" },
    };
    mock({ dataPoints: [{ sleep: { interval } }, { sleep: main }] });
    expect(await api.getSleep("t", "2026-12-04")).toMatchObject({
      durationSeconds: 28800,
      segments: [],
      stages: { deep: 0, light: 0, rem: 0, wake: 0 },
    });
    for (const metadata of [undefined, {}, { processed: true }, { mainSleep: true }]) {
      mock(point("sleep", { ...main, metadata }));
      expect(await api.getSleep("t", "2026-12-04")).toBeNull();
    }
    mock(point("sleep", { interval, metadata: main.metadata }));
    expect(await api.getSleep("t", "2026-12-04")).toBeNull();
  });
  it("rejects sleep without a civil end date or a valid wake-up offset", async () => {
    for (const endUtcOffset of [undefined, "32400", "unknown"]) {
      const fetch = mock(
        point("sleep", {
          interval: {
            startTime: "2026-12-03T14:00:00Z",
            endTime: "2026-12-03T22:00:00Z",
            endUtcOffset,
          },
          metadata: { processed: true, mainSleep: true },
          summary: { minutesInSleepPeriod: "480", minutesAsleep: "450" },
        }),
      );
      await expect(api.getSleep("t", "2026-12-04")).rejects.toMatchObject({
        reason: "INVALID_RESPONSE",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });
  it("maps paired devices and empty collections", async () => {
    mock({
      pairedDevices: [
        {
          name: "users/me/pairedDevices/123",
          deviceType: "TRACKER",
          batteryLevel: 80,
          lastSyncTime: "2026-12-04T00:00:00Z",
        },
      ],
    });
    expect(await api.getDevices("t")).toEqual([
      { id: "123", type: "TRACKER", batteryLevel: 80, lastSyncTime: "2026-12-04T00:00:00Z" },
    ]);
    mock({});
    expect(await api.getDevices("t")).toEqual([]);
    mock({});
    expect(await api.getRestingHeartRate("t", "2026-12-04")).toBeNull();
  });
  it("rejects truncated pages rather than retrying or silently losing data", async () => {
    const fetch = mock({ dataPoints: [], nextPageToken: "next" });
    await expect(api.getSleep("t", "2026-12-04")).rejects.toMatchObject({
      reason: "PAGINATION_REQUIRED",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
