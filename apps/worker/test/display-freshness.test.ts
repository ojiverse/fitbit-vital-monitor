import type { CollectionInfo, CollectionSource } from "@fitbit-vital-monitor/contract";
import { describe, expect, it } from "vitest";
import { classifyCollectionFreshness } from "../../gui/src/lib/format";
import { METRIC_SOURCES } from "../../gui/src/lib/metric-catalog";
import type { MetricType } from "../src/types";

const now = new Date("2026-12-04T12:00:00Z");
const healthy: CollectionSource = {
  source: "heart-rate",
  state: "ok",
  lastSuccessAt: now.toISOString(),
  lastAttemptAt: now.toISOString(),
  errorStatus: null,
  errorReason: null,
};
function collection(overrides: Partial<CollectionSource> = {}): CollectionInfo {
  return { metricSources: METRIC_SOURCES, sources: [{ ...healthy, ...overrides }] };
}
function classify(timestamp: string, info: CollectionInfo | undefined = collection()) {
  return classifyCollectionFreshness(timestamp, "intraday", "heart_rate", info, now);
}

describe("collector-aware freshness", () => {
  it.each([
    ["2026-12-04T11:45:00Z", "live"],
    ["2026-12-04T11:00:00Z", "fresh"],
    ["2026-12-04T08:00:00Z", "delayed"],
  ])("classifies healthy intraday %s as %s", (timestamp, level) => {
    expect(classify(timestamp).level).toBe(level);
  });
  it.each([
    ["2026-12-04", "live"],
    ["2026-12-03", "fresh"],
    ["2026-12-02", "delayed"],
  ])("classifies healthy daily %s as %s", (timestamp, level) => {
    expect(
      classifyCollectionFreshness(timestamp, "daily", "steps", collection({ source: "steps" }), now)
        .level,
    ).toBe(level);
  });
  it.each(["auth_required", "transient_error", "permanent_error"] as const)(
    "shows %s even for recent samples",
    (state) => {
      expect(classify(now.toISOString(), collection({ state })).level).toBe("unavailable");
    },
  );
  it("uses two collection cadences, not the daily sample cadence", () => {
    expect(
      classify(now.toISOString(), collection({ lastSuccessAt: "2026-12-04T11:30:00Z" })).level,
    ).toBe("live");
    expect(
      classify(now.toISOString(), collection({ lastSuccessAt: "2026-12-04T11:29:59Z" })).level,
    ).toBe("unavailable");
    const info = collection({ source: "sleep", lastSuccessAt: "2026-12-04T10:00:00Z" });
    expect(
      classifyCollectionFreshness("2026-12-01", "daily", "sleep_duration", info, now).level,
    ).toBe("delayed");
  });
  it("handles missing and invalid success times", () => {
    for (const lastSuccessAt of [null, "invalid"]) {
      expect(classify(now.toISOString(), collection({ lastSuccessAt })).level).toBe("unavailable");
    }
    expect(classify(now.toISOString(), { metricSources: METRIC_SOURCES, sources: [] }).level).toBe(
      "unavailable",
    );
  });
  it("propagates the global OAuth failure without discarding the sample", () => {
    const info = collection();
    expect(
      classify(now.toISOString(), {
        ...info,
        sources: [...info.sources, { ...healthy, source: "oauth", state: "auth_required" }],
      }),
    ).toEqual({ level: "unavailable", reason: "auth required" });
  });
  it("retains sample-only Stale for older APIs", () => {
    expect(
      classifyCollectionFreshness("2026-12-01T00:00:00Z", "intraday", "heart_rate", undefined, now)
        .level,
    ).toBe("stale");
  });
  it("covers every monitor metric with the same map used by the API", () => {
    const map: Record<MetricType, string> = METRIC_SOURCES;
    expect(Object.keys(map)).toHaveLength(24);
    expect(map.steps).toBe("steps");
    expect(map.sleep_end).toBe("sleep");
  });
});
