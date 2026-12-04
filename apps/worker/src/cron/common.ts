import type { FitbitResponse } from "../fitbit/client";
import type { Env } from "../types";

export async function recordRateLimit<T>(
  env: Env,
  res: FitbitResponse<T>,
): Promise<FitbitResponse<T>> {
  if (res.rateLimit) {
    // Legacy cron compatibility until the Google collection cutover removes this module.
    await env.DB.prepare(`INSERT INTO rate_limit_state (id, limit_total, remaining, reset_at, updated_at)
      VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
      limit_total=excluded.limit_total, remaining=excluded.remaining,
      reset_at=excluded.reset_at, updated_at=excluded.updated_at`)
      .bind(
        res.rateLimit.limitTotal,
        res.rateLimit.remaining,
        res.rateLimit.resetAt.toISOString(),
        new Date().toISOString(),
      )
      .run();
  }
  return res;
}
