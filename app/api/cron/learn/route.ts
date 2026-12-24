import { handleRouteError, jsonSuccess } from "@/lib/api";
import { verifyCronRequest } from "@/lib/cron";
import { runScheduledLearning } from "@/lib/services/learning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  const authError = verifyCronRequest(request);
  if (authError) return authError;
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
