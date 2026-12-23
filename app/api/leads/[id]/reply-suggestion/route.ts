import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { generateDraftReplyForLead } from "@/lib/services/leads";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "reply", { limit: 20, windowMs: 60_000 });
    const reply = await generateDraftReplyForLead(user.id, id);
    return jsonSuccess({ reply }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
}
