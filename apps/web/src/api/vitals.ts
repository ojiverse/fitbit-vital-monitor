import { createReadModel } from "@fitbit-vital-monitor/read-model";
import { Hono } from "hono";
// Keep REST validation issues byte-compatible; new interfaces use Zod 4.
import { z } from "zod/v3";
import type { HonoEnv } from "../types";

export const vitalsApp = new Hono<HonoEnv>();

vitalsApp.get("/latest", async (c) => {
  const model = createReadModel({ db: c.env.DB, timezone: c.env.USER_TIMEZONE });
  return c.json((await model.latest()).raw);
});

const dailyQuery = z.object({
  metric: z.string().min(1),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

vitalsApp.get("/daily", async (c) => {
  const parsed = dailyQuery.safeParse({
    metric: c.req.query("metric"),
    from: c.req.query("from"),
    to: c.req.query("to"),
  });
  if (!parsed.success) {
    return c.json({ error: "invalid_query", issues: parsed.error.issues }, 400);
  }
  const model = createReadModel({ db: c.env.DB, timezone: c.env.USER_TIMEZONE });
  const rows = await model.dailySeries(parsed.data.metric, parsed.data.from, parsed.data.to);
  return c.json({ metric: parsed.data.metric, points: rows });
});

const intradayQuery = z.object({
  metric: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

vitalsApp.get("/intraday", async (c) => {
  const parsed = intradayQuery.safeParse({
    metric: c.req.query("metric"),
    date: c.req.query("date"),
  });
  if (!parsed.success) {
    return c.json({ error: "invalid_query", issues: parsed.error.issues }, 400);
  }
  const { metric, date } = parsed.data;
  const from = `${date}T00:00:00.000Z`;
  const to = `${new Date(Date.parse(from) + 86_400_000).toISOString().slice(0, 10)}T00:00:00.000Z`;
  const model = createReadModel({ db: c.env.DB, timezone: c.env.USER_TIMEZONE });
  const rows = await model.intradaySeries(metric, from, to, { archive: false });
  return c.json({ metric, date, points: rows });
});
