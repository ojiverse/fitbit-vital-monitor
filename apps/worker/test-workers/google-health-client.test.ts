import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ghGet } from "../src/google-health/client";
import { refreshAccessToken } from "../src/google-health/oauth";

// Outbound service fixtures live in vitest.workers.config.ts. Do not mock global
// fetch: the runtime must validate RequestInit before reaching those fixtures.
describe("Google Health client in workerd", () => {
  it("refreshes OAuth and fetches data using the real runtime fetch", async () => {
    const token = await refreshAccessToken("test-client-id", "test-client-secret", "test-refresh");
    expect(token.access_token).toBe("runtime-access-token");
    await expect(
      ghGet(token.access_token, "identity", z.object({ userId: z.string() })),
    ).resolves.toEqual({ userId: "runtime-user" });
  });

  it.each([300, 301, 302, 303, 304, 307, 308, 399])(
    "rejects HTTP %i without following or retrying it",
    async (status) => {
      await expect(
        ghGet("runtime-access-token", `redirect/${status}`, z.object({ userId: z.string() })),
      ).rejects.toMatchObject({ kind: "permanent", status, reason: `HTTP_${status}` });
    },
  );
});
