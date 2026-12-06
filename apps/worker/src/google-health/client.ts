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
    // Workers supports manual redirects without the fetch_redirect_error flag.
    // Never follow redirects with OAuth credentials or bearer tokens attached.
    response = await fetch(url, { ...init, redirect: "manual" });
  } catch {
    throw new UpstreamError("transient", null, "NETWORK_ERROR");
  }
  if (response.status >= 300 && response.status < 400) {
    throw new UpstreamError("permanent", response.status, `HTTP_${response.status}`);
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
