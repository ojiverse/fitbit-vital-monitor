// Google Health source identifiers are shared by the API and dashboard.
export const METRIC_SOURCES = {
  heart_rate: "heart-rate",
  heart_rate_resting: "daily-resting-heart-rate",
  hrv_rmssd: "daily-heart-rate-variability",
  hrv_deep_rmssd: "daily-heart-rate-variability",
  breathing_rate: "daily-respiratory-rate",
  spo2: "daily-oxygen-saturation",
  skin_temperature_relative: "daily-sleep-temperature-derivations",
  cardio_score: "daily-vo2-max",
  steps: "steps",
  distance: "distance",
  calories: "total-calories",
  floors: "floors",
  azm_fat_burn: "active-zone-minutes",
  azm_cardio: "active-zone-minutes",
  azm_peak: "active-zone-minutes",
  azm_total: "active-zone-minutes",
  sleep_duration: "sleep",
  sleep_efficiency: "sleep",
  sleep_score: "sleep",
  sleep_start: "sleep",
  sleep_end: "sleep",
  weight: "weight",
  body_fat: "body-fat",
  bmi: "weight",
} as const;

export type CollectionSource = {
  readonly source: string;
  readonly state: "ok" | "transient_error" | "auth_required" | "permanent_error";
  readonly lastSuccessAt: string | null;
  readonly lastAttemptAt: string;
  readonly errorStatus: number | null;
  readonly errorReason: string | null;
};

export type CollectionInfo = {
  readonly sources: ReadonlyArray<CollectionSource>;
  readonly metricSources: Readonly<Record<string, string>>;
};

export function sourceCadenceSeconds(source: string): number {
  return [
    "heart-rate",
    "steps",
    "distance",
    "floors",
    "total-calories",
    "active-zone-minutes",
  ].includes(source)
    ? 900
    : 3600;
}
