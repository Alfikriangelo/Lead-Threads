import {
  handleRouteError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { listLocalLeadsForUser } from "@/lib/services/local-leads";

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const items = await listLocalLeadsForUser(user.id);
    return jsonSuccess({ items });
  } catch (error) {
    return handleRouteError(error);
  }
}
