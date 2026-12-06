// Stored read-side shapes retained for REST and Prometheus compatibility.
export type LatestSample = {
  readonly metricType: string;
  readonly timestamp: string;
  readonly value: number;
  readonly meta?: string | null;
};
export type DailyPoint = {
  readonly date: string;
  readonly metricType: string;
  readonly value: number;
  readonly meta: string | null;
};
export type IntradayPoint = { readonly timestamp: string; readonly value: number };
export type Device = {
  readonly id: string;
  readonly type: string;
  readonly batteryLevel: number | null;
  readonly lastSyncAt: string;
  readonly updatedAt: string;
};
export type DeviceRow = Device;
export type CollectorState = "ok" | "transient_error" | "auth_required" | "permanent_error";
export type CollectorStatus = {
  source: string;
  state: CollectorState;
  last_attempt_at: string;
  last_success_at: string | null;
  error_status: number | null;
  error_reason: string | null;
  error_since: string | null;
  next_attempt_after: string | null;
  fingerprint: string | null;
  worker_version: string | null;
  consecutive_failures: number;
};
