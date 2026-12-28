import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import {
  deleteLocalLeadForUser,
  updateLocalLeadContactedForUser,
} from "@/lib/services/local-leads";
import { firstIssue, localLeadContactedSchema } from "@/lib/validation";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const { id } = await context.params;
    const parsed = localLeadContactedSchema.safeParse(
      await readJsonBody(request),
    );
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    const lead = await updateLocalLeadContactedForUser(
      user.id,
      id,
      parsed.data.contacted,
    );
    return jsonSuccess({ lead });
  } catch (error) {
    return handleRouteError(error);
  }
}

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
