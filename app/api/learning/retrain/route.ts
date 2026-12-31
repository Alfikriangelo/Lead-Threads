import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { learnUserPreferences } from "@/lib/services/learning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Manual learning entry point: immediately rebuilds the signed-in user's
 * learned preference profile from their latest feedback instead of waiting
 * for the scheduled cron sweep. The feedback fingerprint still gates writes.
 */
export async function POST() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    enforceRateLimit(user.id, "learning-retrain", {
      limit: 10,
      windowMs: 60_000,
    });
    const result = await learnUserPreferences(user.id);
    return jsonSuccess({
      learned: result.learned,
      reason: result.reason,
      feedbackCount: result.feedbackCount,
      newFeedbackCount: result.newFeedbackCount,
      profile: result.profile,
      ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
