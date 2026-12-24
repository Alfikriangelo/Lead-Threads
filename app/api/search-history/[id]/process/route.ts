import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { processSearchAnalysisBatch } from "@/lib/services/search";

type RouteContext = { params: Promise<{ id: string }> };

// A single batch stays well under this limit (see DEFAULT_ANALYSIS_BATCH_BUDGET_MS).
export const maxDuration = 60;

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "search-analysis-process", {
      limit: 60,
      windowMs: 60_000,
    });

    const result = await processSearchAnalysisBatch(user.id, id);
    if (!result) {
      return jsonError("NOT_FOUND", "Search history record not found.", 404);
    }
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
