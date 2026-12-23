import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { firstIssue, paginationSchema } from "@/lib/validation";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const url = new URL(request.url);
    const parsed = paginationSchema.safeParse({
      page: url.searchParams.get("page") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsed.success) {
      return jsonError("INVALID_REQUEST", firstIssue(parsed.error), 400);
    }
    const { page, limit } = parsed.data;
    const store = await getStore();
    const offset = (page - 1) * limit;
    const [items, total] = await Promise.all([
      store.listSearchHistory(user.id, limit, offset),
      store.countSearchHistory(user.id),
    ]);
    return jsonSuccess({
      items,
      page,
      limit,
      total,
      hasMore: offset + items.length < total,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
