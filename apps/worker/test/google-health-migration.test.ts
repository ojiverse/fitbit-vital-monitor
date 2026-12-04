import { readFileSync } from "node:fs";
import Database from "better-sqlite3";
import { expect, it } from "vitest";

it("applies 0003 after the historical migrations without losing history, and purges dead tokens", () => {
  const raw = new Database(":memory:");
  const sql = (name: string) =>
    readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8");
  raw.exec(sql("0001_initial.sql"));
  raw.exec(sql("0002_vitals_intraday_unique.sql"));
  raw.exec(`INSERT INTO auth_tokens (id,access_token,refresh_token,expires_at,scope,fitbit_user_id,updated_at) VALUES (1,'dead','dead','2026-01-01','scope','id','2026-01-01');
    INSERT INTO vitals_daily(date,metric_type,value) VALUES ('2026-11-01','steps',100);`);
  raw.exec(sql("0003_google_health.sql"));
  expect(raw.prepare("SELECT COUNT(*) AS count FROM auth_tokens").get()).toEqual({ count: 0 });
  expect(raw.prepare("SELECT value FROM vitals_daily").get()).toEqual({ value: 100 });
  expect(raw.prepare("SELECT * FROM collector_status").all()).toEqual([]);
  expect(raw.prepare("SELECT * FROM oauth_state").all()).toEqual([]);
  expect(() =>
    raw.exec(
      "INSERT INTO collector_status(source,state,last_attempt_at) VALUES ('bad','invalid','now')",
    ),
  ).toThrow();
  raw.close();
});
