import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { feedbackSchema, firstIssue } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    const parsed = feedbackSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    const store = await getStore();
    const analysis = await store.setAnalysisFeedback(
      user.id,
      id,
      parsed.data.feedback,
    );
    if (!analysis) {
      return jsonError("NOT_FOUND", "Analysis not found.", 404);
    }
    return jsonSuccess({ analysis });
  } catch (error) {
    return handleRouteError(error);
  }
}
