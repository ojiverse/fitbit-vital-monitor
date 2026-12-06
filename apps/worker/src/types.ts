import type { TokenStore } from "./token-store";

export type Env = {
  readonly DB: D1Database;
  readonly TOKEN_STORE: DurableObjectNamespace<TokenStore>;
  readonly ARCHIVE: R2Bucket;
  readonly USER_TIMEZONE: string;
  readonly GOOGLE_HEALTH_CLIENT_ID?: string;
  readonly GOOGLE_HEALTH_CLIENT_SECRET?: string;
  readonly GOOGLE_HEALTH_REFRESH_TOKEN?: string;
  readonly WORKER_VERSION?: { readonly id: string };
};

export type HonoEnv = { Bindings: Env };

export type { MetricType } from "@fitbit-vital-monitor/contract";

export type RateLimitSnapshot = {
  readonly limitTotal: number;
  readonly remaining: number;
  readonly resetAt: Date;
};
