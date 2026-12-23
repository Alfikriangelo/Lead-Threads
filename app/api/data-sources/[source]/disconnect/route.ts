import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { disconnectDataSourceForUser } from "@/lib/services/data-sources";

type RouteContext = { params: Promise<{ source: string }> };

export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { source } = await context.params;
    const result = await disconnectDataSourceForUser(user.id, source);
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
