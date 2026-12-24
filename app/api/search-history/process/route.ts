import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { processNextSearchAnalysisBatch } from "@/lib/services/search";

// Keeps the batch inside the route timeout, matching /search-history/[id]/process.
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    enforceRateLimit(user.id, "search-analysis-queue", {
      limit: 60,
      windowMs: 60_000,
    });

    const url = new URL(request.url);
    const excludeHistoryId =
      url.searchParams.get("exclude")?.trim().slice(0, 100) || undefined;
    const result = await processNextSearchAnalysisBatch(user.id, {
      excludeHistoryId,
    });
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
