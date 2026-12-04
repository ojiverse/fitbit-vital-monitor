import type { z } from "zod";
import { UpstreamError, responseError } from "./errors";

const BASE_URL = "https://health.googleapis.com/v4/users/me/";

// One request only: retries belong to the collector gate on a subsequent tick.
export async function requestJson<T>(
  url: string,
  init: RequestInit,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "error" });
  } catch {
    throw new UpstreamError("transient", null, "NETWORK_ERROR");
  }
  if (!response.ok) throw await responseError(response);
  try {
    return schema.parse(await response.json());
  } catch {
    // Zod errors may contain user data. Do not expose their message or cause.
    throw new UpstreamError("transient", response.status, "INVALID_RESPONSE");
  }
}

export function ghGet<T>(
  accessToken: string,
  path: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<T> {
  return requestJson(
    `${BASE_URL}${path}`,
    {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    },
    schema,
  );
}

export function ghPost<T>(
  accessToken: string,
  path: string,
  body: unknown,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<T> {
  return requestJson(
    `${BASE_URL}${path}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    schema,
  );
}
