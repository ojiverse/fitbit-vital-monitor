import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "fitbit-vital-monitor-web",
    compatibilityDate: "2026-12-06",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.ts",
    observability: { enabled: true },
    env: {
      USER_TIMEZONE: bindings.text("Asia/Tokyo"),
      ARCHIVE: bindings.r2({ name: "fitbit-vital-monitor-archive" }),
      MCP_RATE_LIMIT: bindings.rateLimit({
        namespace: "1001",
        simple: { limit: 60, period: 60 },
      }),
      DB: bindings.d1({
        name: "fitbit_vital_monitor",
        id: "da06585e-d2c6-42ee-b2cc-4e2f125be900",
      }),
    },
  },
});
