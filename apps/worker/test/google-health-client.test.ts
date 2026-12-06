import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ghGet, ghPost } from "../src/google-health/client";
import { refreshAccessToken } from "../src/google-health/oauth";
import { int64 } from "../src/google-health/schemas";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const errorBody = (reason: string) => ({
  error: {
    status: "FAILED_PRECONDITION",
    message: "PRIVATE_BODY",
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason }],
  },
});
describe("Google Health single-request client", () => {
  it.each([
    [429, "RESOURCE_EXHAUSTED", "transient"],
    [500, "INTERNAL", "transient"],
    [502, "BAD_GATEWAY", "transient"],
    [503, "UNAVAILABLE", "transient"],
    [504, "DEADLINE_EXCEEDED", "transient"],
    [401, "UNAUTHENTICATED", "auth"],
    [403, "PERMISSION_DENIED", "auth"],
    [400, "ACCOUNT_NOT_LINKED", "auth"],
    [400, "INVALID_ARGUMENT", "permanent"],
    [404, "NOT_FOUND", "permanent"],
    [410, "GONE", "permanent"],
  ])("classifies %i %s without retrying", async (status, reason, kind) => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(errorBody(reason)), { status }));
    vi.stubGlobal("fetch", fetch);
    await expect(ghGet("token", "identity", z.unknown())).rejects.toMatchObject({
      kind,
      status,
      reason,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([
    [400, "invalid_grant", "auth"],
    [401, "invalid_client", "auth"],
    [503, "temporarily_unavailable", "transient"],
  ])("classifies OAuth %i", async (status, error, kind) => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ error, error_description: "PRIVATE_BODY" }), { status }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(refreshAccessToken("id", "secret", "refresh")).rejects.toMatchObject({
      kind,
      reason: error,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]).toBeDefined();
  });
  it.each([300, 301, 302, 303, 304, 307, 308, 399])(
    "treats HTTP %i as permanent without interpreting auth errors in its body",
    async (status) => {
      const fetch = vi.fn(
        async (_url: string, _init: RequestInit) =>
          new Response(status === 304 ? null : JSON.stringify(errorBody("invalid_grant")), {
            status,
            headers: { Location: "https://other.example/", "Retry-After": "120" },
          }),
      );
      vi.stubGlobal("fetch", fetch);
      for (const request of [
        () => refreshAccessToken("id", "secret", "refresh"),
        () => ghGet("token", "identity", z.unknown()),
      ]) {
        fetch.mockClear();
        await expect(request()).rejects.toMatchObject({
          kind: "permanent",
          status,
          reason: `HTTP_${status}`,
          retryAfterSeconds: undefined,
        });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
      }
    },
  );
  it("handles network failures without retaining their message", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("PRIVATE_BODY"));
    vi.stubGlobal("fetch", fetch);
    await expect(ghGet("token", "identity", z.unknown())).rejects.toMatchObject({
      kind: "transient",
      reason: "NETWORK_ERROR",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("uses Retry-After seconds and dates", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 429, headers: { "Retry-After": "120" } })),
    );
    await expect(ghGet("t", "identity", z.unknown())).rejects.toMatchObject({
      retryAfterSeconds: 120,
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T00:00:00Z"));
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("{}", {
            status: 503,
            headers: { "Retry-After": "Fri, 04 Dec 2026 00:02:00 GMT" },
          }),
      ),
    );
    await expect(ghGet("t", "identity", z.unknown())).rejects.toMatchObject({
      retryAfterSeconds: 120,
    });
    vi.useRealTimers();
  });
  it("does not expose text bodies, OAuth descriptions, or validation errors", async () => {
    for (const body of [
      "PRIVATE_BODY",
      JSON.stringify({ error: { message: "PRIVATE_BODY", status: "unsafe message" } }),
    ]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(body, { status: 410 })),
      );
      await expect(ghGet("t", "identity", z.unknown())).rejects.not.toThrow("PRIVATE_BODY");
    }
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"value":"PRIVATE_BODY"}')),
    );
    await expect(ghGet("t", "identity", z.object({ value: z.number() }))).rejects.toThrow(
      "INVALID_RESPONSE",
    );
  });
  it("parses int64 strings and posts to the v4 host", async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) => new Response('{"value":"123"}'),
    );
    vi.stubGlobal("fetch", fetch);
    expect(
      await ghPost("t", "dataTypes/steps/dataPoints:dailyRollUp", {}, z.object({ value: int64 })),
    ).toEqual({ value: 123 });
    expect(fetch.mock.calls[0]?.[0]).toBe(
      "https://health.googleapis.com/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp",
    );
    expect(() => int64.parse("9007199254740993")).toThrow();
  });
});
