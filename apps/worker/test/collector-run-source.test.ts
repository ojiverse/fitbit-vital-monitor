import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { runSource } from "../src/collector/run-source";
import { getCollectorStatus } from "../src/db/collector-status";
import { ghGet } from "../src/google-health/client";
import { UpstreamError } from "../src/google-health/errors";
import { createFakeD1 } from "./helpers/fake-d1";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const now = new Date("2026-12-04T00:00:00Z");
function setup() {
  vi.spyOn(console, "error").mockImplementation(() => {});
  return { db: createFakeD1(), fingerprint: "fingerprint1", workerVersion: "version1", now };
}
describe("collector gate", () => {
  it("410 stops that source across ticks while other sources still run, and a deploy unblocks", async () => {
    const context = setup();
    const fetch = vi.fn(
      async () => new Response('{"error":{"message":"PRIVATE_BODY"}}', { status: 410 }),
    );
    vi.stubGlobal("fetch", fetch);
    const call = () => ghGet("t", "dataTypes/steps/dataPoints", z.unknown());
    expect((await runSource(context, "steps", call)).status).toBe("failed");
    for (let i = 1; i <= 5; i++)
      expect(
        (await runSource({ ...context, now: new Date(now.getTime() + i * 900000) }, "steps", call))
          .status,
      ).toBe("skipped");
    expect(fetch).toHaveBeenCalledTimes(1);
    const other = vi.fn(async () => "ok");
    expect((await runSource(context, "sleep", other)).status).toBe("ok");
    expect(other).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(await getCollectorStatus(context.db, "steps"))).not.toContain(
      "PRIVATE_BODY",
    );
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("PRIVATE_BODY");
    await runSource({ ...context, workerVersion: "version2" }, "steps", call);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("429 is skipped until Retry-After, then makes exactly one request", async () => {
    const context = setup();
    const fetch = vi.fn(
      async () => new Response("{}", { status: 429, headers: { "Retry-After": "1800" } }),
    );
    vi.stubGlobal("fetch", fetch);
    const call = () => ghGet("t", "identity", z.unknown());
    await runSource(context, "steps", call);
    expect(
      (await runSource({ ...context, now: new Date(now.getTime() + 900000) }, "steps", call))
        .status,
    ).toBe("skipped");
    await runSource({ ...context, now: new Date(now.getTime() + 1800000) }, "steps", call);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("doubles default transient backoff to four hours and clears errors on success", async () => {
    const context = setup();
    let time = now.getTime();
    for (const seconds of [900, 1800, 3600, 7200, 14400, 14400]) {
      await runSource({ ...context, now: new Date(time) }, "steps", async () => {
        throw new Error("PRIVATE_BODY");
      });
      const row = await getCollectorStatus(context.db, "steps");
      expect(Date.parse(row?.next_attempt_after ?? "") - time).toBe(seconds * 1000);
      time += seconds * 1000;
    }
    await runSource({ ...context, now: new Date(time) }, "steps", async () => null);
    expect(await getCollectorStatus(context.db, "steps")).toMatchObject({
      state: "ok",
      error_reason: null,
      next_attempt_after: null,
      consecutive_failures: 0,
    });
  });
  it("OAuth auth failure blocks every source until credentials change, not just a deploy", async () => {
    const context = setup();
    await runSource(context, "oauth", async () => {
      throw new UpstreamError("auth", 400, "invalid_grant");
    });
    const call = vi.fn(async () => null);
    expect((await runSource({ ...context, workerVersion: "version2" }, "sleep", call)).status).toBe(
      "skipped",
    );
    expect(call).not.toHaveBeenCalled();
    expect(
      (await runSource({ ...context, fingerprint: "fingerprint2" }, "sleep", call)).status,
    ).toBe("ok");
    expect(call).toHaveBeenCalledTimes(1);
  });
  it("invalidates once after a data 401, with no second data fetch on the same tick", async () => {
    const context = setup();
    const invalidateAccessToken = vi.fn(async () => {});
    const fetch = vi.fn(async () => new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const run = { ...context, invalidateAccessToken };
    await runSource(run, "steps", () => ghGet("t", "identity", z.unknown()));
    expect(fetch).toHaveBeenCalledTimes(1);
    await runSource(run, "sleep", () => ghGet("t", "identity", z.unknown()));
    expect(invalidateAccessToken).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect((await getCollectorStatus(context.db, "steps"))?.state).toBe("transient_error");
  });
});
