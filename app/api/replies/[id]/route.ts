import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { firstIssue, replyUpdateSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    const parsed = replyUpdateSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    const store = await getStore();
    const reply = await store.updateReply(user.id, id, parsed.data.content);
    if (!reply) {
      return jsonError("NOT_FOUND", "Reply draft not found.", 404);
    }
    return jsonSuccess({ reply });
  } catch (error) {
    return handleRouteError(error);
  }
}
