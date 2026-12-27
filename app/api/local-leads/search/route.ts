import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { searchLocalBusinessLeadsForUser } from "@/lib/services/local-leads";
import { firstIssue, localLeadSearchSchema } from "@/lib/validation";

export const maxDuration = 30;

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const parsed = localLeadSearchSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError(
        "INVALID_SEARCH_REQUEST",
        firstIssue(parsed.error),
        400,
      );
    }

    enforceRateLimit(user.id, "local-leads-search", {
      limit: 10,
      windowMs: 60_000,
    });
    const result = await searchLocalBusinessLeadsForUser(user.id, parsed.data);
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
