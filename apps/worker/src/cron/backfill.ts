import { METRIC_SOURCES } from "@fitbit-vital-monitor/contract";
import type { CollectionStep } from "../collector/run-collection";
import { fetchActivity, fetchHeartIntraday } from "../ingest/fetchers";
import type { Env } from "../types";
import { addDays, todayInTimezone } from "../util/time";
import { dailySteps } from "./hourly";

export const GAP_START = "2026-11-02";
export const ACTIVITY_SOURCES = [
  METRIC_SOURCES.steps,
  METRIC_SOURCES.distance,
  METRIC_SOURCES.floors,
  METRIC_SOURCES.calories,
  METRIC_SOURCES.azm_total,
] as const;

export async function oldestMissingDate(env: Env, now = new Date()): Promise<string | null> {
  const yesterday = addDays(todayInTimezone(env.USER_TIMEZONE, now), -1);
  const daily = await env.DB.prepare(
    "SELECT date FROM backfill_completed_days WHERE date BETWEEN ? AND ?",
  )
    .bind(GAP_START, yesterday)
    .all<{ date: string }>();
  const complete = new Set(daily.results.map((row) => row.date));
  for (let date = GAP_START; date <= yesterday; date = addDays(date, 1)) {
    if (!complete.has(date)) return date;
  }
  return null;
}

export function backfillSteps(env: Env, date: string): CollectionStep[] {
  if (date < GAP_START || date >= todayInTimezone(env.USER_TIMEZONE)) {
    throw new Error("Backfill date outside gap window");
  }
  return [
    {
      source: METRIC_SOURCES.heart_rate,
      run: (token) => fetchHeartIntraday(env, token, date, true),
    },
    ...ACTIVITY_SOURCES.map((source) => ({
      source,
      run: (token: string) => fetchActivity(env, token, date, source),
    })),
    ...dailySteps(env, date),
  ];
}
