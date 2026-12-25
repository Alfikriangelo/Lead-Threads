import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  deleteThreadsHomeFeedCookieForUser,
  getThreadsHomeFeedCookieStatusForUser,
  saveThreadsHomeFeedCookieForUser,
} from "@/lib/services/threads-home-feed";
import { getStore } from "@/lib/store";
import {
  firstIssue,
  threadsHomeFeedCookieSchema,
} from "@/lib/validation";

export const runtime = "nodejs";

/** Owner-only status: never returns the saved cookie value. */
export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    const store = await getStore();
    const status = await getThreadsHomeFeedCookieStatusForUser(
      user.id,
      store,
      user,
    );
    return jsonSuccess({ status });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Owner-only: encrypt and save the Threads session cookie. */
export async function PUT(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    const parsed = threadsHomeFeedCookieSchema.safeParse(
      await readJsonBody(request),
    );
    if (!parsed.success) {
      return jsonError("INVALID_COOKIE", firstIssue(parsed.error), 400);
    }
    enforceRateLimit(user.id, "home-feed-cookie", {
      limit: 10,
      windowMs: 60_000,
    });
    const store = await getStore();
    const status = await saveThreadsHomeFeedCookieForUser({
      userId: user.id,
      user,
      cookie: parsed.data.cookie,
      store,
    });
    return jsonSuccess({ status });
  } catch (error) {
    return handleRouteError(error);
  }
}

/** Owner-only: delete the saved Threads session cookie. */
export async function DELETE() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    enforceRateLimit(user.id, "home-feed-cookie", {
      limit: 10,
      windowMs: 60_000,
    });
    const store = await getStore();
    const status = await deleteThreadsHomeFeedCookieForUser({
      userId: user.id,
      user,
      store,
    });
    return jsonSuccess({ status });
  } catch (error) {
    return handleRouteError(error);
  }
}
