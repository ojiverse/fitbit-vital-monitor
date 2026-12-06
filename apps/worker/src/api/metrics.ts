import { createReadModel } from "@fitbit-vital-monitor/read-model";
import { Hono } from "hono";
import { renderExposition } from "../metrics/exposition";
import type { HonoEnv } from "../types";

export const metricsApp = new Hono<HonoEnv>();

metricsApp.get("/", async (c) => {
  const model = createReadModel({ db: c.env.DB, timezone: c.env.USER_TIMEZONE });
  const body = renderExposition(await model.metrics());
  return c.text(body, 200, { "Content-Type": "text/plain; version=0.0.4" });
});
