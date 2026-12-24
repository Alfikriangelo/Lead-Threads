import { after } from "next/server";
import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { runSearch, runSearchAnalysis } from "@/lib/services/search";
import {
  firstIssue,
  hasUnsupportedKeys,
  searchSchema,
  unsupportedKeysMessage,
} from "@/lib/validation";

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
    if (outcome.status === "queued") {
      // AI analysis runs after the response so the search UI can render the
      // stored posts immediately while progress is polled per result.
      after(async () => {
        await runSearchAnalysis(user.id, outcome.history.id);
      });
    }
    return jsonSuccess({
      searchId: outcome.history.id,
      source: outcome.source,
      status: outcome.status,
      items: outcome.items,
      hasMore: outcome.hasMore,
      note: outcome.note,
      diagnostics: outcome.diagnostics,
      history: outcome.history,
      metrics: outcome.metrics,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
