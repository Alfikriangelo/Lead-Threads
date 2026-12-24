import { timingSafeEqual } from "node:crypto";
import { handleRouteError, jsonError, jsonSuccess } from "@/lib/api";
import { getCronSecret } from "@/lib/env";
import { runScheduledLearning } from "@/lib/services/learning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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

async function handle(request: Request) {
  const secret = getCronSecret();
  if (!secret) {
    return jsonError(
      "CRON_NOT_CONFIGURED",
      "Scheduled learning is not configured on this deployment.",
      503,
    );
  }
  if (!isAuthorized(request, secret)) {
    return jsonError("UNAUTHORIZED", "Invalid cron credentials.", 401);
  }
  const summary = await runScheduledLearning();
  return jsonSuccess(summary);
}

/** Scheduled learning entry point: learns only from new feedback since last run. */
export async function GET(request: Request) {
  try {
    return await handle(request);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    return await handle(request);
  } catch (error) {
    return handleRouteError(error);
  }
}
