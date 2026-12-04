import { afterEach, describe, expect, it, vi } from "vitest";
import { getCollectorStatus } from "../src/db/collector-status";
import { credentialFingerprint } from "../src/google-health/oauth";
import { type StoredGoogleToken, TokenStore } from "../src/token-store";
import { createFakeCtx } from "./helpers/fake-do-ctx";
import { createFakeEnv } from "./helpers/fake-env";

function response(overrides = {}) {
  return {
    access_token: "NEW_ACCESS",
    expires_in: 3600,
    scope: "test.readonly",
    token_type: "Bearer",
    ...overrides,
  };
}
function stubFetch(body: unknown, status = 200) {
  const spy = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", spy);
  return spy;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Google TokenStore", () => {
  it("stores only metadata in D1, deletes the legacy DO key, and preserves the secret when refresh_token is absent", async () => {
    const env = createFakeEnv();
    const ctx = createFakeCtx();
    await ctx.storage.put("token", { refreshToken: "DEAD_FITBIT" });
    const fetch = stubFetch(response());
    const store = new TokenStore(ctx as DurableObjectState, env);
    expect(await store.getValidToken()).toBe("NEW_ACCESS");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await ctx.storage.get("token")).toBeUndefined();
    expect(await env.DB.prepare("SELECT * FROM auth_tokens").first()).toBeNull();
    const metadata = await env.DB.prepare("SELECT * FROM oauth_state").first();
    expect(JSON.stringify(metadata)).not.toContain("NEW_ACCESS");
    expect(JSON.stringify(metadata)).not.toContain("google-refresh-token");
    expect((await getCollectorStatus(env.DB, "oauth"))?.state).toBe("ok");
    await store.invalidateAccessToken();
    await store.getValidToken();
    const body = (fetch.mock.calls[1] as unknown as [string, RequestInit])[1]
      .body as URLSearchParams;
    expect(body.get("refresh_token")).toBe("google-refresh-token");
  });

  it("refreshes five minutes before expiry and uses optional rotated refresh tokens", async () => {
    const env = createFakeEnv();
    const ctx = createFakeCtx();
    const fetch = stubFetch(response({ refresh_token: "ROTATED" }));
    const store = new TokenStore(ctx as DurableObjectState, env);
    await store.getValidToken();
    await store.getValidToken();
    expect(fetch).toHaveBeenCalledTimes(1);
    const token = await ctx.storage.get<StoredGoogleToken>("google-health-token");
    await ctx.storage.put("google-health-token", {
      ...token,
      expiresAt: new Date(Date.now() + 299000).toISOString(),
    });
    await store.getValidToken();
    const body = (fetch.mock.calls[1] as unknown as [string, RequestInit])[1]
      .body as URLSearchParams;
    expect(body.get("refresh_token")).toBe("ROTATED");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("performs a single refresh under concurrent calls", async () => {
    const env = createFakeEnv();
    const fetch = stubFetch(response());
    const store = new TokenStore(createFakeCtx() as DurableObjectState, env);
    expect(
      await Promise.all([store.getValidToken(), store.getValidToken(), store.getValidToken()]),
    ).toEqual(["NEW_ACCESS", "NEW_ACCESS", "NEW_ACCESS"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("gates invalid_grant across calls without seed fallback until fingerprint changes", async () => {
    const env = createFakeEnv();
    const ctx = createFakeCtx();
    const fetch = stubFetch({ error: "invalid_grant", error_description: "PRIVATE_BODY" }, 400);
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = new TokenStore(ctx as DurableObjectState, env);
    await expect(store.getValidToken()).rejects.toMatchObject({
      kind: "auth",
      reason: "invalid_grant",
    });
    await expect(store.getValidToken()).rejects.toMatchObject({ kind: "auth" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await getCollectorStatus(env.DB, "oauth"))?.state).toBe("auth_required");
    fetch.mockImplementation(async () => new Response(JSON.stringify(response())));
    const changed = new TokenStore(ctx as DurableObjectState, {
      ...env,
      GOOGLE_HEALTH_REFRESH_TOKEN: "new-consent",
    });
    expect(await changed.getValidToken()).toBe("NEW_ACCESS");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["GOOGLE_HEALTH_CLIENT_ID"],
    ["GOOGLE_HEALTH_CLIENT_SECRET"],
    ["GOOGLE_HEALTH_REFRESH_TOKEN"],
    ["GOOGLE_HEALTH_CLIENT_ID", "GOOGLE_HEALTH_CLIENT_SECRET", "GOOGLE_HEALTH_REFRESH_TOKEN"],
  ] as const)(
    "missing secrets %j become auth_required with no network call",
    async (...missing) => {
      const fetch = stubFetch(response());
      vi.spyOn(console, "error").mockImplementation(() => {});
      const configured = createFakeEnv();
      const env = { ...configured };
      for (const name of missing) delete env[name];
      const store = new TokenStore(createFakeCtx() as DurableObjectState, env);
      await expect(store.getValidToken()).rejects.toMatchObject({ reason: "MISSING_CREDENTIALS" });
      await expect(store.getValidToken()).rejects.toMatchObject({ kind: "auth" });
      expect(fetch).not.toHaveBeenCalled();
      expect((await getCollectorStatus(env.DB, "oauth"))?.state).toBe("auth_required");
    },
  );

  it("keeps a rotated token in DO even when D1 metadata write fails", async () => {
    const env = createFakeEnv();
    const ctx = createFakeCtx();
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
      if (sql.startsWith("INSERT INTO oauth_state")) throw new Error("PRIVATE_D1_ERROR");
      return prepare(sql);
    });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fetch = stubFetch(response({ refresh_token: "ROTATED" }));
    const store = new TokenStore(ctx as DurableObjectState, env);
    await expect(store.getValidToken()).rejects.toMatchObject({ reason: "INTERNAL_ERROR" });
    expect((await ctx.storage.get<StoredGoogleToken>("google-health-token"))?.refreshToken).toBe(
      "ROTATED",
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("fingerprints credentials without exposing them", async () => {
    expect(await credentialFingerprint("a", "b")).toMatch(/^[0-9a-f]{16}$/);
    expect(await credentialFingerprint("a", "b")).not.toBe(await credentialFingerprint("a", "c"));
  });
});
