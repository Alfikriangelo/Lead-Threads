import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { disconnectDataSourceForUser } from "@/lib/services/data-sources";

/** Backwards-compatible alias for the Threads disconnect endpoint. */
export async function POST() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const result = await disconnectDataSourceForUser(user.id, "threads");
    return jsonSuccess({
      ok: true,
      source: result.source,
      disconnected: result.disconnected,
      revoked: result.revoked,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
