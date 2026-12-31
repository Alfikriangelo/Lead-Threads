import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { getSearchHistoryResultsPageForUser } from "@/lib/services/search";
import { getStore } from "@/lib/store";
import {
  firstIssue,
  searchHistoryResultsQuerySchema,
} from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const url = new URL(request.url);
    const param = (name: string): string | undefined => {
      const value = url.searchParams.get(name)?.trim();
      return value ? value : undefined;
    };
    const parsed = searchHistoryResultsQuerySchema.safeParse({
      page: param("page"),
      limit: param("limit"),
      categories: param("categories"),
    });
    if (!parsed.success) {
      return jsonError("INVALID_REQUEST", firstIssue(parsed.error), 400);
    }
    const { id } = await context.params;
    const store = await getStore();
    const detail = await getSearchHistoryResultsPageForUser(
      user.id,
      id,
      {
        page: parsed.data.page,
        limit: parsed.data.limit,
        categories: parsed.data.categories,
      },
      { store },
    );
    if (!detail) {
      return jsonError("NOT_FOUND", "Search history record not found.", 404);
    }
    const { history } = detail;
    const result = detail.result;
    return jsonSuccess({
      history,
      items: result.items,
      page: result.page,
      limit: result.limit,
      total: result.total,
      unfilteredTotal: result.unfilteredTotal,
      hasMore: result.hasMore,
      categoryCounts: result.categoryCounts,
      metrics: result.metrics,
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
