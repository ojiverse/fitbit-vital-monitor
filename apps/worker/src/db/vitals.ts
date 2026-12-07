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

  // Keep the first value for each key, matching INSERT OR IGNORE semantics.
  const groups = new Map<MetricType, Map<string, IntradaySample>>();
  for (const sample of samples) {
    let group = groups.get(sample.metricType);
    if (!group) {
      group = new Map();
      groups.set(sample.metricType, group);
    }
    if (!group.has(sample.timestamp)) group.set(sample.timestamp, sample);
  }

  // AUTOINCREMENT can advance sqlite_sequence even for ignored inserts.
  // Read existing keys using the unique covering index before issuing writes.
  // A range per metric avoids a large IN list and finds late-arriving gaps.
  const missing: IntradaySample[] = [];
  for (const [metricType, group] of groups) {
    const timestamps = [...group.keys()].sort();
    const from = timestamps[0];
    const to = timestamps.at(-1);
    if (from === undefined || to === undefined) continue;
    const existing = await db
      .prepare("SELECT timestamp FROM vitals WHERE metric_type = ? AND timestamp BETWEEN ? AND ?")
      .bind(metricType, from, to)
      .all<{ timestamp: string }>();
    for (const row of existing.results) group.delete(row.timestamp);
    missing.push(...group.values());
  }
  if (missing.length === 0) return;

  // Recheck the key atomically in case another collector inserted it after the read.
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO vitals (timestamp, metric_type, value)
     SELECT ?, ?, ? WHERE NOT EXISTS (
       SELECT 1 FROM vitals WHERE metric_type = ? AND timestamp = ?
     )`,
  );
  await db.batch(
    missing.map((s) => stmt.bind(s.timestamp, s.metricType, s.value, s.metricType, s.timestamp)),
  );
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
         meta = excluded.meta
       WHERE vitals_daily.value IS NOT excluded.value
          OR vitals_daily.meta IS NOT excluded.meta`)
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
