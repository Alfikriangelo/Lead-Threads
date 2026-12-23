import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { listDataSourcesForUser } from "@/lib/services/data-sources";

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const items = await listDataSourcesForUser(user.id);
    return jsonSuccess({ items });
  } catch (error) {
    return handleRouteError(error);
  }
}
