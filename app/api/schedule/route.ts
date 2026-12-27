import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { defaultThreadsCommunityIds } from "@/lib/domain";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";
import { firstIssue, searchScheduleSchema } from "@/lib/validation";

export async function GET() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    const store = await getStore();
    const schedule = await store.getSearchSchedule(user.id);
    return jsonSuccess({ schedule });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PUT(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const parsed = searchScheduleSchema.safeParse(await readJsonBody(request));
    if (!parsed.success) {
      return jsonError("INVALID_SCHEDULE", firstIssue(parsed.error), 400);
    }
    if (
      parsed.data.communityIds.length > 0 &&
      !isThreadsHomeFeedOwner(user)
    ) {
      return jsonError(
        "SOURCE_NOT_AUTHORIZED",
        "Threads Communities are only available to the workspace owner.",
        403,
      );
    }
    enforceRateLimit(user.id, "schedule", { limit: 20, windowMs: 60_000 });

    const store = await getStore();
    const existing = await store.getSearchSchedule(user.id);
    const timestamp = new Date().toISOString();
    const communityIds =
      parsed.data.source === "ckelepel_threads" &&
      isThreadsHomeFeedOwner(user) &&
      parsed.data.communityIds.length === 0
        ? defaultThreadsCommunityIds()
        : parsed.data.communityIds;
    const saved = await store.saveSearchSchedule({
      userId: user.id,
      ...parsed.data,
      communityIds,
      lastRunAt: existing?.lastRunAt ?? null,
      lastRunStatus: existing?.lastRunStatus ?? null,
      lastRunError: existing?.lastRunError ?? null,
      lastFetchedCount: existing?.lastFetchedCount ?? 0,
      lastRepliedCount: existing?.lastRepliedCount ?? 0,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    });
    return jsonSuccess({ schedule: saved });
  } catch (error) {
    return handleRouteError(error);
  }
}
