import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { getWorkspaceHealthForUser } from "@/lib/services/health";

/** Owner-only diagnostics endpoint. Never exposed from the product UI. */
export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    if (!isThreadsHomeFeedOwner(user)) {
      return jsonError(
        "FORBIDDEN",
        "Workspace health is restricted to the workspace owner.",
        403,
      );
    }
    const health = await getWorkspaceHealthForUser(user.id);
    return jsonSuccess({ health });
  } catch (error) {
    return handleRouteError(error);
  }
}
