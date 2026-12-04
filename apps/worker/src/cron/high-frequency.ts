import { runCollection } from "../collector/run-collection";
import { fetchActivity, fetchHeartIntraday } from "../ingest/fetchers";
import type { Env } from "../types";
import { todayInTimezone } from "../util/time";

export async function runHighFrequency(env: Env): Promise<void> {
  const today = todayInTimezone(env.USER_TIMEZONE);
  await runCollection(env, [
    { source: "heart-rate", run: (token) => fetchHeartIntraday(env, token, today) },
    ...(["steps", "distance", "floors", "total-calories", "active-zone-minutes"] as const).map(
      (source) => ({
        source,
        run: (token: string) => fetchActivity(env, token, today, source),
      }),
    ),
  ]);
}
