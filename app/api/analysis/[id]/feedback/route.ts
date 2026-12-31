import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { learnUserPreferences } from "@/lib/services/learning";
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
    // Retrain the learned preference profile immediately so the user's next
    // search, ranking, analysis, and auto-lead run uses this label.
    let learning: {
      learned: boolean;
      reason: string;
      feedbackCount: number;
      newFeedbackCount: number;
      profile: unknown;
      errorMessage?: string;
    };
    try {
      const result = await learnUserPreferences(user.id, { store });
      learning = {
        learned: result.learned,
        reason: result.reason,
        feedbackCount: result.feedbackCount,
        newFeedbackCount: result.newFeedbackCount,
        profile: result.profile,
        ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
      };
    } catch {
      learning = {
        learned: false,
        reason: "error",
        feedbackCount: 0,
        newFeedbackCount: 0,
        profile: null,
        errorMessage: "Feedback was saved, but learning could not be updated.",
      };
    }
    return jsonSuccess({ analysis, learning });
  } catch (error) {
    return handleRouteError(error);
  }
}
