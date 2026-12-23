import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { listLeadsForUser, saveLeadForUser } from "@/lib/services/leads";
import {
  firstIssue,
  leadListQuerySchema,
  saveLeadSchema,
} from "@/lib/validation";

export async function GET(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const url = new URL(request.url);
    const param = (name: string): string | undefined => {
      const value = url.searchParams.get(name);
      const trimmed = value?.trim();
      return trimmed ? trimmed : undefined;
    };
    const parsed = leadListQuerySchema.safeParse({
      q: param("q"),
      status: param("status"),
      priority: param("priority"),
      category: param("category"),
      source: param("source"),
      page: param("page"),
      limit: param("limit"),
    });
    if (!parsed.success) {
      return jsonError("INVALID_REQUEST", firstIssue(parsed.error), 400);
    }
    const result = await listLeadsForUser(user.id, parsed.data);
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const parsed = saveLeadSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("VALIDATION_ERROR", firstIssue(parsed.error), 400);
    }

    const lead = await saveLeadForUser(
      user.id,
      parsed.data.postId,
      parsed.data.analysisId,
    );
    return jsonSuccess({ lead }, 201);
  } catch (error) {
    return handleRouteError(error);
  }
}
