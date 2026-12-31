import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { generateLocalLeadOutreach } from "@/lib/ai";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getLocalLeadForUser } from "@/lib/services/local-leads";
import {
  firstIssue,
  localLeadOutreachRequestSchema,
} from "@/lib/validation";

export const maxDuration = 30;

/**
 * Generates a tailored WhatsApp outreach message from the stored Google Maps
 * business data for one local lead. Lives outside `/api` because deployment
 * rewrites `/api/*` to the backend engine.
 */
export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const parsed = localLeadOutreachRequestSchema.safeParse(
      await readJsonBody(request),
    );
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    enforceRateLimit(user.id, "local-lead-outreach", {
      limit: 30,
      windowMs: 60_000,
    });
    const lead = await getLocalLeadForUser(user.id, parsed.data.leadId);
    const result = await generateLocalLeadOutreach(lead);
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
