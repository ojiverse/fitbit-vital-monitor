import { METRIC_SOURCES } from "@fitbit-vital-monitor/contract";
import { runCollection } from "../collector/run-collection";
import { fetchActivity, fetchHeartIntraday } from "../ingest/fetchers";
import type { Env } from "../types";
import { todayInTimezone } from "../util/time";
import { ACTIVITY_SOURCES, backfillSteps, oldestMissingDate } from "./backfill";

export async function runHighFrequency(env: Env): Promise<void> {
  const today = todayInTimezone(env.USER_TIMEZONE);
  const backfillDate = await oldestMissingDate(env);
  const pendingSteps = backfillDate ? backfillSteps(env, backfillDate) : [];
  const succeeded = await runCollection(env, [
    { source: METRIC_SOURCES.heart_rate, run: (token) => fetchHeartIntraday(env, token, today) },
    ...ACTIVITY_SOURCES.map((source) => ({
      source,
      run: (token: string) => fetchActivity(env, token, today, source),
    })),
    ...pendingSteps,
  ]);
  if (backfillDate && pendingSteps.every((step) => succeeded.has(step))) {
    // Empty responses count as success; skipped, failed, or unvisited steps do not.
    // Mark only after all data writes succeed so a partial run remains retryable.
    await env.DB.prepare("INSERT OR IGNORE INTO backfill_completed_days (date) VALUES (?)")
      .bind(backfillDate)
      .run();
  }
}
