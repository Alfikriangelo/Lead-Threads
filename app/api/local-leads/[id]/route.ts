import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { deleteLocalLeadForUser } from "@/lib/services/local-leads";

type RouteContext = { params: Promise<{ id: string }> };

export async function DELETE(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    await deleteLocalLeadForUser(user.id, id);
    return jsonSuccess({ deleted: true, id });
  } catch (error) {
    return handleRouteError(error);
  }
}
