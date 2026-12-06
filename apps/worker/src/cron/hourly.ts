import { AUXILIARY_SOURCES, METRIC_SOURCES } from "@fitbit-vital-monitor/contract";
import { type CollectionStep, runCollection } from "../collector/run-collection";
import * as fetchers from "../ingest/fetchers";
import type { Env } from "../types";
import { addDays, todayInTimezone } from "../util/time";

export function dailySteps(env: Env, date: string): CollectionStep[] {
  const daily = [
    [METRIC_SOURCES.sleep_duration, fetchers.fetchSleep],
    [METRIC_SOURCES.heart_rate_resting, fetchers.fetchRestingHeartRate],
    [METRIC_SOURCES.hrv_rmssd, fetchers.fetchHrv],
    [METRIC_SOURCES.breathing_rate, fetchers.fetchBreathingRate],
    [METRIC_SOURCES.spo2, fetchers.fetchSpo2],
    [METRIC_SOURCES.skin_temperature_relative, fetchers.fetchSkinTemp],
    [METRIC_SOURCES.cardio_score, fetchers.fetchCardioScore],
    [METRIC_SOURCES.weight, fetchers.fetchWeight],
    [METRIC_SOURCES.body_fat, fetchers.fetchBodyFat],
    [AUXILIARY_SOURCES.height, fetchers.fetchHeight],
  ] as const;
  return daily.map(([source, fetch]) => ({
    source,
    run: (token) => fetch(env, token, date),
  }));
}

export async function runHourly(env: Env): Promise<void> {
  const today = todayInTimezone(env.USER_TIMEZONE);
  const steps: CollectionStep[] = [
    { source: AUXILIARY_SOURCES.devices, run: (token) => fetchers.fetchDevices(env, token) },
  ];
  for (const date of [today, addDays(today, -1)]) {
    steps.push(...dailySteps(env, date));
  }
  await runCollection(env, steps);
}
