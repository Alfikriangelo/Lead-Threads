import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { summarizeSearchAnalysis } from "@/lib/domain";
import { getSessionUser } from "@/lib/auth";
import { getSearchHistoryDetailForUser } from "@/lib/services/search";
import { getStore } from "@/lib/store";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    const store = await getStore();
    const detail = await getSearchHistoryDetailForUser(user.id, id, { store });
    if (!detail) {
      return jsonError("NOT_FOUND", "Search history record not found.", 404);
    }
    return jsonSuccess({
      history: detail.history,
      items: detail.items,
      metrics: summarizeSearchAnalysis(detail.items),
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    const store = await getStore();
    const deleted = await store.deleteSearchHistory(user.id, id);
    if (!deleted) {
      return jsonError("NOT_FOUND", "Search history record not found.", 404);
    }
    return jsonSuccess({ deleted: true, id });
  } catch (error) {
    return handleRouteError(error);
  }
}
