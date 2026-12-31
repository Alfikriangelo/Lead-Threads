import { handleRouteError, jsonSuccess } from "@/lib/api";
import { verifyCronRequest } from "@/lib/cron";
import { runScheduledSearches } from "@/lib/services/scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(request: Request) {
  const authError = verifyCronRequest(request);
  if (authError) return authError;
  const summary = await runScheduledSearches();
  return jsonSuccess(summary);
}

/** Scheduled automation entry point (every 20 minutes): search, analyze, and optionally reply. */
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
