import type { z } from "zod";
import { addDays, localToUtcIso } from "../util/time";
import { ghGet, ghPost } from "./client";
import { UpstreamError } from "./errors";
import * as s from "./schemas";

function complete<T extends { nextPageToken?: string | undefined }>(page: T): T {
  // A one-day request fits one page. Never silently treat a truncated page as complete,
  // and never make a second fetch inside a collector step.
  if (page.nextPageToken) throw new UpstreamError("transient", null, "PAGINATION_REQUIRED");
  return page;
}
function civil(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return { date: { year, month, day } };
}
function dateKey(date: z.output<typeof s.dateSchema>): string {
  return `${date.year}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}
export async function listDay<S extends z.ZodTypeAny>(
  token: string,
  type: string,
  key: string,
  schema: S,
  date: string,
  field = `${type.replaceAll("-", "_")}.date`,
): Promise<Array<z.output<S>>> {
  const query = new URLSearchParams({
    filter: `${field} >= "${date}" AND ${field} < "${addDays(date, 1)}"`,
    pageSize: type === "sleep" ? "25" : "10000",
  });
  const page = complete(
    await ghGet(token, `dataTypes/${type}/dataPoints?${query}`, s.listSchema(key, schema)),
  );
  return page.dataPoints.map((point) => point[key] as z.output<S>);
}
async function daily<S extends z.ZodTypeAny>(
  token: string,
  type: string,
  key: string,
  schema: S,
  date: string,
): Promise<z.output<S> | null> {
  return (await listDay(token, type, key, schema, date))[0] ?? null;
}
export async function getHeartRateIntraday(token: string, date: string, timezone: string) {
  const page = complete(
    await ghPost(
      token,
      "dataTypes/heart-rate/dataPoints:rollUp",
      {
        range: {
          startTime: localToUtcIso(date, "00:00:00", timezone),
          endTime: localToUtcIso(addDays(date, 1), "00:00:00", timezone),
        },
        windowSize: "60s",
        pageSize: 10000,
      },
      s.rollupSchema(s.heartRateRollupSchema),
    ),
  );
  return page.rollupDataPoints.flatMap((point) =>
    point.heartRate?.beatsPerMinuteAvg === undefined
      ? []
      : [
          {
            timestamp: new Date(
              Math.floor(Date.parse(point.startTime) / 60000) * 60000,
            ).toISOString(),
            value: point.heartRate.beatsPerMinuteAvg,
          },
        ],
  );
}
export async function getActivityRollup(
  token: string,
  type: "steps" | "distance" | "floors" | "total-calories" | "active-zone-minutes",
  date: string,
) {
  const page = complete(
    await ghPost(
      token,
      `dataTypes/${type}/dataPoints:dailyRollUp`,
      {
        range: { start: civil(date), end: civil(addDays(date, 1)) },
        windowSizeDays: 1,
      },
      s.rollupSchema(s.dailyRollupSchema),
    ),
  );
  const point = page.rollupDataPoints[0];
  return {
    steps: point?.steps?.countSum ?? null,
    distanceMeters:
      point?.distance?.millimetersSum === undefined ? null : point.distance.millimetersSum / 1000,
    floors: point?.floors?.countSum ?? null,
    calories: point?.totalCalories?.kcalSum ?? null,
    azm:
      point?.activeZoneMinutes &&
      Object.values(point.activeZoneMinutes).some((v) => v !== undefined)
        ? {
            fatBurn: point.activeZoneMinutes.sumInFatBurnHeartZone ?? 0,
            cardio: point.activeZoneMinutes.sumInCardioHeartZone ?? 0,
            peak: point.activeZoneMinutes.sumInPeakHeartZone ?? 0,
            total:
              (point.activeZoneMinutes.sumInFatBurnHeartZone ?? 0) +
              (point.activeZoneMinutes.sumInCardioHeartZone ?? 0) +
              (point.activeZoneMinutes.sumInPeakHeartZone ?? 0),
          }
        : null,
  };
}
export async function getRestingHeartRate(token: string, date: string) {
  return (
    (
      await daily(
        token,
        "daily-resting-heart-rate",
        "dailyRestingHeartRate",
        s.dailyRestingHeartRateSchema,
        date,
      )
    )?.beatsPerMinute ?? null
  );
}
export async function getHrv(token: string, date: string) {
  const value = await daily(
    token,
    "daily-heart-rate-variability",
    "dailyHeartRateVariability",
    s.dailyHrvSchema,
    date,
  );
  return value?.averageHeartRateVariabilityMilliseconds === undefined
    ? null
    : {
        dailyRmssd: value.averageHeartRateVariabilityMilliseconds,
        deepRmssd: value.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds ?? null,
      };
}
export async function getBreathingRate(token: string, date: string) {
  return (
    (
      await daily(
        token,
        "daily-respiratory-rate",
        "dailyRespiratoryRate",
        s.dailyRespiratoryRateSchema,
        date,
      )
    )?.breathsPerMinute ?? null
  );
}
export async function getSpo2Daily(token: string, date: string) {
  const value = await daily(
    token,
    "daily-oxygen-saturation",
    "dailyOxygenSaturation",
    s.dailyOxygenSaturationSchema,
    date,
  );
  return value
    ? {
        avg: value.averagePercentage,
        lowerBound: value.lowerBoundPercentage,
        upperBound: value.upperBoundPercentage,
      }
    : null;
}
export async function getSkinTemp(token: string, date: string) {
  const value = await daily(
    token,
    "daily-sleep-temperature-derivations",
    "dailySleepTemperatureDerivations",
    s.dailySleepTemperatureSchema,
    date,
  );
  return value?.baselineTemperatureCelsius === undefined
    ? null
    : value.nightlyTemperatureCelsius - value.baselineTemperatureCelsius;
}
export async function getCardioScore(token: string, date: string) {
  return (
    (await daily(token, "daily-vo2-max", "dailyVo2Max", s.dailyVo2MaxSchema, date))?.vo2Max ?? null
  );
}
export async function getWeight(token: string, date: string) {
  const values = await listDay(
    token,
    "weight",
    "weight",
    s.weightSchema,
    date,
    "weight.sample_time.civil_time",
  );
  const latest = values.sort((a, b) =>
    b.sampleTime.physicalTime.localeCompare(a.sampleTime.physicalTime),
  )[0];
  return latest
    ? { weight: latest.weightGrams / 1000, observedAt: latest.sampleTime.physicalTime }
    : null;
}
export async function getBodyFat(token: string, date: string) {
  const values = await listDay(
    token,
    "body-fat",
    "bodyFat",
    s.bodyFatSchema,
    date,
    "body_fat.sample_time.civil_time",
  );
  return (
    values.sort((a, b) => b.sampleTime.physicalTime.localeCompare(a.sampleTime.physicalTime))[0]
      ?.percentage ?? null
  );
}
export async function getHeight(token: string, date: string) {
  // Height is sparse: look for the latest historical sample, not just today's measurement.
  const query = new URLSearchParams({
    filter: `height.sample_time.civil_time < "${addDays(date, 1)}"`,
    pageSize: "10000",
  });
  const page = complete(
    await ghGet(
      token,
      `dataTypes/height/dataPoints?${query}`,
      s.listSchema("height", s.heightSchema),
    ),
  );
  return (
    page.dataPoints
      .map((p) => p.height as z.output<typeof s.heightSchema>)
      .sort((a, b) => b.sampleTime.physicalTime.localeCompare(a.sampleTime.physicalTime))[0]
      ?.heightMillimeters ?? null
  );
}
export function computeBmi(weightKg: number, heightMillimeters: number | null): number | null {
  return heightMillimeters && heightMillimeters > 0
    ? weightKg / (heightMillimeters / 1000) ** 2
    : null;
}
export async function getDevices(token: string) {
  const page = complete(await ghGet(token, "pairedDevices", s.devicesSchema));
  return page.pairedDevices.map((device) => ({
    id: device.name.split("/").at(-1) ?? device.name,
    type: device.deviceType,
    batteryLevel: device.batteryLevel ?? null,
    lastSyncTime: device.lastSyncTime,
  }));
}
function sleepLevel(raw: string): "wake" | "light" | "deep" | "rem" | null {
  switch (raw) {
    case "AWAKE":
    case "RESTLESS":
      return "wake";
    case "LIGHT":
    case "ASLEEP":
      return "light";
    case "DEEP":
      return "deep";
    case "REM":
      return "rem";
    default:
      return null;
  }
}
export async function getSleep(token: string, date: string) {
  const sessions = await listDay(
    token,
    "sleep",
    "sleep",
    s.sleepSchema,
    date,
    "sleep.interval.civil_end_time",
  );
  const main = sessions.find(
    (session) =>
      session.metadata?.processed &&
      session.metadata.mainSleep &&
      // Some v4 responses omit output-only civilEndTime. Use the session's own
      // end offset, not the server timezone or UTC date, to retain the wake-up key.
      (session.interval.civilEndTime
        ? dateKey(session.interval.civilEndTime.date)
        : new Date(
            Date.parse(session.interval.endTime) + (session.interval.endUtcOffset ?? 0) * 1000,
          )
            .toISOString()
            .slice(0, 10)) === date,
  );
  if (!main?.summary || main.summary.minutesInSleepPeriod <= 0) return null;
  const segments = main.stages.flatMap((stage) => {
    const level = sleepLevel(stage.type);
    return level
      ? [
          {
            startIso: stage.startTime,
            seconds: (Date.parse(stage.endTime) - Date.parse(stage.startTime)) / 1000,
            level,
          },
        ]
      : [];
  });
  const stages = { deep: 0, light: 0, rem: 0, wake: 0 };
  for (const segment of segments) stages[segment.level] += segment.seconds;
  return {
    date,
    durationSeconds: main.summary.minutesInSleepPeriod * 60,
    efficiency: (main.summary.minutesAsleep / main.summary.minutesInSleepPeriod) * 100,
    startIso: main.interval.startTime,
    endIso: main.interval.endTime,
    stages,
    segments,
  };
}
