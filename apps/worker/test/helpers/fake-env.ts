import type { TokenStore } from "../../src/token-store";
import type { Env } from "../../src/types";
import { type FakeD1, createFakeD1 } from "./fake-d1";
import { type FakeR2, createFakeR2 } from "./fake-r2";

export type FakeEnv = Env & {
  readonly DB: FakeD1;
  readonly ARCHIVE: FakeR2;
  readonly MCP_RATE_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
};

export function createFakeEnv(overrides: Partial<Env> = {}): FakeEnv {
  const db = createFakeD1();
  const r2 = createFakeR2();
  const base = {
    DB: db,
    WEB: { fetch: async () => new Response("Unconfigured test web binding", { status: 503 }) },
    ARCHIVE: r2,
    MCP_RATE_LIMIT: { limit: async () => ({ success: true }) },
    TOKEN_STORE: createFakeTokenStoreNamespace("ACCESS_TOKEN"),
    USER_TIMEZONE: "Asia/Tokyo",
    GOOGLE_HEALTH_CLIENT_ID: "google-client-id",
    GOOGLE_HEALTH_CLIENT_SECRET: "google-client-secret",
    GOOGLE_HEALTH_REFRESH_TOKEN: "google-refresh-token",
  };
  return { ...base, ...overrides } as unknown as FakeEnv;
}

export function createFakeTokenStoreNamespace(
  accessToken: string,
): DurableObjectNamespace<TokenStore> {
  const stub = {
    async invalidateAccessToken(): Promise<void> {},
    async getValidToken(): Promise<string> {
      return accessToken;
    },
  };
  const namespace = {
    idFromName(_name: string): DurableObjectId {
      return { toString: () => "fake-id" } as unknown as DurableObjectId;
    },
    get(_id: DurableObjectId): DurableObjectStub<TokenStore> {
      return stub as unknown as DurableObjectStub<TokenStore>;
    },
  };
  return namespace as unknown as DurableObjectNamespace<TokenStore>;
}
