import {
  type CollectionInfo,
  type CollectionStatus,
  type DailyPoint,
  type Device,
  type IntradayPoint,
  type LatestSample,
  METRIC_CATALOG,
  METRIC_SOURCES,
  type Measurement,
  type MetricType,
  type SleepSession,
  classifyFreshness,
} from "@fitbit-vital-monitor/contract";
import { listCollectorStatus } from "./collector-status";
import { intradayHistory, sleepHistory } from "./history";
export { bucketIntraday } from "./history";
import { selectDevices } from "./devices";
import { selectOAuthState } from "./oauth-state";
import {
  selectAllLatest,
  selectDailyRange,
  selectIntradayByDate,
  selectLatestDaily,
} from "./queries";

export {
  listCollectorStatus,
  selectDevices,
  selectOAuthState,
  selectAllLatest,
  selectDailyRange,
  selectIntradayByDate,
  selectLatestDaily,
};

export type LatestRaw = {
  intraday: ReadonlyArray<LatestSample>;
  daily: ReadonlyArray<LatestSample>;
  devices: ReadonlyArray<Device>;
  collection: CollectionInfo;
};
export interface VitalsReadModel {
  latest(): Promise<{
    intraday: Measurement[];
    daily: Measurement[];
    devices: ReadonlyArray<Device>;
    collection: CollectionStatus;
    raw: LatestRaw;
  }>;
  dailySeries(metric: string, from: string, to: string): Promise<ReadonlyArray<DailyPoint>>;
  intradaySeries(
    metric: string,
    from: string,
    to: string,
    opts: { archive: boolean },
  ): Promise<ReadonlyArray<IntradayPoint>>;
  sleepSessions(from: string, to: string, opts: { segments: boolean }): Promise<SleepSession[]>;
  collectionStatus(): Promise<CollectionStatus>;
  metrics(): Promise<{
    now: Date;
    intradayLatest: ReadonlyArray<LatestSample>;
    dailyLatest: ReadonlyArray<LatestSample>;
    collectors: Awaited<ReturnType<typeof listCollectorStatus>>;
    token: { expiresAt: Date } | null;
    sleepStages: ReadonlyArray<{ stage: string; seconds: number }>;
    devices: ReadonlyArray<Device>;
  }>;
}

function todayInTimezone(timezone: string, now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

// Unknown or Fitbit-era metadata must never prevent serving stored measurements.
export function extractSleepStages(
  meta: string | null,
): ReadonlyArray<{ stage: string; seconds: number }> {
  if (!meta) return [];
  try {
    const parsed = JSON.parse(meta) as { stages?: Record<string, number> };
    if (!parsed.stages) return [];
    return Object.entries(parsed.stages).map(([stage, seconds]) => ({ stage, seconds }));
  } catch {
    return [];
  }
}

export function createReadModel(deps: {
  db: D1Database;
  archive?: Pick<R2Bucket, "get">;
  timezone: string;
  now?: () => Date;
}): VitalsReadModel {
  const { db, timezone } = deps;
  const clock = deps.now ?? (() => new Date());
  async function status(now: Date): Promise<CollectionStatus> {
    const [rows, token] = await Promise.all([listCollectorStatus(db), selectOAuthState(db)]);
    return {
      sources: rows.map((s) => ({
        source: s.source,
        state: s.state,
        lastAttemptAt: s.last_attempt_at,
        lastSuccessAt: s.last_success_at,
        errorStatus: s.error_status,
        errorReason: s.error_reason,
        nextAttemptAfter: s.next_attempt_after,
      })),
      tokenExpiresAt: token?.expiresAt.toISOString() ?? null,
      generatedAt: now.toISOString(),
    };
  }
  return {
    async latest() {
      const now = clock();
      const [intraday, daily, devices, collection] = await Promise.all([
        selectAllLatest(db),
        selectLatestDaily(db),
        selectDevices(db),
        status(now),
      ]);
      const today = todayInTimezone(timezone, now);
      const measurements = (
        rows: ReadonlyArray<LatestSample>,
        kind: "intraday" | "daily",
      ): Measurement[] =>
        rows.flatMap((row) => {
          if (!Object.hasOwn(METRIC_CATALOG, row.metricType)) return [];
          const metric = row.metricType as MetricType;
          return [
            {
              metric,
              value: row.value,
              observedAt: row.timestamp,
              freshness: classifyFreshness({
                observed: row.timestamp,
                kind,
                today,
                now,
                source: collection.sources.find((s) => s.source === METRIC_SOURCES[metric]),
                oauth: collection.sources.find((s) => s.source === "oauth"),
              }),
            },
          ];
        });
      const rawCollection: CollectionInfo = {
        sources: collection.sources.map((s) => ({
          source: s.source,
          state: s.state,
          lastSuccessAt: s.lastSuccessAt,
          lastAttemptAt: s.lastAttemptAt,
          errorStatus: s.errorStatus,
          errorReason: s.errorReason,
        })),
        metricSources: METRIC_SOURCES,
      };
      return {
        intraday: measurements(intraday, "intraday"),
        daily: measurements(daily, "daily"),
        devices,
        collection,
        raw: { intraday, daily, devices, collection: rawCollection },
      };
    },
    dailySeries: (metric, from, to) => selectDailyRange(db, metric, from, to),
    intradaySeries: (metric, from, to, opts) =>
      opts.archive
        ? intradayHistory(db, deps.archive, metric, from, to, true)
        : selectIntradayByDate(db, metric, from, to),
    sleepSessions: (from, to, opts) => sleepHistory(db, from, to, opts.segments),
    collectionStatus: () => status(clock()),
    async metrics() {
      const now = clock();
      const today = todayInTimezone(timezone, now);
      const previous = new Date(`${today}T00:00:00Z`);
      previous.setUTCDate(previous.getUTCDate() - 1);
      const yesterday = previous.toISOString().slice(0, 10);
      const [intradayLatest, dailyLatest, collectors, token, sleepRows, devices] =
        await Promise.all([
          selectAllLatest(db),
          selectLatestDaily(db),
          listCollectorStatus(db),
          selectOAuthState(db),
          selectDailyRange(db, "sleep_duration", yesterday, today),
          selectDevices(db),
        ]);
      return {
        now,
        intradayLatest,
        dailyLatest,
        collectors,
        token,
        sleepStages: extractSleepStages(sleepRows[sleepRows.length - 1]?.meta ?? null),
        devices,
      };
    },
  };
}
