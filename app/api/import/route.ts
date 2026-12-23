import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { importManualLead } from "@/lib/services/leads";
import { firstIssue, importSchema } from "@/lib/validation";

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const parsed = importSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    enforceRateLimit(user.id, "import", { limit: 20, windowMs: 60_000 });
    const result = await importManualLead(user.id, parsed.data);
    return jsonSuccess(result, 201);
  } catch (error) {
    return handleRouteError(error);
  }
}
