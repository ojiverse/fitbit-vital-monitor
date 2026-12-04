import type { CollectionStep } from "../collector/run-collection";
import { fetchActivity, fetchHeartIntraday } from "../ingest/fetchers";
import type { Env } from "../types";
import { addDays, localToUtcIso, todayInTimezone } from "../util/time";
import { RETENTION_MS } from "./archive";
import { dailySteps } from "./hourly";

export const GAP_START = "2026-11-02";
export const ACTIVITY_SOURCES = [
  "steps",
  "distance",
  "floors",
  "total-calories",
  "active-zone-minutes",
] as const;

export async function oldestMissingDate(env: Env, now = new Date()): Promise<string | null> {
  const yesterday = addDays(todayInTimezone(env.USER_TIMEZONE, now), -1);
  const daily = await env.DB.prepare(
    "SELECT date FROM vitals_daily WHERE date BETWEEN ? AND ? AND metric_type IN ('steps', 'sleep_duration') GROUP BY date HAVING COUNT(DISTINCT metric_type) = 2",
  )
    .bind(GAP_START, yesterday)
    .all<{ date: string }>();
  const complete = new Set(daily.results.map((row) => row.date));
  for (let date = GAP_START; date <= yesterday; date = addDays(date, 1)) {
    if (!complete.has(date)) return date;
    const from = localToUtcIso(date, "00:00:00", env.USER_TIMEZONE);
    const to = localToUtcIso(addDays(date, 1), "00:00:00", env.USER_TIMEZONE);
    if (Date.parse(to) <= now.getTime() - RETENTION_MS) {
      // A civil day can span two UTC archive keys. Require both so a partially
      // archived day is not mistaken for a completely recovered day.
      const lastDay = new Date(Date.parse(to) - 1).toISOString().slice(0, 10);
      for (const day of new Set([from.slice(0, 10), lastDay])) {
        if (!(await env.ARCHIVE.head(`archive/${day}.jsonl`))) return date;
      }
    } else {
      const heart = await env.DB.prepare(
        "SELECT 1 FROM vitals WHERE metric_type = 'heart_rate' AND timestamp >= ? AND timestamp < ? LIMIT 1",
      )
        .bind(from, to)
        .first();
      if (!heart) return date;
    }
  }
  return null;
}

export function backfillSteps(env: Env, date: string): CollectionStep[] {
  if (date < GAP_START || date >= todayInTimezone(env.USER_TIMEZONE)) {
    throw new Error("Backfill date outside gap window");
  }
  return [
    { source: "heart-rate", run: (token) => fetchHeartIntraday(env, token, date, true) },
    ...ACTIVITY_SOURCES.map((source) => ({
      source,
      run: (token: string) => fetchActivity(env, token, date, source),
    })),
    ...dailySteps(env, date),
  ];
}
