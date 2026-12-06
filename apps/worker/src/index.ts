import { dispatchCron } from "./cron";
import type { Env } from "./types";

export { TokenStore } from "./token-store";

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return env.WEB.fetch(request);
  },
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(dispatchCron(controller.cron, env));
  },
} satisfies ExportedHandler<Env>;
