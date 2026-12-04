import {
  getCollectorStatus,
  isSourceGated,
  recordFailure,
  recordSuccess,
} from "../db/collector-status";
import { UpstreamError } from "../google-health/errors";

export type SourceResult<T> =
  | { status: "ok"; data: T }
  | { status: "skipped" }
  | { status: "failed"; error: UpstreamError };
export type SourceContext = {
  db: D1Database;
  fingerprint: string;
  workerVersion: string;
  now?: Date;
  // Share one context across a run. Invalidation happens at most once; no data retry.
  invalidateAccessToken?: () => Promise<void>;
  accessTokenInvalidated?: boolean;
};

export async function runSource<T>(
  context: SourceContext,
  source: string,
  call: () => Promise<T>,
): Promise<SourceResult<T>> {
  const { db, fingerprint, workerVersion } = context;
  const now = context.now ?? new Date();
  const own = await getCollectorStatus(db, source);
  const oauth = source === "oauth" ? null : await getCollectorStatus(db, "oauth");
  if (
    isSourceGated(own, fingerprint, workerVersion, now) ||
    isSourceGated(oauth, fingerprint, workerVersion, now)
  )
    return { status: "skipped" };
  try {
    const data = await call();
    await recordSuccess(db, source, fingerprint, workerVersion, now);
    return { status: "ok", data };
  } catch (error) {
    let failure = error;
    if (
      source !== "oauth" &&
      error instanceof UpstreamError &&
      error.status === 401 &&
      context.invalidateAccessToken
    ) {
      if (!context.accessTokenInvalidated) {
        context.accessTokenInvalidated = true;
        try {
          await context.invalidateAccessToken();
        } catch {
          failure = new UpstreamError("transient", null, "TOKEN_INVALIDATION_FAILED");
        }
      }
      // Expired access token is recoverable on the next tick, not a permanent consent gate.
      if (failure === error) failure = new UpstreamError("transient", 401, error.reason, 0);
    }
    const safe = await recordFailure(db, source, failure, fingerprint, workerVersion, now);
    console.error(
      `[collector] source=${source} status=${safe.status ?? "none"} reason=${safe.reason}`,
    );
    return { status: "failed", error: safe };
  }
}
