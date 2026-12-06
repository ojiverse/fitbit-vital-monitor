import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GAP_START, backfillSteps, oldestMissingDate } from "../src/cron/backfill";
import * as backfill from "../src/cron/backfill";
import { runHighFrequency } from "../src/cron/high-frequency";
import { upsertDaily } from "../src/db/vitals";
import * as endpoints from "../src/google-health/endpoints";
import { UpstreamError } from "../src/google-health/errors";
import { fetchHeartIntraday } from "../src/ingest/fetchers";
import { createFakeEnv } from "./helpers/fake-env";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-04T03:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function dailyComplete(env: ReturnType<typeof createFakeEnv>, date: string) {
  await upsertDaily(env.DB, date, "steps", 100);
  await upsertDaily(env.DB, date, "sleep_duration", 20000);
}

describe("gap backfill", () => {
  it("chooses the oldest missing day, never before the gap or today", async () => {
    const env = createFakeEnv();
    await dailyComplete(env, "2026-11-01");
    expect(await oldestMissingDate(env)).toBe(GAP_START);
    expect(() => backfillSteps(env, "2026-11-01")).toThrow("outside gap window");
    expect(() => backfillSteps(env, "2026-12-04")).toThrow("outside gap window");
    vi.setSystemTime(new Date("2026-11-02T03:00:00Z"));
    expect(await oldestMissingDate(env)).toBeNull();
    expect(env.ARCHIVE.store.size).toBe(0);
  });

  it("does not infer successful completion from existing measurements or archive objects", async () => {
    const env = createFakeEnv();
    await dailyComplete(env, GAP_START);
    await env.ARCHIVE.put("archive/2026-11-01.jsonl", "historical object\n");
    await env.ARCHIVE.put("archive/2026-11-02.jsonl", "historical object\n");
    expect(await oldestMissingDate(env)).toBe(GAP_START);
  });

  it("uses persisted completion for both old and recent empty days", async () => {
    vi.setSystemTime(new Date("2026-11-04T03:00:00Z"));
    const env = createFakeEnv();
    await env.DB.prepare("INSERT INTO backfill_completed_days (date) VALUES (?)")
      .bind(GAP_START)
      .run();
    expect(await oldestMissingDate(env)).toBe("2026-11-03");
    await env.DB.prepare("INSERT INTO backfill_completed_days (date) VALUES (?)")
      .bind("2026-11-03")
      .run();
    expect(await oldestMissingDate(env)).toBeNull();
  });

  it("routes old minute HR straight to R2 and replay keeps line counts unchanged", async () => {
    const env = createFakeEnv();
    vi.spyOn(endpoints, "getHeartRateIntraday").mockResolvedValue([
      { timestamp: "2026-11-01T15:00:00.000Z", value: 60 },
      { timestamp: "2026-11-02T14:59:00.000Z", value: 62 },
    ]);
    for (let i = 0; i < 2; i++) {
      await backfillSteps(env, GAP_START)[0]?.run("t");
    }
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first()).toEqual({ n: 0 });
    expect(env.ARCHIVE.store.size).toBe(2);
    for (const object of env.ARCHIVE.store.values())
      expect(object.body.trim().split("\n")).toHaveLength(1);
  });

  it("routes recent HR to D1 without duplicating samples", async () => {
    const env = createFakeEnv();
    vi.spyOn(endpoints, "getHeartRateIntraday").mockResolvedValue([
      { timestamp: "2026-12-02T15:00:00.000Z", value: 60 },
    ]);
    await fetchHeartIntraday(env, "t", "2026-12-03", true);
    await fetchHeartIntraday(env, "t", "2026-12-03", true);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first()).toEqual({ n: 1 });
    expect(env.ARCHIVE.store.size).toBe(0);
  });

  it("keeps a failed or back-off-skipped day pending, then completes on retry", async () => {
    const env = createFakeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ dataPoints: [], rollupDataPoints: [] }))),
    );
    const hrv = vi
      .spyOn(endpoints, "getHrv")
      .mockRejectedValueOnce(new UpstreamError("transient", 503, "UNAVAILABLE"));
    await runHighFrequency(env);
    expect(await oldestMissingDate(env)).toBe(GAP_START);
    await runHighFrequency(env);
    expect(hrv).toHaveBeenCalledTimes(1);
    expect(await oldestMissingDate(env)).toBe(GAP_START);
    vi.advanceTimersByTime(16 * 60 * 1000);
    await runHighFrequency(env);
    expect(hrv).toHaveBeenCalledTimes(2);
    expect(await oldestMissingDate(env)).toBe("2026-11-03");
  });

  it("does not confuse today's successful source with a failed backfill source", async () => {
    const env = createFakeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ dataPoints: [], rollupDataPoints: [] }))),
    );
    vi.spyOn(endpoints, "getHeartRateIntraday")
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new UpstreamError("transient", 503, "UNAVAILABLE"));
    await runHighFrequency(env);
    expect(await oldestMissingDate(env)).toBe(GAP_START);
  });

  it("leaves interrupted steps pending after a backfill 401", async () => {
    const env = createFakeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ dataPoints: [], rollupDataPoints: [] }))),
    );
    vi.spyOn(endpoints, "getHeartRateIntraday")
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new UpstreamError("auth", 401, "UNAUTHENTICATED"));
    const sleep = vi.spyOn(endpoints, "getSleep");
    await runHighFrequency(env);
    expect(sleep).not.toHaveBeenCalled();
    expect(await oldestMissingDate(env)).toBe(GAP_START);
  });

  it("replaying a completed day keeps completion and daily rows unique", async () => {
    const env = createFakeEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ dataPoints: [], rollupDataPoints: [] }))),
    );
    vi.spyOn(endpoints, "getActivityRollup").mockResolvedValue({
      steps: 100,
      distanceMeters: null,
      floors: null,
      calories: null,
      azm: null,
    });
    vi.spyOn(backfill, "oldestMissingDate").mockResolvedValue(GAP_START);
    await runHighFrequency(env);
    await runHighFrequency(env);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM backfill_completed_days").first(),
    ).toEqual({ n: 1 });
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals_daily WHERE date = ?")
        .bind(GAP_START)
        .first(),
    ).toEqual({ n: 1 });
  });

  it("collects only one gap day alongside today's high-frequency sources", async () => {
    const env = createFakeEnv();
    const dates: string[] = [];
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("heart-rate/dataPoints:rollUp")) {
        dates.push(JSON.parse(init?.body as string).range.startTime.slice(0, 10));
      }
      return new Response(JSON.stringify({ dataPoints: [], rollupDataPoints: [] }));
    });
    vi.stubGlobal("fetch", fetch);
    await runHighFrequency(env);
    expect(dates).toEqual(["2026-12-03", "2026-11-01"]);
    expect(fetch).toHaveBeenCalledTimes(22);
    expect(await oldestMissingDate(env)).toBe("2026-11-03");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals_daily").first()).toEqual({
      n: 0,
    });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first()).toEqual({ n: 0 });
    expect(env.ARCHIVE.store.size).toBe(0);
    await runHighFrequency(env);
    expect(await oldestMissingDate(env)).toBe("2026-11-04");
    expect(dates).toEqual(["2026-12-03", "2026-11-01", "2026-12-03", "2026-11-02"]);
    expect(
      await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals_daily WHERE date < ?")
        .bind(GAP_START)
        .first(),
    ).toEqual({ n: 0 });
  });
});
