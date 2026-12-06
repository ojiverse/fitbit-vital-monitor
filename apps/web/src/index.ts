import { Hono } from "hono";
import { cors } from "hono/cors";
import { metricsApp } from "./api/metrics";
import { vitalsApp } from "./api/vitals";
import { mcpFetch } from "./mcp/http";
import type { Env, HonoEnv } from "./types";

const app = new Hono<HonoEnv>();

// Browser and Prometheus endpoints are public and read-only.
app.use("/api/*", cors({ origin: "*" }));
app.use("/metrics", cors({ origin: "*" }));
app.get("/healthz", (c) => c.text("ok"));
app.all("/mcp", (c) => mcpFetch(c.req.raw, c.env));
app.route("/api/vitals", vitalsApp);
app.route("/metrics", metricsApp);

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
