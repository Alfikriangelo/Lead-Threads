import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { summarizeSearchAnalysis, type SearchResultItem } from "@/lib/domain";
import { getSessionUser } from "@/lib/auth";
import { getStore } from "@/lib/store";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    const store = await getStore();
    const history = await store.getSearchHistory(user.id, id);
    if (!history) {
      return jsonError("NOT_FOUND", "Search history record not found.", 404);
    }
    const items: SearchResultItem[] = await store.getSearchHistoryResults(
      user.id,
      id,
    );
    return jsonSuccess({
      history,
      items,
      metrics: summarizeSearchAnalysis(items),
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
