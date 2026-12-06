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
      DB: bindings.d1({
        name: "fitbit_vital_monitor",
        id: "da06585e-d2c6-42ee-b2cc-4e2f125be900",
      }),
    },
  },
});
