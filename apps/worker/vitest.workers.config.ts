import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: "./cloudflare.config.ts",
      miniflare: {
        workers: [
          {
            name: "fitbit-vital-monitor-web",
            rootPath: "../web",
            modules: true,
            scriptPath: ".cloudflare/output/v1/workers/default/bundle/index.js",
            compatibilityDate: "2026-12-06",
            compatibilityFlags: ["nodejs_compat"],
            d1Databases: { DB: "da06585e-d2c6-42ee-b2cc-4e2f125be900" },
            bindings: { USER_TIMEZONE: "Asia/Tokyo" },
            r2Buckets: { ARCHIVE: "fitbit-vital-monitor-archive" },
            ratelimits: {
              MCP_RATE_LIMIT: {
                namespace_id: "1001",
                simple: { limit: 60, period: 60 },
              },
            },
            assets: { directory: "../gui/dist", routerConfig: { has_user_worker: true } },
          },
        ],
        // Keep real workerd fetch/redirect handling, but never contact Google.
        outboundService: async (request) => {
          const url = new URL(request.url);
          if (url.origin === "https://oauth2.googleapis.com" && url.pathname === "/token") {
            const form = new URLSearchParams(await request.text());
            if (
              request.method === "POST" &&
              form.get("client_id") === "test-client-id" &&
              form.get("client_secret") === "test-client-secret" &&
              form.get("refresh_token") === "test-refresh" &&
              form.get("grant_type") === "refresh_token"
            ) {
              return Response.json({
                access_token: "runtime-access-token",
                expires_in: 3600,
                token_type: "Bearer",
              });
            }
          }
          if (
            url.origin === "https://health.googleapis.com" &&
            request.headers.get("Authorization") === "Bearer runtime-access-token"
          ) {
            if (url.pathname === "/v4/users/me/identity") {
              return Response.json({ userId: "runtime-user" });
            }
            const status = Number(url.pathname.match(/^\/v4\/users\/me\/redirect\/(\d+)$/)?.[1]);
            if (status >= 300 && status < 400) {
              return new Response(null, {
                status,
                headers: { Location: "https://health.googleapis.com/v4/users/me/identity" },
              });
            }
          }
          throw new Error(
            `Unexpected upstream request: ${request.method} ${url.origin}${url.pathname}`,
          );
        },
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("../../migrations"),
          GOOGLE_HEALTH_CLIENT_ID: "test-client-id",
          GOOGLE_HEALTH_CLIENT_SECRET: "test-client-secret",
          GOOGLE_HEALTH_REFRESH_TOKEN: "test-refresh",
        },
      },
    })),
  ],
  test: {
    include: ["test-workers/**/*.test.ts"],
  },
});
