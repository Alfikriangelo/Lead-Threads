import { handleRouteError, jsonSuccess } from "@/lib/api";
import { verifyCronRequest } from "@/lib/cron";
import { runScheduledAnalysisQueue } from "@/lib/services/scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  const authError = verifyCronRequest(request);
  if (authError) return authError;
  const summary = await runScheduledAnalysisQueue();
  return jsonSuccess(summary);
}

/**
 * Frequent queue worker entry point: drains pending scheduled analyses and
 * immediately auto-replies to qualifying leads as soon as they are scored.
 */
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
