import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { analyzeLeadForUser } from "@/lib/services/leads";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "analyze", { limit: 20, windowMs: 60_000 });
    const analysis = await analyzeLeadForUser(user.id, id);
    return jsonSuccess({ analysis });
  } catch (error) {
    return handleRouteError(error);
  }
}
