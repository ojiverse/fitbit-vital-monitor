import type { Env } from "../types";
import { runArchive } from "./archive";
import { runSteps } from "./run-steps";

// Archive-only job; body measurements are collected by the hourly job.
export async function runBody(env: Env): Promise<void> {
  await runSteps("body", [{ name: "archive", run: () => runArchive(env) }]);
}
