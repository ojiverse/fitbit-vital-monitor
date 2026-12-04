import { z } from "zod";
import { requestJson } from "./client";

export const GOOGLE_HEALTH_SCOPES = [
  "googlehealth.activity_and_fitness.readonly",
  "googlehealth.health_metrics_and_measurements.readonly",
  "googlehealth.sleep.readonly",
  "googlehealth.settings.readonly",
].map((scope) => `https://www.googleapis.com/auth/${scope}`);

export const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
  scope: z.string().optional(),
  token_type: z.string(),
});

export function refreshAccessToken(clientId: string, clientSecret: string, refreshToken: string) {
  return requestJson(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    },
    tokenResponseSchema,
  );
}

export async function credentialFingerprint(
  clientId: string,
  refreshToken: string,
): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(clientId + refreshToken),
  );
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}
