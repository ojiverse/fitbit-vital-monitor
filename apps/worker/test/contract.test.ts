import {
  AUXILIARY_SOURCES,
  METRIC_CATALOG,
  METRIC_SOURCES,
  classifyFreshness,
} from "@fitbit-vital-monitor/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCollection } from "../src/collector/run-collection";
import { backfillSteps } from "../src/cron/backfill";
import { runHighFrequency } from "../src/cron/high-frequency";
import { runHourly } from "../src/cron/hourly";
import { createFakeEnv } from "./helpers/fake-env";

vi.mock("../src/collector/run-collection", () => ({ runCollection: vi.fn(async () => new Set()) }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("catalog and the actual cron steps agree in both directions", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-02T12:00:00Z"));
  const env = createFakeEnv();
  await runHighFrequency(env);
  await runHourly(env);
  const scheduled = new Set(
    vi.mocked(runCollection).mock.calls.flatMap((call) => call[1].map((step) => step.source)),
  );
  const declared = new Set([
    ...Object.values(METRIC_CATALOG).map((metric) => metric.source),
    ...Object.values(AUXILIARY_SOURCES),
  ]);
  expect([...scheduled].sort()).toEqual([...declared].sort());
  vi.setSystemTime(new Date("2026-11-03T12:00:00Z"));
  const historical = new Set(backfillSteps(env, "2026-11-02").map((step) => step.source));
  expect([...historical].sort()).toEqual(
    [...declared].filter((source) => source !== AUXILIARY_SOURCES.devices).sort(),
  );
  expect(
    Object.fromEntries(Object.entries(METRIC_CATALOG).map(([key, info]) => [key, info.source])),
  ).toEqual(METRIC_SOURCES);
});

describe("domain freshness", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const source = {
    source: "steps",
    state: "ok" as const,
    lastSuccessAt: now.toISOString(),
    lastAttemptAt: now.toISOString(),
    errorStatus: null,
    errorReason: null,
  };
  it.each([
    ["2026-12-04", "live"],
    ["2026-12-03", "fresh"],
    ["2026-12-02", "delayed"],
  ])("classifies daily %s using caller today", (observed, level) => {
    expect(
      classifyFreshness({
        observed,
        kind: "daily",
        today: "2026-12-04",
        now,
        source,
        oauth: undefined,
      }).level,
    ).toBe(level);
  });
  it("uses explicit civil today rather than the server's local day", () => {
    expect(
      classifyFreshness({
        observed: "2026-12-04",
        kind: "daily",
        today: "2026-12-05",
        now,
        source,
        oauth: undefined,
      }),
    ).toEqual({ level: "fresh", ageSeconds: 86400 });
  });
  it("emits nullable age and machine-readable failure reasons", () => {
    expect(
      classifyFreshness({
        observed: "bad",
        kind: "intraday",
        today: "2026-12-04",
        now,
        source,
        oauth: undefined,
      }),
    ).toEqual({ level: "unknown", ageSeconds: null });
    expect(
      classifyFreshness({
        observed: now.toISOString(),
        kind: "intraday",
        today: "2026-12-04",
        now,
        source,
        oauth: { ...source, state: "auth_required" },
      }),
    ).toEqual({ level: "unavailable", reason: "auth_required", ageSeconds: 0 });
  });
});
