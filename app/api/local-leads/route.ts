import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import {
  listCurrentLocalLeadsPageForUser,
  listLocalLeadsPageForUser,
} from "@/lib/services/local-leads";
import {
  firstIssue,
  localLeadCurrentResultsSchema,
  localLeadListQuerySchema,
} from "@/lib/validation";

function optionalParam(params: URLSearchParams, name: string): string | undefined {
  const value = params.get(name)?.trim();
  return value ? value : undefined;
}

export async function GET(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const params = new URL(request.url).searchParams;
    const base = {
      page: optionalParam(params, "page"),
      limit: optionalParam(params, "limit"),
      status: optionalParam(params, "status"),
      contact: optionalParam(params, "contact"),
      q: optionalParam(params, "q"),
      sort: optionalParam(params, "sort"),
    };
    const placeIdsRaw = params.get("placeIds");
    if (placeIdsRaw !== null) {
      const parsed = localLeadCurrentResultsSchema.safeParse({
        ...base,
        placeIds: placeIdsRaw
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
      });
      if (!parsed.success) {
        return jsonError("INVALID_REQUEST", firstIssue(parsed.error), 400);
      }
      const { placeIds, ...query } = parsed.data;
      const result = await listCurrentLocalLeadsPageForUser(
        user.id,
        placeIds,
        localLeadListQuerySchema.parse(query),
      );
      return jsonSuccess(result);
    }
    const parsed = localLeadListQuerySchema.safeParse(base);
    if (!parsed.success) {
      return jsonError("INVALID_REQUEST", firstIssue(parsed.error), 400);
    }
    const result = await listLocalLeadsPageForUser(user.id, parsed.data);
    return jsonSuccess(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
