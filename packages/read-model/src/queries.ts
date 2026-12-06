import type { DailyPoint, IntradayPoint, LatestSample } from "@fitbit-vital-monitor/contract";

export async function selectAllLatest(db: D1Database): Promise<ReadonlyArray<LatestSample>> {
  const rows = await db
    .prepare(
      `SELECT metric_type, timestamp, value FROM (
         SELECT metric_type, timestamp, value,
                ROW_NUMBER() OVER (PARTITION BY metric_type ORDER BY timestamp DESC) AS rn
         FROM vitals
       ) WHERE rn = 1`,
    )
    .all<{ metric_type: string; timestamp: string; value: number }>();
  return rows.results.map((r) => ({
    metricType: r.metric_type,
    timestamp: r.timestamp,
    value: r.value,
  }));
}

export async function selectLatestDaily(db: D1Database): Promise<ReadonlyArray<LatestSample>> {
  const rows = await db
    .prepare(
      `SELECT metric_type, date AS timestamp, value, meta FROM (
         SELECT metric_type, date, value, meta,
                ROW_NUMBER() OVER (PARTITION BY metric_type ORDER BY date DESC) AS rn
         FROM vitals_daily
       ) WHERE rn = 1`,
    )
    .all<{ metric_type: string; timestamp: string; value: number; meta: string | null }>();
  return rows.results.map((r) => ({
    metricType: r.metric_type,
    timestamp: r.timestamp,
    value: r.value,
    meta: r.meta,
  }));
}

export async function selectDailyRange(
  db: D1Database,
  metricType: string,
  from: string,
  to: string,
): Promise<ReadonlyArray<DailyPoint>> {
  const rows = await db
    .prepare(
      `SELECT date, metric_type, value, meta
       FROM vitals_daily
       WHERE metric_type = ? AND date BETWEEN ? AND ?
       ORDER BY date ASC`,
    )
    .bind(metricType, from, to)
    .all<{ date: string; metric_type: string; value: number; meta: string | null }>();
  return rows.results.map((r) => ({
    date: r.date,
    metricType: r.metric_type,
    value: r.value,
    meta: r.meta,
  }));
}

export async function selectIntradayByDate(
  db: D1Database,
  metricType: string,
  dateFrom: string,
  dateTo: string,
): Promise<ReadonlyArray<IntradayPoint>> {
  const rows = await db
    .prepare(
      `SELECT timestamp, value
       FROM vitals
       WHERE metric_type = ? AND timestamp >= ? AND timestamp < ?
       ORDER BY timestamp ASC`,
    )
    .bind(metricType, dateFrom, dateTo)
    .all<{ timestamp: string; value: number }>();
  return rows.results.map((r) => ({ timestamp: r.timestamp, value: r.value }));
}
