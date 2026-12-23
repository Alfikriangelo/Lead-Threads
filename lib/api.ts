import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { AiError } from "@/lib/ai/errors";
import { ConnectorError, type ConnectorErrorCode } from "@/lib/connectors/types";

const CONNECTOR_ERROR_RESPONSES: Record<
  ConnectorErrorCode,
  { code: string; status: number }
> = {
  invalid_request: { code: "INVALID_SEARCH_REQUEST", status: 400 },
  disabled: { code: "SOURCE_DISABLED", status: 409 },
  not_configured: { code: "SOURCE_DISABLED", status: 409 },
  not_authorized: { code: "SOURCE_NOT_AUTHORIZED", status: 403 },
  not_connected: { code: "SOURCE_NOT_AUTHORIZED", status: 403 },
  token_expired: { code: "SOURCE_NOT_AUTHORIZED", status: 403 },
  rate_limited: { code: "RATE_LIMITED", status: 429 },
  timeout: { code: "SOURCE_TIMEOUT", status: 504 },
  unsupported: { code: "UNSUPPORTED_FILTER", status: 422 },
  provider_error: { code: "SOURCE_PROVIDER_ERROR", status: 502 },
  invalid_response: { code: "SOURCE_PROVIDER_ERROR", status: 502 },
};

/** Maps a connector error code to the PRD API error code and HTTP status. */
export function connectorErrorResponse(code: ConnectorErrorCode): {
  code: string;
  status: number;
} {
  return CONNECTOR_ERROR_RESPONSES[code] ?? {
    code: "SOURCE_PROVIDER_ERROR",
    status: 502,
  };
}

/** Expected, user-facing API failure with an explicit status code. */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

export type ApiSuccess<T> = { success: true; data: T };
export type ApiFailure = {
  success: false;
  error: { code: string; message: string; requestId?: string };
};

export function jsonSuccess<T>(
  data: T,
  status = 200,
  init?: ResponseInit,
): NextResponse<ApiSuccess<T>> {
  return NextResponse.json({ success: true as const, data }, { ...init, status });
}

export function jsonError(
  code: string,
  message: string,
  status: number,
  requestId: string = randomUUID(),
): NextResponse<ApiFailure> {
  return NextResponse.json(
    {
      success: false as const,
      error: { code, message, requestId },
    },
    { status },
  );
}

export function unauthorizedResponse(): NextResponse {
  return jsonError("UNAUTHENTICATED", "Sign in to continue.", 401);
}

export async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError("INVALID_JSON", "Request body must be valid JSON.", 400);
  }
}

/** Maps known errors to safe JSON responses without leaking internals. */
export function handleRouteError(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    return jsonError(error.code, error.message, error.status);
  }
  if (error instanceof ConnectorError) {
    const mapped = connectorErrorResponse(error.code);
    return jsonError(mapped.code, error.message, mapped.status);
  }
  if (error instanceof AiError) {
    if (error.code === "timeout") {
      return jsonError("AI_TIMEOUT", error.message, 504);
    }
    if (error.code === "rate_limit") {
      return jsonError("RATE_LIMITED", error.message, 429);
    }
    if (error.code === "not_configured" || error.code === "auth") {
      return jsonError("AI_UNAVAILABLE", error.message, 503);
    }
    return jsonError("AI_PROVIDER_ERROR", error.message, 502);
  }
  console.error(
    "[api] Unexpected error:",
    error instanceof Error ? error.message : "unknown",
  );
  return jsonError(
    "INTERNAL_ERROR",
    "Something went wrong. Please try again.",
    500,
  );
}
