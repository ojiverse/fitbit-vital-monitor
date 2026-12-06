export * from "./collection";
export * from "./freshness";
export * from "./storage";

import { METRIC_SOURCES } from "./collection";
import type { Freshness } from "./freshness";

export type MetricType = keyof typeof METRIC_SOURCES;
export type MetricKind = "intraday" | "daily";
export type CivilDate = string;
export type Instant = string;
export type MetricInfo = {
  metric: MetricType;
  kind: MetricKind;
  unit: string;
  description: string;
  dateSemantics: "civil_day" | "wake_up_day" | "instant";
  source: string;
};

const DEFINITIONS: Record<MetricType, readonly [string, string]> = {
  heart_rate: ["bpm", "Latest minute rollup average"],
  heart_rate_resting: ["bpm", "Daily resting heart rate"],
  hrv_rmssd: ["ms", "Daily RMSSD heart rate variability"],
  hrv_deep_rmssd: ["ms", "Deep-sleep RMSSD heart rate variability"],
  breathing_rate: ["breaths/min", "Respiratory rate during sleep"],
  spo2: ["%", "Daily average oxygen saturation; bounds are confidence bounds, not extrema"],
  skin_temperature_relative: ["°C", "Nightly temperature minus baseline"],
  cardio_score: ["mL/kg/min", "Exact daily VO2 max, not a Fitbit range midpoint"],
  steps: ["steps", "Daily step rollup"],
  distance: ["m", "Daily distance rollup"],
  calories: ["kcal", "Total calories including basal metabolism"],
  floors: ["floors", "Daily floors climbed"],
  azm_fat_burn: ["min", "Fat-burn active zone minutes"],
  azm_cardio: ["min", "Cardio active zone minutes"],
  azm_peak: ["min", "Peak active zone minutes"],
  azm_total: ["min", "Total active zone minutes"],
  sleep_duration: ["s", "Processed main sleep period"],
  sleep_efficiency: ["%", "Asleep minutes divided by sleep-period minutes"],
  sleep_score: ["score", "Not collected; retained for historical compatibility"],
  sleep_start: ["Unix seconds", "Main sleep start"],
  sleep_end: ["Unix seconds", "Main sleep end"],
  weight: ["kg", "Latest daily weight"],
  body_fat: ["%", "Latest daily body fat"],
  bmi: ["kg/m²", "Derived weight divided by height squared; omitted without height"],
};

export const METRIC_CATALOG = Object.fromEntries(
  (Object.keys(METRIC_SOURCES) as MetricType[]).map((metric) => [
    metric,
    {
      metric,
      kind: metric === "heart_rate" ? "intraday" : "daily",
      unit: DEFINITIONS[metric][0],
      description: DEFINITIONS[metric][1],
      dateSemantics:
        metric === "heart_rate"
          ? "instant"
          : metric.startsWith("sleep_")
            ? "wake_up_day"
            : "civil_day",
      source: METRIC_SOURCES[metric],
    },
  ]),
) as Readonly<Record<MetricType, MetricInfo>>;

// Collection-only sources support catalog measurements or device diagnostics.
export const AUXILIARY_SOURCES = { height: "height", devices: "paired-devices" } as const;
export const LIMITS = {
  dailyRangeDays: 366,
  sleepRangeDays: 31,
  sleepSegmentsRangeDays: 7,
  intradayDays: 1,
} as const;
export type SourceStatus = import("./collection").CollectionSource & {
  readonly nextAttemptAfter: Instant | null;
};
export type Measurement = {
  metric: MetricType;
  value: number;
  observedAt: Instant | CivilDate;
  freshness: Freshness;
};
export type CollectionStatus = {
  sources: SourceStatus[];
  tokenExpiresAt: Instant | null;
  generatedAt: Instant;
};
export type SleepSession = {
  date: CivilDate;
  start: Instant;
  end: Instant;
  durationSeconds: number;
  efficiencyPercent: number | null;
  stages: Record<"deep" | "light" | "rem" | "wake", number> | null;
  segments?: ReadonlyArray<{
    start: Instant;
    seconds: number;
    stage: "deep" | "light" | "rem" | "wake";
  }>;
};
