import type { D1Migration } from "@cloudflare/vitest-plugin";
import type { Env as WorkerEnv } from "../src/types";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      // Synthetic credentials are always supplied by vitest.workers.config.ts.
      readonly GOOGLE_HEALTH_CLIENT_ID: string;
      readonly GOOGLE_HEALTH_CLIENT_SECRET: string;
      readonly GOOGLE_HEALTH_REFRESH_TOKEN: string;
      readonly TEST_MIGRATIONS: D1Migration[];
    }
  }
}
