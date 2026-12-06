export type Env = {
  readonly DB: D1Database;
  readonly USER_TIMEZONE: string;
  // R2 has no read-only binding mode; expose only get to web code.
  readonly ARCHIVE: Pick<R2Bucket, "get">;
  readonly MCP_RATE_LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
};

export type HonoEnv = { Bindings: Env };
