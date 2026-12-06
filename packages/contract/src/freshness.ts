import { type CollectionInfo, type CollectionSource, sourceCadenceSeconds } from "./collection";

export type FreshnessLevel = "live" | "fresh" | "stale" | "unknown";
export type Freshness = {
  level: FreshnessLevel | "delayed" | "unavailable";
  reason?: "auth_required" | "upstream_error" | "collector_inactive" | "no_newer_upstream_data";
  ageSeconds: number | null;
};

// Daily values are civil dates, not instants. The caller supplies its own today.
function sampleFreshness(iso: string, kind: "intraday" | "daily", now: Date, today: string) {
  if (kind === "intraday") {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts))
      return { level: "unknown" as const, ageSeconds: Number.POSITIVE_INFINITY };
    const diff = Math.max(0, Math.round((now.getTime() - ts) / 1000));
    return {
      level:
        diff <= 1800 ? ("live" as const) : diff <= 7200 ? ("fresh" as const) : ("stale" as const),
      ageSeconds: diff,
    };
  }
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return { level: "unknown" as const, ageSeconds: Number.POSITIVE_INFINITY };
  const target = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const [y, month, d] = today.split("-").map(Number);
  const start = new Date(y ?? 0, (month ?? 1) - 1, d ?? 1);
  const diffDays = Math.round((start.getTime() - target.getTime()) / 86400000);
  return {
    level:
      diffDays <= 0 ? ("live" as const) : diffDays === 1 ? ("fresh" as const) : ("stale" as const),
    ageSeconds: Math.max(0, diffDays) * 86400,
  };
}
function localToday(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// Sample-only API retained for the dashboard and older API responses.
export function classifySampleFreshness(iso: string, kind: "intraday" | "daily", now = new Date()) {
  return sampleFreshness(iso, kind, now, localToday(now));
}

export function classifyFreshness(input: {
  observed: string;
  kind: "intraday" | "daily";
  today: string;
  now: Date;
  source: CollectionSource | undefined;
  oauth: CollectionSource | undefined;
}): Freshness {
  const sample = sampleFreshness(input.observed, input.kind, input.now, input.today);
  const ageSeconds = Number.isFinite(sample.ageSeconds) ? sample.ageSeconds : null;
  const failing = input.oauth && input.oauth.state !== "ok" ? input.oauth : input.source;
  if (failing && failing.state !== "ok") {
    return {
      level: "unavailable",
      reason: failing.state === "auth_required" ? "auth_required" : "upstream_error",
      ageSeconds,
    };
  }
  const status = input.source;
  const success = status?.lastSuccessAt ? Date.parse(status.lastSuccessAt) : Number.NaN;
  if (
    !status ||
    !Number.isFinite(success) ||
    input.now.getTime() - success > 2 * sourceCadenceSeconds(status.source) * 1000
  ) {
    return { level: "unavailable", reason: "collector_inactive", ageSeconds };
  }
  if (sample.level === "stale")
    return { level: "delayed", reason: "no_newer_upstream_data", ageSeconds };
  return { level: sample.level, ageSeconds };
}

// Keep the dashboard's existing display reasons and object shapes unchanged.
export function classifyCollectionFreshness(
  iso: string,
  kind: "intraday" | "daily",
  metric: string,
  collection: CollectionInfo | undefined,
  now = new Date(),
): { level: FreshnessLevel | "delayed" | "unavailable"; reason?: string; ageSeconds?: number } {
  if (!collection) return classifySampleFreshness(iso, kind, now);
  const result = classifyFreshness({
    observed: iso,
    kind,
    now,
    today: localToday(now),
    source: collection.sources.find((s) => s.source === collection.metricSources[metric]),
    oauth: collection.sources.find((s) => s.source === "oauth"),
  });
  const reasons = {
    auth_required: "auth required",
    upstream_error: "upstream error",
    collector_inactive: "collector inactive",
    no_newer_upstream_data: "upstream has no newer data",
  };
  return result.reason
    ? { level: result.level, reason: reasons[result.reason] }
    : { level: result.level, ageSeconds: result.ageSeconds ?? Number.POSITIVE_INFINITY };
}
