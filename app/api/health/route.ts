import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { getWorkspaceHealthForUser } from "@/lib/services/health";

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    const health = await getWorkspaceHealthForUser(user.id);
    return jsonSuccess({ health });
  } catch (error) {
    return handleRouteError(error);
  }
}
