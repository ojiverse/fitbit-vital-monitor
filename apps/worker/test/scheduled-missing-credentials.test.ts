import { afterEach, describe, expect, it, vi } from "vitest";
import { getCollectorStatus } from "../src/db/collector-status";
import worker from "../src/index";
import { TokenStore } from "../src/token-store";
import type { Env } from "../src/types";
import { createFakeCtx } from "./helpers/fake-do-ctx";
import { createFakeEnv } from "./helpers/fake-env";

function realTokenStoreEnv(missingCredentials = false): Env {
  const base = createFakeEnv();
  const env = {
    ...base,
    TOKEN_STORE: {
      ...base.TOKEN_STORE,
      get: () => store as unknown as DurableObjectStub<TokenStore>,
    } as DurableObjectNamespace<TokenStore>,
  };
  if (missingCredentials) {
    for (const name of [
      "GOOGLE_HEALTH_CLIENT_ID",
      "GOOGLE_HEALTH_CLIENT_SECRET",
      "GOOGLE_HEALTH_REFRESH_TOKEN",
    ] as const)
      delete env[name];
  }
  const store = new TokenStore(createFakeCtx() as DurableObjectState, env);
  return env;
}

async function scheduled(env: Env, cron: string): Promise<void> {
  const pending: Promise<unknown>[] = [];
  await worker.scheduled({ cron } as ScheduledController, env, {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as ExecutionContext);
  await Promise.all(pending);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(["*/15 * * * *", "0 * * * *"])("scheduled %s without credentials", (cron) => {
  it("records auth_required on the first event and resolves without upstream access", async () => {
    const env = realTokenStoreEnv(true);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(await getCollectorStatus(env.DB, "oauth")).toBeNull();
    await expect(scheduled(env, cron)).resolves.toBeUndefined();
    expect(await getCollectorStatus(env.DB, "oauth")).toMatchObject({
      state: "auth_required",
      error_reason: "MISSING_CREDENTIALS",
    });
    await expect(scheduled(env, cron)).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still rejects genuine OAuth outages", async () => {
    const env = realTokenStoreEnv();
    const fetch = vi.fn(async () => new Response("", { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(scheduled(env, cron)).rejects.toMatchObject({ kind: "transient" });
    expect((await getCollectorStatus(env.DB, "oauth"))?.state).toBe("transient_error");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
