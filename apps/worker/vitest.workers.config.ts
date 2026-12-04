import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: "./cloudflare.config.ts",
      miniflare: {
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
