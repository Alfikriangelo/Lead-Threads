import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { retryAutomatedReplyForLead } from "@/lib/services/auto-reply-eligibility";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "auto-reply-retry", {
      limit: 10,
      windowMs: 60_000,
    });
    const result = await retryAutomatedReplyForLead(user.id, id);
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
