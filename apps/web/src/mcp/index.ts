import {
  LIMITS,
  METRIC_CATALOG,
  type MetricType,
  classifyFreshness,
} from "@fitbit-vital-monitor/contract";
import { type VitalsReadModel, bucketIntraday } from "@fitbit-vital-monitor/read-model";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { dailyMetric, date, envelope, metric, outputs } from "./schemas";

export type McpClock = { timezone: string; now: () => Date };
const DAY = 86_400_000;
// Stored diagnostics are not arbitrary text in the public MCP interface.
const PUBLIC_ERROR_REASONS = new Set([
  "invalid_grant",
  "invalid_client",
  "UNAUTHENTICATED",
  "PERMISSION_DENIED",
  "RESOURCE_EXHAUSTED",
  "INTERNAL",
  "INTERNAL_ERROR",
  "UNAVAILABLE",
  "DEADLINE_EXCEEDED",
  "INVALID_ARGUMENT",
  "NOT_FOUND",
  "UPSTREAM_ERROR",
  "NETWORK_ERROR",
]);
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const disclaimer =
  " Not a medical device. Delayed means no newer device/upstream data, not missing data; unavailable means collection is failing or inactive.";

function civilDate(time: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(time);
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

// Find the first instant of a civil day, including DST and non-hour offsets.
export function civilDayWindow(day: string, timezone: string): { from: string; to: string } {
  const midnight = Date.parse(`${day}T00:00:00Z`);
  const boundary = (target: string, center: number) => {
    let lo = center - 2 * DAY;
    let hi = center + 2 * DAY;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (civilDate(new Date(mid), timezone) < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const next = new Date(midnight + DAY).toISOString().slice(0, 10);
  const start = boundary(day, midnight);
  if (civilDate(new Date(start), timezone) !== day)
    throw new RangeError("This civil date does not exist in the configured timezone");
  return {
    from: new Date(start).toISOString(),
    to: new Date(boundary(next, midnight + DAY)).toISOString(),
  };
}

function range(from: string, to: string, max: number) {
  const days = (Date.parse(to) - Date.parse(from)) / DAY + 1;
  if (days < 1) throw new RangeError("from must be on or before to");
  if (days > max) throw new RangeError(`Range is ${days} days; the maximum is ${max}`);
}

/** Self-contained, read-only server. Routing, origin checks and rate limits belong to the web adapter. */
export function createVitalsMcpServer(readModel: VitalsReadModel, clock: McpClock): McpServer {
  const server = new McpServer({ name: "fitbit-vital-monitor", version: "1.0.0" });
  const stamp = () => ({ generatedAt: clock.now().toISOString(), timezone: clock.timezone });
  const safe =
    <T extends Record<string, unknown>>(
      name: string,
      schema: z.ZodType<T>,
      run: () => Promise<unknown>,
    ) =>
    async () => {
      const started = performance.now();
      let outcome = "ok";
      try {
        const result = schema.parse(await run());
        return {
          structuredContent: result,
          content: [{ type: "text" as const, text: JSON.stringify(result) }],
        };
      } catch (error) {
        if (error instanceof RangeError) {
          outcome = "invalid_arguments";
          return { isError: true, content: [{ type: "text" as const, text: error.message }] };
        }
        outcome = "storage_error";
        return {
          isError: true,
          content: [
            { type: "text" as const, text: "Storage temporarily unavailable; try again later." },
          ],
        };
      } finally {
        // No values, exception messages, credentials or upstream diagnostics.
        const entry = JSON.stringify({
          tool: name,
          outcome,
          durationMs: Math.round(performance.now() - started),
        });
        if (outcome === "storage_error") console.error(entry);
        else console.info(entry);
      }
    };
  const currentFreshness = async (name: MetricType) => {
    const latest = await readModel.latest();
    return (
      [...latest.daily, ...latest.intraday].find((m) => m.metric === name)?.freshness ?? {
        level: "unknown" as const,
        ageSeconds: null,
      }
    );
  };

  const latestOutput = outputs.latest.extend(envelope);
  server.registerTool(
    "get_latest_vitals",
    {
      description: `Read latest stored vitals. Intraday observedAt is a UTC instant; daily observedAt is a civil date in timezone, with sleep assigned to wake-up day.${disclaimer}`,
      annotations,
      inputSchema: z.object({
        metrics: z.array(metric).max(Object.keys(METRIC_CATALOG).length).optional(),
      }),
      outputSchema: latestOutput,
    },
    ({ metrics }) =>
      safe("get_latest_vitals", latestOutput, async () => {
        const latest = await readModel.latest();
        return {
          ...stamp(),
          measurements: [...latest.intraday, ...latest.daily]
            .filter((m) => !metrics || metrics.includes(m.metric))
            .map((m) => {
              const info = METRIC_CATALOG[m.metric];
              const source = latest.collection.sources.find((s) => s.source === info.source);
              return {
                ...m,
                unit: info.unit,
                kind: info.kind,
                collector: source
                  ? { state: source.state, lastSuccessAt: source.lastSuccessAt }
                  : null,
              };
            }),
          devices: latest.devices.map(({ type, batteryLevel, lastSyncAt }) => ({
            type,
            batteryLevel,
            lastSyncAt,
          })),
        };
      })(),
  );

  const dailyOutput = outputs.daily.extend(envelope);
  server.registerTool(
    "get_daily_series",
    {
      description: `Read up to 366 inclusive civil dates. Sleep metrics use wake-up dates; other daily metrics use civil days in timezone. Freshness describes the latest stored metric, not the historical window.${disclaimer}`,
      annotations,
      inputSchema: z.object({ metric: dailyMetric, from: date, to: date }),
      outputSchema: dailyOutput,
    },
    (args) =>
      safe("get_daily_series", dailyOutput, async () => {
        range(args.from, args.to, LIMITS.dailyRangeDays);
        const info = METRIC_CATALOG[args.metric];
        if (info.kind !== "daily")
          throw new RangeError(
            "Use get_intraday_series for heart_rate; this tool accepts daily metrics only",
          );
        const rows = await readModel.dailySeries(args.metric, args.from, args.to);
        return {
          ...stamp(),
          metric: args.metric,
          unit: info.unit,
          dateSemantics: info.dateSemantics,
          points: rows.map(({ date, value }) => ({ date, value })),
          coverage: {
            first: rows[0]?.date ?? null,
            last: rows.at(-1)?.date ?? null,
            count: rows.length,
          },
          freshness: await currentFreshness(args.metric),
        };
      })(),
  );

  const intradayOutput = outputs.intraday.extend(envelope);
  server.registerTool(
    "get_intraday_series",
    {
      description: `Read one civil day of heart rate in timezone, including historical R2 archive. Resolution is 1, 5 (default), 15 or 60 minutes; buckets use UTC boundaries. Freshness is for the newest returned sample. One day per call limits archive costs.${disclaimer}`,
      annotations,
      inputSchema: z.object({
        metric: z.literal("heart_rate"),
        date,
        resolutionMinutes: z
          .union([z.literal(1), z.literal(5), z.literal(15), z.literal(60)])
          .optional(),
      }),
      outputSchema: intradayOutput,
    },
    (args) =>
      safe("get_intraday_series", intradayOutput, async () => {
        const window = civilDayWindow(args.date, clock.timezone);
        const resolution = args.resolutionMinutes ?? 5;
        if (
          Math.ceil(Date.parse(window.to) / (60_000 * resolution)) -
            Math.floor(Date.parse(window.from) / (60_000 * resolution)) >
          1440
        )
          throw new RangeError(
            "This DST day exceeds 1440 one-minute buckets; use resolutionMinutes 5, 15 or 60",
          );
        const points = await readModel.intradaySeries(args.metric, window.from, window.to, {
          archive: true,
        });
        const collection = await readModel.collectionStatus();
        const now = clock.now();
        const last = points.at(-1)?.timestamp;
        const freshness = last
          ? classifyFreshness({
              observed: last,
              kind: "intraday",
              today: civilDate(now, clock.timezone),
              now,
              source: collection.sources.find((s) => s.source === METRIC_CATALOG.heart_rate.source),
              oauth: collection.sources.find((s) => s.source === "oauth"),
            })
          : { level: "unknown" as const, ageSeconds: null };
        return {
          ...stamp(),
          metric: args.metric,
          unit: "bpm",
          buckets: bucketIntraday(points, resolution),
          coverage: {
            firstSampleAt: points[0]?.timestamp ?? null,
            lastSampleAt: last ?? null,
            sampleCount: points.length,
          },
          freshness,
        };
      })(),
  );

  const sleepOutput = outputs.sleep.extend(envelope);
  server.registerTool(
    "get_sleep_sessions",
    {
      description: `Read sleep sessions by inclusive wake-up dates in timezone (31 days maximum, 7 with segments). Stage and segment durations are seconds; start/end are UTC instants. Historical rows without boundaries are omitted. Freshness describes the latest sleep measurement.${disclaimer}`,
      annotations,
      inputSchema: z.object({ from: date, to: date, includeSegments: z.boolean().optional() }),
      outputSchema: sleepOutput,
    },
    (args) =>
      safe("get_sleep_sessions", sleepOutput, async () => {
        range(
          args.from,
          args.to,
          args.includeSegments ? LIMITS.sleepSegmentsRangeDays : LIMITS.sleepRangeDays,
        );
        return {
          ...stamp(),
          sessions: await readModel.sleepSessions(args.from, args.to, {
            segments: args.includeSegments ?? false,
          }),
          freshness: await currentFreshness("sleep_duration"),
        };
      })(),
  );

  const statusOutput = outputs.status.extend(envelope);
  server.registerTool(
    "get_collection_status",
    {
      description: `Read collection health and device sync instants (UTC). Does not trigger collection. This tool has no date arguments.${disclaimer}`,
      annotations,
      inputSchema: z.object({}),
      outputSchema: statusOutput,
    },
    () =>
      safe("get_collection_status", statusOutput, async () => {
        const latest = await readModel.latest();
        return {
          ...stamp(),
          sources: latest.collection.sources.map((source) => ({
            ...source,
            errorReason:
              source.errorReason === null
                ? null
                : PUBLIC_ERROR_REASONS.has(source.errorReason)
                  ? source.errorReason
                  : "UPSTREAM_ERROR",
          })),
          tokenExpiresAt: latest.collection.tokenExpiresAt,
          devices: latest.devices.map(({ type, batteryLevel, lastSyncAt }) => ({
            type,
            batteryLevel,
            lastSyncAt,
          })),
          explanation:
            "Delayed: collector healthy, but device/upstream has no newer data. Unavailable: authentication, upstream error, or inactive collector. Unknown: insufficient collection history.",
        };
      })(),
  );

  server.registerResource(
    "metric_catalog",
    "fitbit-vital-monitor://catalog",
    {
      mimeType: "application/json",
      description:
        "Metric units, kinds, date semantics and historical definition differences. Not a medical device.",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({
            ...stamp(),
            metrics: Object.values(METRIC_CATALOG),
            historicalDifferences: [
              "SpO2 bounds are confidence bounds, not nightly extrema.",
              "Cardio score is exact daily VO2 max, not a Fitbit range midpoint.",
              "Sleep uses processed main sleep by wake-up date; legacy metadata may lack stages or boundaries.",
              "Sleep score is historical only and is not collected from Google Health.",
              "Sleep efficiency is asleep minutes divided by sleep-period minutes, rather than the Fitbit efficiency field.",
              "Relative skin temperature is nightly temperature minus baseline and is omitted without a baseline.",
              "BMI is derived from weight and height and is omitted without height.",
              "Google does not provide Fitbit-style rate-limit headers; those measurements are not collected.",
            ],
          }),
        },
      ],
    }),
  );
  return server;
}
