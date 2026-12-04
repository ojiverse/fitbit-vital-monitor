import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeArchive, runArchive } from "../src/cron/archive";
import { insertIntradaySamples, selectIntradayByDate } from "../src/db/vitals";
import { createFakeEnv } from "./helpers/fake-env";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("runArchive", () => {
  it("rejects a concurrent stale merge instead of losing a writer's samples", async () => {
    const env = createFakeEnv();
    const sample = {
      timestamp: "2024-06-05T09:00:00.000Z",
      metricType: "heart_rate" as const,
      value: 50,
    };
    const second = { ...sample, timestamp: "2024-06-05T10:00:00.000Z" };
    const results = await Promise.allSettled([
      mergeArchive(env.ARCHIVE, [sample]),
      mergeArchive(env.ARCHIVE, [second]),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    await mergeArchive(env.ARCHIVE, [sample, second]);
    expect(env.ARCHIVE.store.get("archive/2024-06-05.jsonl")?.body.trim().split("\n")).toHaveLength(
      2,
    );
  });
  it("replaying overlapping samples twice preserves line count and existing values", async () => {
    const env = createFakeEnv();
    const sample = {
      timestamp: "2024-06-05T09:00:00.000Z",
      metricType: "heart_rate" as const,
      value: 50,
    };
    await mergeArchive(env.ARCHIVE, [sample]);
    await mergeArchive(env.ARCHIVE, [{ ...sample, value: 99 }, sample]);
    const body = env.ARCHIVE.store.get("archive/2024-06-05.jsonl")?.body;
    await mergeArchive(env.ARCHIVE, [sample]);
    expect(env.ARCHIVE.store.get("archive/2024-06-05.jsonl")?.body).toBe(body);
    expect(body?.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(body ?? "").value).toBe(50);
  });

  it("processes at most three UTC days and leaves the backlog in D1", async () => {
    const env = createFakeEnv();
    await insertIntradaySamples(
      env.DB,
      ["01", "02", "03", "04"].map((day) => ({
        timestamp: `2024-06-${day}T10:00:00.000Z`,
        metricType: "heart_rate",
        value: 60,
      })),
    );
    await runArchive(env);
    expect(env.ARCHIVE.store.size).toBe(3);
    expect(await env.DB.prepare("SELECT timestamp FROM vitals").all()).toMatchObject({
      results: [{ timestamp: "2024-06-04T10:00:00.000Z" }],
    });
    await runArchive(env);
    expect(env.ARCHIVE.store.size).toBe(4);
  });

  it("retains expired rows inserted after the archive snapshot was selected", async () => {
    const env = createFakeEnv();
    const archived = {
      timestamp: "2024-06-08T11:59:00.000Z",
      metricType: "heart_rate" as const,
      value: 60,
    };
    const lateRows = [
      { ...archived, timestamp: "2024-06-08T11:58:00.000Z" },
      { ...archived, metricType: "steps" as const },
    ];
    await insertIntradaySamples(env.DB, [archived]);
    const put = env.ARCHIVE.put.bind(env.ARCHIVE);
    vi.spyOn(env.ARCHIVE, "put").mockImplementationOnce(async (key, value, options) => {
      await insertIntradaySamples(env.DB, lateRows);
      return put(key, value, options);
    });

    await runArchive(env);

    const body = env.ARCHIVE.store.get("archive/2024-06-08.jsonl")?.body ?? "";
    expect(
      body
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    ).toEqual([archived]);
    expect(
      await env.DB.prepare(
        "SELECT timestamp, metric_type AS metricType, value FROM vitals ORDER BY timestamp",
      ).all(),
    ).toMatchObject({ results: lateRows });

    await runArchive(env);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first()).toEqual({ n: 0 });
    expect(env.ARCHIVE.store.get("archive/2024-06-08.jsonl")?.body.trim().split("\n")).toHaveLength(
      3,
    );
  });

  it("deletes large snapshots in bounded batches", async () => {
    const env = createFakeEnv();
    await insertIntradaySamples(
      env.DB,
      Array.from({ length: 205 }, (_, minute) => ({
        timestamp: new Date(Date.UTC(2024, 5, 5, 0, minute)).toISOString(),
        metricType: "heart_rate" as const,
        value: 60,
      })),
    );
    const batch = vi.spyOn(env.DB, "batch");

    await runArchive(env);

    expect(batch.mock.calls.map(([statements]) => statements.length)).toEqual([100, 100, 5]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first()).toEqual({ n: 0 });
    expect(env.ARCHIVE.store.get("archive/2024-06-05.jsonl")?.body.trim().split("\n")).toHaveLength(
      205,
    );
  });

  it("does not delete D1 samples when the archive write fails", async () => {
    const env = createFakeEnv();
    await insertIntradaySamples(env.DB, [
      { timestamp: "2024-06-01T10:00:00.000Z", metricType: "heart_rate", value: 60 },
    ]);
    vi.spyOn(env.ARCHIVE, "put").mockRejectedValue(new Error("R2 unavailable"));
    await expect(runArchive(env)).rejects.toThrow("R2 unavailable");
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first()).toEqual({ n: 1 });
  });
  it("is a no-op when nothing is older than the 7 day retention window", async () => {
    const env = createFakeEnv();
    await insertIntradaySamples(env.DB, [
      { timestamp: "2024-06-14T10:00:00.000Z", metricType: "heart_rate", value: 70 },
    ]);
    await runArchive(env);
    expect(env.ARCHIVE.store.size).toBe(0);
    const rows = await selectIntradayByDate(
      env.DB,
      "heart_rate",
      "2024-06-01T00:00:00.000Z",
      "2024-07-01T00:00:00.000Z",
    );
    expect(rows).toHaveLength(1);
  });

  it("groups expired rows by day into JSONL objects and deletes them from D1", async () => {
    const env = createFakeEnv();
    await insertIntradaySamples(env.DB, [
      { timestamp: "2024-06-05T10:00:00.000Z", metricType: "heart_rate", value: 61 },
      { timestamp: "2024-06-05T10:01:00.000Z", metricType: "heart_rate", value: 62 },
      { timestamp: "2024-06-06T10:00:00.000Z", metricType: "steps", value: 5000 },
      { timestamp: "2024-06-14T10:00:00.000Z", metricType: "heart_rate", value: 70 },
    ]);

    await runArchive(env);

    const keys = Array.from(env.ARCHIVE.store.keys()).sort();
    expect(keys).toEqual(["archive/2024-06-05.jsonl", "archive/2024-06-06.jsonl"]);

    const june5 = env.ARCHIVE.store.get("archive/2024-06-05.jsonl")?.body ?? "";
    const june5Lines = june5.trim().split("\n");
    expect(june5Lines).toHaveLength(2);
    for (const line of june5Lines) {
      const parsed = JSON.parse(line) as { metricType: string; value: number };
      expect(parsed.metricType).toBe("heart_rate");
      expect([61, 62]).toContain(parsed.value);
    }

    const remaining = await selectIntradayByDate(
      env.DB,
      "heart_rate",
      "2024-06-01T00:00:00.000Z",
      "2024-07-01T00:00:00.000Z",
    );
    expect(remaining.map((r) => r.value)).toEqual([70]);
  });

  it("merges an existing archive object without losing previous content", async () => {
    const env = createFakeEnv();
    await env.ARCHIVE.put(
      "archive/2024-06-05.jsonl",
      `${JSON.stringify({ timestamp: "2024-06-05T09:00:00.000Z", metricType: "heart_rate", value: 50 })}\n`,
    );
    await insertIntradaySamples(env.DB, [
      { timestamp: "2024-06-05T10:00:00.000Z", metricType: "heart_rate", value: 61 },
    ]);

    await runArchive(env);

    const body = env.ARCHIVE.store.get("archive/2024-06-05.jsonl")?.body ?? "";
    const lines = body.trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('"value":50');
    expect(lines[1]).toContain('"value":61');
  });
});
