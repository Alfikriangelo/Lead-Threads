import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { getStore } from "@/lib/store";
import { firstIssue, profileSchema } from "@/lib/validation";

export async function PATCH(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const parsed = profileSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    const store = await getStore();
    const updated = await store.updateUserFullName(
      user.id,
      parsed.data.fullName,
    );
    if (!updated) {
      return jsonError("NOT_FOUND", "Profile not found.", 404);
    }
    return jsonSuccess({ user: updated });
  } catch (error) {
    return handleRouteError(error);
  }
}
