import { METRIC_CATALOG, type MetricType } from "@fitbit-vital-monitor/contract";
import { z } from "zod";

export const metric = z.enum(Object.keys(METRIC_CATALOG) as [MetricType, ...MetricType[]]);
export const dailyMetric = z.enum(
  Object.keys(METRIC_CATALOG).filter((m) => METRIC_CATALOG[m as MetricType].kind === "daily") as [
    MetricType,
    ...MetricType[],
  ],
);
export const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine(
    (s) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s,
    "Use a real calendar date",
  );
export const freshness = z.object({
  level: z.enum(["live", "fresh", "stale", "delayed", "unavailable", "unknown"]),
  reason: z
    .enum(["auth_required", "upstream_error", "collector_inactive", "no_newer_upstream_data"])
    .optional(),
  ageSeconds: z.number().nullable(),
});
const state = z.enum(["ok", "transient_error", "auth_required", "permanent_error"]);
export const device = z.object({
  type: z.string(),
  batteryLevel: z.number().nullable(),
  lastSyncAt: z.string(),
});
export const source = z.object({
  source: z.string(),
  state,
  lastAttemptAt: z.string(),
  lastSuccessAt: z.string().nullable(),
  errorStatus: z.number().nullable(),
  errorReason: z.string().nullable(),
  nextAttemptAfter: z.string().nullable(),
});
export const outputs = {
  latest: z.object({
    measurements: z.array(
      z.object({
        metric,
        value: z.number(),
        unit: z.string(),
        observedAt: z.string(),
        kind: z.enum(["intraday", "daily"]),
        freshness,
        collector: z.object({ state, lastSuccessAt: z.string().nullable() }).nullable(),
      }),
    ),
    devices: z.array(device),
  }),
  daily: z.object({
    metric,
    unit: z.string(),
    dateSemantics: z.enum(["civil_day", "wake_up_day", "instant"]),
    points: z.array(z.object({ date: z.string(), value: z.number() })),
    coverage: z.object({
      first: z.string().nullable(),
      last: z.string().nullable(),
      count: z.number(),
    }),
    freshness,
  }),
  intraday: z.object({
    metric: z.literal("heart_rate"),
    unit: z.string(),
    buckets: z.array(
      z.object({
        start: z.string(),
        avg: z.number(),
        min: z.number(),
        max: z.number(),
        samples: z.number(),
      }),
    ),
    coverage: z.object({
      firstSampleAt: z.string().nullable(),
      lastSampleAt: z.string().nullable(),
      sampleCount: z.number(),
    }),
    freshness,
  }),
  sleep: z.object({
    sessions: z.array(
      z.object({
        date: z.string(),
        start: z.string(),
        end: z.string(),
        durationSeconds: z.number(),
        efficiencyPercent: z.number().nullable(),
        stages: z
          .object({ deep: z.number(), light: z.number(), rem: z.number(), wake: z.number() })
          .nullable(),
        segments: z
          .array(
            z.object({
              start: z.string(),
              seconds: z.number(),
              stage: z.enum(["deep", "light", "rem", "wake"]),
            }),
          )
          .optional(),
      }),
    ),
    freshness,
  }),
  status: z.object({
    sources: z.array(source),
    tokenExpiresAt: z.string().nullable(),
    devices: z.array(device),
    explanation: z.string(),
  }),
};
export const envelope = { generatedAt: z.string(), timezone: z.string() };
