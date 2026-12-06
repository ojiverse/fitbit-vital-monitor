import { getCollectorStatus, isSourceGated } from "../db/collector-status";
import { credentialFingerprint } from "../google-health/oauth";
import { getAccessToken } from "../token-store";
import type { Env } from "../types";
import { type SourceContext, runSource } from "./run-source";

export type CollectionStep = { source: string; run: (token: string) => Promise<void> };

// Transport-independent source steps: a future event trigger can use the same gates.
export async function runCollection(
  env: Env,
  steps: CollectionStep[],
): Promise<Set<CollectionStep>> {
  // Keep step identity: today's and backfilled steps can share a source name.
  const succeeded = new Set<CollectionStep>();
  const context: SourceContext = {
    db: env.DB,
    fingerprint: await credentialFingerprint(
      env.GOOGLE_HEALTH_CLIENT_ID ?? "",
      env.GOOGLE_HEALTH_REFRESH_TOKEN ?? "",
    ),
    workerVersion: env.WORKER_VERSION?.id ?? "google-health-v1",
    invalidateAccessToken: () =>
      env.TOKEN_STORE.get(env.TOKEN_STORE.idFromName("singleton")).invalidateAccessToken(),
  };
  if (
    isSourceGated(
      await getCollectorStatus(env.DB, "oauth"),
      context.fingerprint,
      context.workerVersion,
      new Date(),
    )
  )
    return succeeded;
  // TokenStore owns OAuth status writes, including refresh failures and back-off.
  let token: string;
  try {
    token = await getAccessToken(env);
  } catch (error) {
    // Read the persisted result because RPC does not preserve custom Error properties.
    const oauth = await getCollectorStatus(env.DB, "oauth");
    if (oauth?.state === "auth_required" && oauth.error_reason === "MISSING_CREDENTIALS")
      return succeeded;
    throw error;
  }
  let attempted = 0;
  let failed = 0;
  for (const step of steps) {
    // A 401 invalidates once and ends upstream work for this run. Refresh is next tick.
    if (context.accessTokenInvalidated) break;
    const result = await runSource(context, step.source, () => step.run(token));
    if (result.status === "ok") succeeded.add(step);
    if (result.status !== "skipped") attempted++;
    if (result.status === "failed") failed++;
  }
  if (attempted > 0 && failed === attempted)
    throw new Error("[collector] All attempted sources failed");
  return succeeded;
}
