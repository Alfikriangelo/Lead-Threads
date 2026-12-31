import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { runSearchSchedule } from "@/lib/services/scheduler";
import { getStore } from "@/lib/store";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Runs the signed-in user's saved scheduled automation once, immediately. */
export async function POST() {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();

    const store = await getStore();
    const schedule = await store.getSearchSchedule(user.id);
    if (!schedule) {
      return jsonError(
        "SCHEDULE_NOT_CONFIGURED",
        "Set up scheduled automation in Settings first.",
        404,
      );
    }
    enforceRateLimit(user.id, "schedule-run", { limit: 3, windowMs: 60_000 });

    const result = await runSearchSchedule(schedule, {
      store,
      trigger: "manual",
    });
    return jsonSuccess({ result });
  } catch (error) {
    return handleRouteError(error);
  }
}
