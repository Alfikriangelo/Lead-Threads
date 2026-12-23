export type AiErrorCode =
  | "not_configured"
  | "auth"
  | "rate_limit"
  | "timeout"
  | "invalid_response"
  | "provider_error";

export class AiError extends Error {
  readonly code: AiErrorCode;

  constructor(code: AiErrorCode, message: string) {
    super(message);
    this.name = "AiError";
    this.code = code;
  }
}
