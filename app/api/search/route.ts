import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { enforceRateLimit } from "@/lib/rate-limit";
import { runSearch } from "@/lib/services/search";
import {
  firstIssue,
  hasUnsupportedKeys,
  searchSchema,
  unsupportedKeysMessage,
} from "@/lib/validation";

// Live sources may scrape pages; analysis itself runs in bounded batches via
// POST /api/search-history/:id/process instead of after().
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const parsed = searchSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      if (hasUnsupportedKeys(parsed.error)) {
        return jsonError(
          "UNSUPPORTED_FILTER",
          unsupportedKeysMessage(parsed.error),
          422,
        );
      }
      return jsonError(
        "INVALID_SEARCH_REQUEST",
        firstIssue(parsed.error),
        400,
      );
    }

    if (
      parsed.data.source === "threads_home_feed" &&
      !isThreadsHomeFeedOwner(user)
    ) {
      return jsonError(
        "SOURCE_NOT_AUTHORIZED",
        "Threads home feed is only available to the workspace owner.",
        403,
      );
    }
    enforceRateLimit(user.id, "search", { limit: 30, windowMs: 60_000 });
    const outcome = await runSearch(user.id, parsed.data);
    return jsonSuccess({
      searchId: outcome.history.id,
      source: outcome.source,
      status: outcome.status,
      items: outcome.items,
      hasMore: outcome.hasMore,
      nextCursor: outcome.nextCursor,
      note: outcome.note,
      diagnostics: outcome.diagnostics,
      history: outcome.history,
      metrics: outcome.metrics,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
