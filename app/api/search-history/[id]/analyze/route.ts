import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { requestSearchAnalysisRetry } from "@/lib/services/search";

type RouteContext = { params: Promise<{ id: string }> };

export const maxDuration = 60;

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "search-analysis-retry", {
      limit: 10,
      windowMs: 60_000,
    });

    // Only resets failed/stale leases to pending. The client then drains the
    // queue through bounded /process batches, so nothing is lost on timeout.
    const result = await requestSearchAnalysisRetry(user.id, id);
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
