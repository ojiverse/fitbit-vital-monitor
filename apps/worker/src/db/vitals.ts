import type { MetricType } from "@fitbit-vital-monitor/contract";

export type { LatestSample, DailyPoint, IntradayPoint } from "@fitbit-vital-monitor/contract";
export {
  selectAllLatest,
  selectLatestDaily,
  selectDailyRange,
  selectIntradayByDate,
} from "@fitbit-vital-monitor/read-model";

export type IntradaySample = {
  readonly timestamp: string;
  readonly metricType: MetricType;
  readonly value: number;
};

export async function insertIntradaySamples(
  db: D1Database,
  samples: ReadonlyArray<IntradaySample>,
): Promise<void> {
  if (samples.length === 0) return;
  // The unique metric/timestamp index makes repeated collection idempotent.
  const stmt = db.prepare(
    "INSERT OR IGNORE INTO vitals (timestamp, metric_type, value) VALUES (?, ?, ?)",
  );
  await db.batch(samples.map((s) => stmt.bind(s.timestamp, s.metricType, s.value)));
}

export async function upsertDaily(
  db: D1Database,
  date: string,
  metricType: MetricType,
  value: number,
  meta?: unknown,
): Promise<void> {
  const metaJson = meta === undefined ? null : JSON.stringify(meta);
  await db
    .prepare(`INSERT INTO vitals_daily (date, metric_type, value, meta)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(date, metric_type) DO UPDATE SET
         value = excluded.value,
         meta = excluded.meta`)
    .bind(date, metricType, value, metaJson)
    .run();
}

export async function countDaily(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS n FROM vitals_daily").first<{ n: number }>();
  return row?.n ?? 0;
}

export async function selectIntradayOlderThan(
  db: D1Database,
  cutoffIso: string,
  maxDays = 3,
): Promise<ReadonlyArray<{ timestamp: string; metricType: string; value: number }>> {
  const rows = await db
    .prepare(
      `SELECT timestamp, metric_type, value
       FROM vitals
       WHERE timestamp < ? AND substr(timestamp, 1, 10) IN (
         SELECT DISTINCT substr(timestamp, 1, 10) FROM vitals
         WHERE timestamp < ? ORDER BY 1 LIMIT ?
       )
       ORDER BY timestamp ASC`,
    )
    .bind(cutoffIso, cutoffIso, maxDays)
    .all<{ timestamp: string; metric_type: string; value: number }>();
  return rows.results.map((r) => ({
    timestamp: r.timestamp,
    metricType: r.metric_type,
    value: r.value,
  }));
}

export async function deleteIntradayOlderThan(db: D1Database, cutoffIso: string): Promise<number> {
  const result = await db.prepare("DELETE FROM vitals WHERE timestamp < ?").bind(cutoffIso).run();
  return result.meta.changes ?? 0;
}
