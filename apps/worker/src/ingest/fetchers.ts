import { RETENTION_MS, mergeArchive } from "../cron/archive";
import { replaceDevices } from "../db/devices";
import { insertIntradaySamples, upsertDaily } from "../db/vitals";
import * as gh from "../google-health/endpoints";
import type { Env, MetricType } from "../types";

async function daily(env: Env, date: string, metric: MetricType, value: number | null) {
  if (value !== null) await upsertDaily(env.DB, date, metric, value);
}

export async function fetchSleep(env: Env, token: string, date: string): Promise<void> {
  const sleep = await gh.getSleep(token, date);
  if (!sleep) return;
  // The endpoint selects processed main sleep by civil wake-up date, not start date.
  await upsertDaily(env.DB, sleep.date, "sleep_duration", sleep.durationSeconds, {
    startIso: sleep.startIso,
    endIso: sleep.endIso,
    stages: sleep.stages,
    segments: sleep.segments,
  });
  await daily(env, sleep.date, "sleep_efficiency", sleep.efficiency);
  await daily(env, sleep.date, "sleep_start", Math.round(Date.parse(sleep.startIso) / 1000));
  await daily(env, sleep.date, "sleep_end", Math.round(Date.parse(sleep.endIso) / 1000));
}
export async function fetchHrv(env: Env, token: string, date: string): Promise<void> {
  const hrv = await gh.getHrv(token, date);
  if (!hrv) return;
  await daily(env, date, "hrv_rmssd", hrv.dailyRmssd);
  await daily(env, date, "hrv_deep_rmssd", hrv.deepRmssd);
}
export async function fetchSkinTemp(env: Env, token: string, date: string): Promise<void> {
  await daily(env, date, "skin_temperature_relative", await gh.getSkinTemp(token, date));
}
export async function fetchCardioScore(env: Env, token: string, date: string): Promise<void> {
  await daily(env, date, "cardio_score", await gh.getCardioScore(token, date));
}
export async function fetchBreathingRate(env: Env, token: string, date: string): Promise<void> {
  await daily(env, date, "breathing_rate", await gh.getBreathingRate(token, date));
}
export async function fetchRestingHeartRate(env: Env, token: string, date: string): Promise<void> {
  await daily(env, date, "heart_rate_resting", await gh.getRestingHeartRate(token, date));
}
export async function fetchSpo2(env: Env, token: string, date: string): Promise<void> {
  const spo2 = await gh.getSpo2Daily(token, date);
  if (spo2)
    await upsertDaily(env.DB, date, "spo2", spo2.avg, {
      lowerBound: spo2.lowerBound,
      upperBound: spo2.upperBound,
    });
}
export async function fetchActivity(
  env: Env,
  token: string,
  date: string,
  source: "steps" | "distance" | "floors" | "total-calories" | "active-zone-minutes",
): Promise<void> {
  const value = await gh.getActivityRollup(token, source, date);
  switch (source) {
    case "steps":
      await daily(env, date, "steps", value.steps);
      break;
    case "distance":
      await daily(env, date, "distance", value.distanceMeters);
      break;
    case "floors":
      await daily(env, date, "floors", value.floors);
      break;
    case "total-calories":
      await daily(env, date, "calories", value.calories);
      break;
    case "active-zone-minutes":
      if (value.azm) {
        await daily(env, date, "azm_fat_burn", value.azm.fatBurn);
        await daily(env, date, "azm_cardio", value.azm.cardio);
        await daily(env, date, "azm_peak", value.azm.peak);
        await daily(env, date, "azm_total", value.azm.total);
      }
  }
}
export async function fetchWeight(env: Env, token: string, date: string): Promise<void> {
  const weight = await gh.getWeight(token, date);
  await daily(env, date, "weight", weight?.weight ?? null);
}
export async function fetchBodyFat(env: Env, token: string, date: string): Promise<void> {
  await daily(env, date, "body_fat", await gh.getBodyFat(token, date));
}
export async function fetchHeight(env: Env, token: string, date: string): Promise<void> {
  const height = await gh.getHeight(token, date);
  // BMI uses the already collected weight; each source step makes only one upstream call.
  const weight = await env.DB.prepare(
    "SELECT value FROM vitals_daily WHERE date = ? AND metric_type = 'weight'",
  )
    .bind(date)
    .first<{ value: number }>();
  if (weight) await daily(env, date, "bmi", gh.computeBmi(weight.value, height));
}
export async function fetchHeartIntraday(
  env: Env,
  token: string,
  date: string,
  backfill = false,
): Promise<void> {
  const heart = await gh.getHeartRateIntraday(token, date, env.USER_TIMEZONE);
  const samples = heart.map((p) => ({ ...p, metricType: "heart_rate" as const }));
  const cutoff = Date.now() - RETENTION_MS;
  await insertIntradaySamples(
    env.DB,
    samples.filter((p) => !backfill || Date.parse(p.timestamp) >= cutoff),
  );
  if (backfill) {
    await mergeArchive(
      env.ARCHIVE,
      samples.filter((p) => Date.parse(p.timestamp) < cutoff),
    );
  }
}
export async function fetchDevices(env: Env, token: string): Promise<void> {
  const devices = await gh.getDevices(token);
  await replaceDevices(
    env.DB,
    devices.map((d) => ({
      id: d.id,
      type: d.type,
      batteryLevel: d.batteryLevel,
      lastSyncAt: d.lastSyncTime,
    })),
  );
}
