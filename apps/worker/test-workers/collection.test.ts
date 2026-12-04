import {
  applyD1Migrations,
  createExecutionContext,
  env,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { recordFailure } from "../src/db/collector-status";
import { UpstreamError } from "../src/google-health/errors";
import { credentialFingerprint } from "../src/google-health/oauth";
import worker from "../src/index";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  const fingerprint = await credentialFingerprint(
    env.GOOGLE_HEALTH_CLIENT_ID,
    env.GOOGLE_HEALTH_REFRESH_TOKEN,
  );
  await recordFailure(
    env.DB,
    "oauth",
    new UpstreamError("auth", null, "MISSING_CREDENTIALS"),
    fingerprint,
    env.WORKER_VERSION?.id ?? "google-health-v1",
    new Date(),
  );
});

describe("collection runtime wiring", () => {
  it.each(["*/15 * * * *", "0 * * * *", "0 */4 * * *"])(
    "dispatches scheduled %s locally with gated OAuth and no upstream access",
    async (cron) => {
      const ctx = createExecutionContext();
      await worker.scheduled({ cron } as ScheduledController, env, ctx);
      await waitOnExecutionContext(ctx);
      const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM vitals").first<{ n: number }>();
      expect(count?.n).toBe(0);
    },
  );
  it("exposes real TokenStore RPC with a locally seeded synthetic token", async () => {
    await env.DB.prepare("DELETE FROM collector_status WHERE source = 'oauth'").run();
    const stub = env.TOKEN_STORE.get(env.TOKEN_STORE.idFromName("singleton"));
    const fingerprint = await credentialFingerprint(
      env.GOOGLE_HEALTH_CLIENT_ID,
      env.GOOGLE_HEALTH_REFRESH_TOKEN,
    );
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.put("google-health-token", {
        accessToken: "synthetic-runtime-token",
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        scope: "synthetic",
        fingerprint,
      });
    });
    await expect(stub.getValidToken()).resolves.toBe("synthetic-runtime-token");
    await expect(stub.invalidateAccessToken()).resolves.toBeUndefined();
  });
});
