export type AiErrorCode =
  | "not_configured"
  | "auth"
  | "rate_limit"
  | "timeout"
  | "invalid_response"
  | "provider_error";

export class AiError extends Error {
  readonly code: AiErrorCode;
  /** Parsed Retry-After hint from a provider response, in milliseconds. */
  readonly retryAfterMs: number | null;
  /** Safe HTTP status from the provider response, when available. */
  readonly status: number | null;
  /** Safe provider error code (never the raw message or payload). */
  readonly providerCode: string | null;
  /** True when the caller's deadline stopped work before the provider failed. */
  readonly deadlineExhausted: boolean;

  constructor(
    code: AiErrorCode,
    message: string,
    options: {
      retryAfterMs?: number | null;
      status?: number | null;
      providerCode?: string | null;
      deadlineExhausted?: boolean;
    } = {},
  ) {
    super(message);
    this.name = "AiError";
    this.code = code;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.status = options.status ?? null;
    this.providerCode = options.providerCode ?? null;
    this.deadlineExhausted = options.deadlineExhausted ?? false;
  }
}
