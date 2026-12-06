import { type IntradayPoint, LIMITS, type SleepSession } from "@fitbit-vital-monitor/contract";
import { selectDailyRange, selectIntradayByDate } from "./queries";

const DAY = 86_400_000;

export async function intradayHistory(
  db: D1Database,
  archive: Pick<R2Bucket, "get"> | undefined,
  metric: string,
  from: string,
  to: string,
  includeArchive: boolean,
): Promise<ReadonlyArray<IntradayPoint>> {
  const start = Date.parse(from);
  const end = Date.parse(to);
  // Bound storage work independently of the interface that calls the read model.
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 14 * DAY)
    throw new RangeError("Intraday window must be positive and at most 14 days");
  if (includeArchive && !archive) throw new Error("Archive binding unavailable");
  const points = new Map<string, IntradayPoint>();
  if (includeArchive && archive) {
    for (let day = Math.floor(start / DAY) * DAY; day < end; day += DAY) {
      const object = await archive.get(`archive/${new Date(day).toISOString().slice(0, 10)}.jsonl`);
      if (!object) continue;
      for (const line of (await object.text()).split("\n")) {
        if (!line.trim()) continue;
        const row = JSON.parse(line) as { metricType: string; timestamp: string; value: number };
        const time = Date.parse(row.timestamp);
        if (
          row.metricType === metric &&
          time >= start &&
          time < end &&
          Number.isFinite(row.value)
        ) {
          const timestamp = new Date(time).toISOString();
          points.set(timestamp, { timestamp, value: row.value });
        }
      }
    }
  }
  // Live rows win when a retention sweep leaves the same sample in both stores.
  for (const row of await selectIntradayByDate(db, metric, from, to)) {
    const timestamp = new Date(row.timestamp).toISOString();
    points.set(timestamp, { timestamp, value: row.value });
  }
  return [...points.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function instant(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? new Date(value).toISOString()
    : null;
}
const stages = ["deep", "light", "rem", "wake"] as const;

export async function sleepHistory(
  db: D1Database,
  from: string,
  to: string,
  includeSegments: boolean,
): Promise<SleepSession[]> {
  const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
  if (
    !Number.isFinite(days) ||
    days < 1 ||
    days > LIMITS.sleepRangeDays ||
    (includeSegments && days > LIMITS.sleepSegmentsRangeDays)
  )
    throw new RangeError("Sleep window exceeds the allowed range");
  const [durations, efficiencies, starts, ends] = await Promise.all(
    ["sleep_duration", "sleep_efficiency", "sleep_start", "sleep_end"].map((metric) =>
      selectDailyRange(db, metric, from, to),
    ),
  );
  const sessions: SleepSession[] = [];
  for (const row of durations ?? []) {
    let meta: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.meta ?? "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        meta = parsed as Record<string, unknown>;
    } catch {
      /* Historical metadata is optional. */
    }
    const fromSeconds = (rows: typeof starts) => {
      const value = rows?.find((r) => r.date === row.date)?.value;
      return value !== undefined ? instant(new Date(value * 1000).toISOString()) : null;
    };
    const start = instant(meta.startIso) ?? fromSeconds(starts);
    const end = instant(meta.endIso) ?? fromSeconds(ends);
    // Historical rows without session boundaries cannot be represented as a session.
    if (!start || !end) continue;
    const stageData = meta.stages as Record<string, unknown> | undefined;
    const validStages =
      stageData &&
      stages.every(
        (s) =>
          typeof stageData[s] === "number" && Number.isFinite(stageData[s]) && stageData[s] >= 0,
      );
    const session: SleepSession = {
      date: row.date,
      start,
      end,
      durationSeconds: row.value,
      efficiencyPercent: efficiencies?.find((r) => r.date === row.date)?.value ?? null,
      stages: validStages
        ? (Object.fromEntries(stages.map((s) => [s, stageData[s]])) as SleepSession["stages"])
        : null,
    };
    if (includeSegments) {
      session.segments = Array.isArray(meta.segments)
        ? meta.segments.flatMap((segment) => {
            if (!segment || typeof segment !== "object") return [];
            const start = instant(segment.start ?? segment.startIso);
            const stage = segment.stage ?? segment.level;
            if (
              !start ||
              !stages.includes(stage) ||
              !Number.isFinite(segment.seconds) ||
              segment.seconds < 0
            )
              return [];
            return [
              {
                start,
                seconds: segment.seconds as number,
                stage: stage as (typeof stages)[number],
              },
            ];
          })
        : [];
    }
    sessions.push(session);
  }
  return sessions;
}

export function bucketIntraday(points: ReadonlyArray<IntradayPoint>, resolutionMinutes: number) {
  const buckets = new Map<
    number,
    { start: string; avg: number; min: number; max: number; samples: number }
  >();
  const size = resolutionMinutes * 60_000;
  for (const point of points) {
    const key = Math.floor(Date.parse(point.timestamp) / size) * size;
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.avg += (point.value - bucket.avg) / (bucket.samples + 1);
      bucket.min = Math.min(bucket.min, point.value);
      bucket.max = Math.max(bucket.max, point.value);
      bucket.samples++;
    } else
      buckets.set(key, {
        start: new Date(key).toISOString(),
        avg: point.value,
        min: point.value,
        max: point.value,
        samples: 1,
      });
  }
  return [...buckets.values()].sort((a, b) => a.start.localeCompare(b.start));
}
