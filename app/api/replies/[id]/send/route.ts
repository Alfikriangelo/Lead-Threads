import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { sendReplyForUser } from "@/lib/services/leads";
import { firstIssue, replySendSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    enforceRateLimit(user.id, "reply-send", { limit: 10, windowMs: 60_000 });
    const parsed = replySendSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    const reply = await sendReplyForUser(user.id, id, parsed.data.content);
    return jsonSuccess({ reply });
  } catch (error) {
    return handleRouteError(error);
  }
}
