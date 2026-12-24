import { after } from "next/server";
import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  requestSearchAnalysisRetry,
  runSearchAnalysis,
} from "@/lib/services/search";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "search-analysis-retry", {
      limit: 10,
      windowMs: 60_000,
    });

    const result = await requestSearchAnalysisRetry(user.id, id);
    if (result.queued && !result.alreadyRunning) {
      after(async () => {
        await runSearchAnalysis(user.id, id, { retry: true });
      });
    }
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
