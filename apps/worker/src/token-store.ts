import { DurableObject } from "cloudflare:workers";
import {
  getCollectorStatus,
  isSourceGated,
  recordFailure,
  recordSuccess,
} from "./db/collector-status";
import { UpstreamError } from "./google-health/errors";
import { credentialFingerprint, refreshAccessToken } from "./google-health/oauth";
import type { Env } from "./types";

const STORAGE_KEY = "google-health-token";
const REFRESH_WINDOW_MS = 5 * 60 * 1000;
export type StoredGoogleToken = {
  accessToken: string;
  refreshToken: string | undefined;
  expiresAt: string;
  scope: string;
  fingerprint: string;
};

export class TokenStore extends DurableObject<Env> {
  // The runtime serializes incoming events; this chain also protects direct concurrent invocations.
  private pending: Promise<string> | undefined;

  async getValidToken(): Promise<string> {
    if (this.pending) return this.pending;
    this.pending = this.ctx.blockConcurrencyWhile(() => this.loadOrRefresh());
    try {
      return await this.pending;
    } finally {
      this.pending = undefined;
    }
  }

  async invalidateAccessToken(): Promise<void> {
    await this.ctx.blockConcurrencyWhile(async () => {
      const token = await this.ctx.storage.get<StoredGoogleToken>(STORAGE_KEY);
      if (token)
        await this.ctx.storage.put(STORAGE_KEY, { ...token, expiresAt: new Date(0).toISOString() });
    });
  }

  private async loadOrRefresh(): Promise<string> {
    await this.ctx.storage.delete("token");
    const fingerprint = await credentialFingerprint(
      this.env.GOOGLE_HEALTH_CLIENT_ID ?? "",
      this.env.GOOGLE_HEALTH_REFRESH_TOKEN ?? "",
    );
    const version = this.env.WORKER_VERSION?.id ?? "google-health-v1";
    const now = new Date();
    const status = await getCollectorStatus(this.env.DB, "oauth");
    if (isSourceGated(status, fingerprint, version, now)) {
      throw new UpstreamError(
        status?.state === "transient_error" ? "transient" : "auth",
        status?.error_status ?? null,
        status?.error_reason ?? "AUTH_REQUIRED",
      );
    }
    const stored = await this.ctx.storage.get<StoredGoogleToken>(STORAGE_KEY);
    const token = stored?.fingerprint === fingerprint ? stored : undefined;
    if (token && Date.parse(token.expiresAt) - now.getTime() > REFRESH_WINDOW_MS) {
      await this.mirror(token, now);
      await recordSuccess(this.env.DB, "oauth", fingerprint, version, now);
      return token.accessToken;
    }
    try {
      if (
        !this.env.GOOGLE_HEALTH_CLIENT_ID ||
        !this.env.GOOGLE_HEALTH_CLIENT_SECRET ||
        !this.env.GOOGLE_HEALTH_REFRESH_TOKEN
      ) {
        throw new UpstreamError("auth", null, "MISSING_CREDENTIALS");
      }
      const response = await refreshAccessToken(
        this.env.GOOGLE_HEALTH_CLIENT_ID,
        this.env.GOOGLE_HEALTH_CLIENT_SECRET,
        token?.refreshToken ?? this.env.GOOGLE_HEALTH_REFRESH_TOKEN,
      );
      const refreshed: StoredGoogleToken = {
        accessToken: response.access_token,
        refreshToken: response.refresh_token ?? token?.refreshToken,
        expiresAt: new Date(now.getTime() + response.expires_in * 1000).toISOString(),
        scope: response.scope ?? token?.scope ?? "",
        fingerprint,
      };
      // Persist rotated refresh tokens before any D1 write. There is no fallback or second fetch.
      await this.ctx.storage.put(STORAGE_KEY, refreshed);
      await this.mirror(refreshed, now);
      await recordSuccess(this.env.DB, "oauth", fingerprint, version, now);
      return refreshed.accessToken;
    } catch (error) {
      const safe = await recordFailure(this.env.DB, "oauth", error, fingerprint, version, now);
      console.error(
        `[collector] source=oauth status=${safe.status ?? "none"} reason=${safe.reason}`,
      );
      throw safe;
    }
  }

  private async mirror(token: StoredGoogleToken, now: Date): Promise<void> {
    await this.env.DB.prepare(`INSERT INTO oauth_state (id, expires_at, scope, fingerprint, updated_at)
      VALUES (1, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET expires_at=excluded.expires_at,
      scope=excluded.scope, fingerprint=excluded.fingerprint, updated_at=excluded.updated_at`)
      .bind(token.expiresAt, token.scope, token.fingerprint, now.toISOString())
      .run();
  }
}

export async function getAccessToken(env: Env): Promise<string> {
  return env.TOKEN_STORE.get(env.TOKEN_STORE.idFromName("singleton")).getValidToken();
}
