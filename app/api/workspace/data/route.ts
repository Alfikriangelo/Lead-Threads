import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { disconnectDataSourceForUser } from "@/lib/services/data-sources";
import { getStore } from "@/lib/store";

/**
 * Deletes all workspace data for the signed-in user: leads, local business
 * leads, analyses, posts, search history, reply drafts, and connected accounts.
 * The login itself is kept; account deletion is handled through the privacy
 * contact.
 */
export async function DELETE() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    // Best-effort revoke and remove of the Threads connection before clearing.
    try {
      await disconnectDataSourceForUser(user.id, "threads");
    } catch {
      // Local workspace deletion proceeds regardless.
    }

    const store = await getStore();
    await store.deleteWorkspaceData(user.id);
    return jsonSuccess({ deleted: true });
  } catch (error) {
    return handleRouteError(error);
  }
}
