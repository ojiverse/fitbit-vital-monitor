export type UpstreamErrorKind = "transient" | "auth" | "permanent";

// Only machine-readable codes cross the upstream trust boundary. Never retain bodies/messages.
export function safeReason(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(value)
    ? value
    : undefined;
}

export class UpstreamError extends Error {
  constructor(
    readonly kind: UpstreamErrorKind,
    readonly status: number | null,
    readonly reason: string,
    readonly retryAfterSeconds?: number,
  ) {
    super(`Google Health ${status ?? "network"} ${safeReason(reason) ?? "UPSTREAM_ERROR"}`);
    this.name = "UpstreamError";
    this.reason = safeReason(reason) ?? "UPSTREAM_ERROR";
  }
}

export function classifyError(status: number, reason?: string, retryAfterSeconds?: number) {
  const kind = [429, 500, 502, 503, 504].includes(status)
    ? "transient"
    : status === 401 ||
        status === 403 ||
        reason === "invalid_grant" ||
        reason === "ACCOUNT_NOT_LINKED"
      ? "auth"
      : "permanent";
  return new UpstreamError(kind, status, reason ?? `HTTP_${status}`, retryAfterSeconds);
}

export async function responseError(response: Response): Promise<UpstreamError> {
  let reason: string | undefined;
  try {
    const body = (await response.json()) as {
      error?: string | { status?: string; details?: Array<{ "@type"?: string; reason?: string }> };
    };
    if (typeof body.error === "string") reason = safeReason(body.error);
    else {
      const info = body.error?.details?.find(
        (detail) => detail["@type"] === "type.googleapis.com/google.rpc.ErrorInfo",
      );
      reason = safeReason(info?.reason) ?? safeReason(body.error?.status);
    }
  } catch {
    // Non-JSON errors are still classified by HTTP status, without retaining their text.
  }
  const header = response.headers.get("Retry-After");
  const seconds = header
    ? /^\d+$/.test(header)
      ? Number(header)
      : (Date.parse(header) - Date.now()) / 1000
    : Number.NaN;
  return classifyError(
    response.status,
    reason,
    Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : undefined,
  );
}
