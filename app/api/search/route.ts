import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { buildSearchResultPage } from "@/lib/search-results-page";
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

    enforceRateLimit(user.id, "search", { limit: 30, windowMs: 60_000 });
    const outcome = await runSearch(user.id, parsed.data);
    const resultPage = buildSearchResultPage(outcome.items, {
      page: 1,
      limit: 10,
    });
    return jsonSuccess({
      searchId: outcome.history.id,
      source: outcome.source,
      status: outcome.status,
      items: outcome.items,
      resultPage,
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
