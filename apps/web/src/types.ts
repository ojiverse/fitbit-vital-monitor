export type Env = {
  readonly DB: D1Database;
  readonly USER_TIMEZONE: string;
};

export type HonoEnv = { Bindings: Env };
