import { type CollectionStep, runCollection } from "../collector/run-collection";
import * as fetchers from "../ingest/fetchers";
import type { Env } from "../types";
import { addDays, todayInTimezone } from "../util/time";

export async function runHourly(env: Env): Promise<void> {
  const today = todayInTimezone(env.USER_TIMEZONE);
  const daily = [
    ["sleep", fetchers.fetchSleep],
    ["daily-resting-heart-rate", fetchers.fetchRestingHeartRate],
    ["daily-heart-rate-variability", fetchers.fetchHrv],
    ["daily-respiratory-rate", fetchers.fetchBreathingRate],
    ["daily-oxygen-saturation", fetchers.fetchSpo2],
    ["daily-sleep-temperature-derivations", fetchers.fetchSkinTemp],
    ["daily-vo2-max", fetchers.fetchCardioScore],
    ["weight", fetchers.fetchWeight],
    ["body-fat", fetchers.fetchBodyFat],
    ["height", fetchers.fetchHeight],
  ] as const;
  const steps: CollectionStep[] = [
    { source: "paired-devices", run: (token) => fetchers.fetchDevices(env, token) },
  ];
  for (const date of [today, addDays(today, -1)]) {
    for (const [source, fetch] of daily) {
      steps.push({ source, run: (token) => fetch(env, token, date) });
    }
  }
  await runCollection(env, steps);
}
