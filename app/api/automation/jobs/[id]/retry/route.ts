import {
  handleRouteError,
  jsonError,
  jsonSuccess,
  unauthorizedResponse,
} from "@/lib/api";
import { isRetryableAutomationJob } from "@/lib/automation-jobs";
import { getSessionUser } from "@/lib/auth";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getStore } from "@/lib/store";

type RouteContext = { params: Promise<{ id: string }> };

/** Requeues a dead-lettered or stuck analysis/discovery job for bounded retry. */
export async function POST(_request: Request, context: RouteContext) {
  try {
    const user = await getSessionUser();
    if (!user) return unauthorizedResponse();
    enforceRateLimit(user.id, "automation-job-retry", {
      limit: 20,
      windowMs: 60_000,
    });
    const { id } = await context.params;
    const store = await getStore();
    const jobs = await store.listAutomationJobs(user.id, { limit: 200 });
    const job = jobs.find((item) => item.id === id);
    if (!job) {
      return jsonError("NOT_FOUND", "Automation job not found.", 404);
    }
    if (!isRetryableAutomationJob(job)) {
      return jsonError(
        "JOB_NOT_RETRYABLE",
        "Only dead-lettered or stuck analysis/discovery jobs can be retried.",
        409,
      );
    }
    const retried = await store.retryAutomationJob(user.id, id);
    if (!retried) {
      return jsonError("NOT_FOUND", "Automation job not found.", 404);
    }
    return jsonSuccess({ job: retried });
  } catch (error) {
    return handleRouteError(error);
  }
}
