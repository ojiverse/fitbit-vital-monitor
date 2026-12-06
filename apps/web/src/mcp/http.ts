import { createReadModel } from "@fitbit-vital-monitor/read-model";
import { createMcpHandler } from "@modelcontextprotocol/server";
import type { Env } from "../types";
import { createVitalsMcpServer } from "./index";

const hosts = new Set([
  "vital.oldbigbuddha.dev",
  "vital.oldbigbuddha.net",
  "localhost",
  "127.0.0.1",
]);
const origins = new Set(["https://chatgpt.com", "https://chat.openai.com"]);
export const MAX_MCP_BODY = 65_536;

export async function mcpFetch(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!hosts.has(url.hostname)) return new Response("Not found", { status: 404 });
  const origin = request.headers.get("Origin");
  // ChatGPT connects server-to-server and need not send Origin. A present Origin
  // must exactly match a trusted browser origin; never reflect arbitrary origins.
  if (origin !== null && origin !== url.origin && !origins.has(origin)) {
    return new Response("Forbidden origin", { status: 403 });
  }
  if (request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
  }
  // Shared ceiling bounds archive costs even if callers rotate source IPs.
  const { success } = await env.MCP_RATE_LIMIT.limit({ key: "public-mcp" });
  if (!success) {
    return new Response("Rate limit exceeded", { status: 429, headers: { "Retry-After": "60" } });
  }
  // Legacy SDK traffic accepts JSON-RPC batches. Permit one message per HTTP
  // request so batching cannot multiply the shared rate limit's storage budget.
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_MCP_BODY) {
          await reader.cancel();
          return new Response("Request body too large", { status: 413 });
        }
        chunks.push(value);
      }
    } catch {
      return new Response("Invalid request body", { status: 400 });
    } finally {
      reader.releaseLock();
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    if (Array.isArray(JSON.parse(new TextDecoder().decode(body)))) {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Send one JSON-RPC message per request" },
        },
        { status: 400 },
      );
    }
  } catch {
    // Let the SDK produce its standard JSON-RPC parse error.
  }
  const model = createReadModel({
    db: env.DB,
    archive: env.ARCHIVE,
    timezone: env.USER_TIMEZONE,
  });
  const handler = createMcpHandler(
    () => createVitalsMcpServer(model, { timezone: env.USER_TIMEZONE, now: () => new Date() }),
    { legacy: "stateless", responseMode: "json", maxRequestBodySize: MAX_MCP_BODY },
  );
  return handler.fetch(new Request(request, { body }));
}
