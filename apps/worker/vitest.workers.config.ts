import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: "./cloudflare.config.ts",
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("../../migrations"),
          FITBIT_CLIENT_ID: "test-client-id",
          FITBIT_CLIENT_SECRET: "test-client-secret",
          FITBIT_REFRESH_TOKEN_SEED: "test-seed-refresh",
          FITBIT_SUBSCRIBER_VERIFY: "test-subscriber-verify",
        },
      },
    })),
  ],
  test: {
    include: ["test-workers/**/*.test.ts"],
  },
});
