import { runCollection } from "../collector/run-collection";
import { fetchActivity, fetchHeartIntraday } from "../ingest/fetchers";
import type { Env } from "../types";
import { todayInTimezone } from "../util/time";
import { ACTIVITY_SOURCES, backfillSteps, oldestMissingDate } from "./backfill";

export async function runHighFrequency(env: Env): Promise<void> {
  const today = todayInTimezone(env.USER_TIMEZONE);
  const backfillDate = await oldestMissingDate(env);
  await runCollection(env, [
    { source: "heart-rate", run: (token) => fetchHeartIntraday(env, token, today) },
    ...ACTIVITY_SOURCES.map((source) => ({
      source,
      run: (token: string) => fetchActivity(env, token, today, source),
    })),
    ...(backfillDate ? backfillSteps(env, backfillDate) : []),
  ]);
}
