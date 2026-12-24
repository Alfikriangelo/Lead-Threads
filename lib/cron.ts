import { timingSafeEqual } from "node:crypto";
import { jsonError } from "@/lib/api";
import { getCronSecret } from "@/lib/env";

function safeEqual(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function isAuthorized(request: Request, secret: string): boolean {
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  const bearer = match?.[1]?.trim() ?? "";
  const headerSecret = request.headers.get("x-cron-secret")?.trim() ?? "";
  return (
    (bearer.length > 0 && safeEqual(bearer, secret)) ||
    (headerSecret.length > 0 && safeEqual(headerSecret, secret))
  );
}

/**
 * Authorizes a scheduled-job request against CRON_SECRET. Returns an error
 * response when the job is unconfigured or credentials are invalid, or null
 * when the request may proceed.
 */
export function verifyCronRequest(request: Request) {
  const secret = getCronSecret();
  if (!secret) {
    return jsonError(
      "CRON_NOT_CONFIGURED",
      "Scheduled jobs are not configured on this deployment.",
      503,
    );
  }
  if (!isAuthorized(request, secret)) {
    return jsonError("UNAUTHORIZED", "Invalid cron credentials.", 401);
  }
  return null;
}
