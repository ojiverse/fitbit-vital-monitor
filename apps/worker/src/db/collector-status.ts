import { UpstreamError } from "../google-health/errors";

import type { CollectorState, CollectorStatus } from "@fitbit-vital-monitor/contract";
export type { CollectorState, CollectorStatus } from "@fitbit-vital-monitor/contract";
export { listCollectorStatus } from "@fitbit-vital-monitor/read-model";

export function getCollectorStatus(
  db: D1Database,
  source: string,
): Promise<CollectorStatus | null> {
  return db
    .prepare("SELECT * FROM collector_status WHERE source = ?")
    .bind(source)
    .first<CollectorStatus>();
}
export function isSourceGated(
  status: CollectorStatus | null,
  fingerprint: string,
  version: string,
  now: Date,
): boolean {
  if (!status || status.state === "ok" || status.fingerprint !== fingerprint) return false;
  if (status.state === "transient_error")
    return !!status.next_attempt_after && Date.parse(status.next_attempt_after) > now.getTime();
  // Auth changes require re-consent; a deploy alone cannot restore permissions.
  return status.state === "auth_required" || status.worker_version === version;
}
export async function recordSuccess(
  db: D1Database,
  source: string,
  fingerprint: string,
  version: string,
  now: Date,
): Promise<void> {
  await db
    .prepare(`INSERT INTO collector_status (source, state, last_attempt_at, last_success_at, fingerprint, worker_version)
    VALUES (?, 'ok', ?, ?, ?, ?) ON CONFLICT(source) DO UPDATE SET
    state='ok', last_attempt_at=excluded.last_attempt_at, last_success_at=excluded.last_success_at,
    error_status=NULL, error_reason=NULL, error_since=NULL, next_attempt_after=NULL,
    fingerprint=excluded.fingerprint, worker_version=excluded.worker_version, consecutive_failures=0`)
    .bind(source, now.toISOString(), now.toISOString(), fingerprint, version)
    .run();
}
export async function recordFailure(
  db: D1Database,
  source: string,
  error: unknown,
  fingerprint: string,
  version: string,
  now: Date,
): Promise<UpstreamError> {
  const safe =
    error instanceof UpstreamError ? error : new UpstreamError("transient", null, "INTERNAL_ERROR");
  const previous = await getCollectorStatus(db, source);
  const failures = (previous?.fingerprint === fingerprint ? previous.consecutive_failures : 0) + 1;
  const delay = safe.retryAfterSeconds ?? Math.min(4 * 3600, 900 * 2 ** Math.min(failures - 1, 4));
  const state: CollectorState =
    safe.kind === "auth"
      ? "auth_required"
      : safe.kind === "permanent"
        ? "permanent_error"
        : "transient_error";
  await db
    .prepare(`INSERT INTO collector_status
    (source,state,last_attempt_at,error_status,error_reason,error_since,next_attempt_after,fingerprint,worker_version,consecutive_failures)
    VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(source) DO UPDATE SET
    state=excluded.state,last_attempt_at=excluded.last_attempt_at,error_status=excluded.error_status,
    error_reason=excluded.error_reason,error_since=excluded.error_since,next_attempt_after=excluded.next_attempt_after,
    fingerprint=excluded.fingerprint,worker_version=excluded.worker_version,consecutive_failures=excluded.consecutive_failures`)
    .bind(
      source,
      state,
      now.toISOString(),
      safe.status,
      safe.reason,
      previous?.state !== "ok" && previous?.fingerprint === fingerprint
        ? (previous.error_since ?? now.toISOString())
        : now.toISOString(),
      safe.kind === "transient" ? new Date(now.getTime() + delay * 1000).toISOString() : null,
      fingerprint,
      version,
      failures,
    )
    .run();
  return safe;
}
