import type { D1Migration } from "@cloudflare/vitest-plugin";
import type { Env as WebEnv } from "../src/types";

declare global {
  namespace Cloudflare {
    interface Env extends Omit<WebEnv, "ARCHIVE"> {
      readonly ARCHIVE: R2Bucket;
      readonly TEST_MIGRATIONS: D1Migration[];
    }
  }
}
