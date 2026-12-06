import { bindings, defineConfig, exports, triggers } from "cf/config";

// D1 migrations are applied separately with `cf d1 migrations apply <id> --dir ../../migrations`.
// Keep the existing TokenStore SQLite export and binding to preserve DO storage.

export default defineConfig({
  worker: {
    name: "fitbit-vital-monitor",
    compatibilityDate: "2024-12-18",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
    },
    triggers: [
      triggers.scheduled({
        schedule: "*/15 * * * *",
      }),
      triggers.scheduled({
        schedule: "0 * * * *",
      }),
      triggers.scheduled({
        schedule: "0 */4 * * *",
      }),
    ],
    env: {
      USER_TIMEZONE: bindings.text("Asia/Tokyo"),
      WEB: bindings.worker({ worker: "fitbit-vital-monitor-web" }),
      WORKER_VERSION: bindings.versionMetadata(),
      // OAuth secrets are optional at deploy time, so do not declare required secret bindings.
      // Env types them separately; TokenStore reports auth_required until they are configured.
      DB: bindings.d1({
        name: "fitbit_vital_monitor",
        id: "da06585e-d2c6-42ee-b2cc-4e2f125be900",
      }),
      ARCHIVE: bindings.r2({
        name: "fitbit-vital-monitor-archive",
      }),
      TOKEN_STORE: bindings.durableObject({
        worker: "fitbit-vital-monitor",
        exportName: "TokenStore",
      }),
    },
    exports: {
      TokenStore: exports.durableObject({
        storage: "sqlite",
      }),
    },
  },
});
