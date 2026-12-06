import { describe, expect, it } from "vitest";
import { renderExposition } from "../src/metrics/exposition";

describe("renderExposition — additional cases", () => {
  it("produces an empty-ish output when there is no data", () => {
    const out = renderExposition({
      now: new Date("2024-06-15T00:00:00Z"),
      intradayLatest: [],
      dailyLatest: [],
      collectors: [],
      token: null,
      sleepStages: [],
      devices: [],
    });
    expect(out).toBe("\n");
  });

  it("emits HELP and TYPE exactly once per metric family", () => {
    const out = renderExposition({
      now: new Date("2024-06-15T00:00:00Z"),
      intradayLatest: [],
      dailyLatest: [
        { metricType: "azm_fat_burn", timestamp: "2024-06-15", value: 10 },
        { metricType: "azm_cardio", timestamp: "2024-06-15", value: 5 },
        { metricType: "azm_peak", timestamp: "2024-06-15", value: 1 },
        { metricType: "azm_total", timestamp: "2024-06-15", value: 16 },
      ],
      collectors: [],
      token: null,
      sleepStages: [],
      devices: [],
    });
    const helpCount = (out.match(/# HELP fitbit_active_zone_minutes_today /g) ?? []).length;
    const typeCount = (out.match(/# TYPE fitbit_active_zone_minutes_today /g) ?? []).length;
    expect(helpCount).toBe(1);
    expect(typeCount).toBe(1);
    expect(out).toContain('fitbit_active_zone_minutes_today{zone="fat_burn"} 10');
    expect(out).toContain('fitbit_active_zone_minutes_today{zone="total"} 16');
  });

  it("emits collector health and omits last success when never successful", () => {
    const now = new Date("2024-06-15T12:00:00Z");
    const out = renderExposition({
      now,
      intradayLatest: [],
      dailyLatest: [],
      collectors: [
        {
          source: "oauth",
          state: "auth_required",
          last_attempt_at: now.toISOString(),
          last_success_at: null,
          error_status: 400,
          error_reason: "invalid_grant",
          error_since: now.toISOString(),
          next_attempt_after: null,
          fingerprint: null,
          worker_version: null,
          consecutive_failures: 1,
        },
      ],
      token: null,
      sleepStages: [],
      devices: [],
    });
    expect(out).toContain('fitbit_collector_up{source="oauth"} 0');
    expect(out).not.toContain("fitbit_collector_last_success_timestamp_seconds");
    expect(out).not.toContain("fitbit_api_rate_limit_");
  });

  it("omits battery metric when batteryLevel is null but still emits last-sync", () => {
    const out = renderExposition({
      now: new Date("2024-06-15T12:00:00Z"),
      intradayLatest: [],
      dailyLatest: [],
      collectors: [],
      token: null,
      sleepStages: [],
      devices: [
        {
          id: "d1",
          type: "SCALE",
          batteryLevel: null,
          lastSyncAt: "2024-06-15T10:00:00.000Z",
          updatedAt: "2024-06-15T10:00:00.000Z",
        },
      ],
    });
    expect(out).not.toContain("fitbit_device_battery_percent");
    expect(out).toContain(
      'fitbit_device_last_sync_timestamp_seconds{device_id="d1",device_type="SCALE"}',
    );
  });

  it("escapes label values containing quotes or backslashes", () => {
    const out = renderExposition({
      now: new Date("2024-06-15T12:00:00Z"),
      intradayLatest: [],
      dailyLatest: [],
      collectors: [],
      token: null,
      sleepStages: [],
      devices: [
        {
          id: 'weird"id\\',
          type: "TRACKER",
          batteryLevel: 10,
          lastSyncAt: "2024-06-15T10:00:00.000Z",
          updatedAt: "2024-06-15T10:00:00.000Z",
        },
      ],
    });
    expect(out).toContain('device_id="weird\\"id\\\\"');
  });
});
