import "server-only";
import type { SearchSchedule, SearchScheduleRunTrigger } from "@/lib/domain";
import {
  analysisMatchesScheduleGoal,
  effectiveGoalForSchedule,
} from "@/lib/ai/goal";
import type { DataStore, RecoverOrphanedAutomationJobsResult } from "@/lib/store/types";
import {
  createAutomationSendState,
  handleScheduledAnalysisItem,
  isInScheduleFreshnessWindow,
  loadScheduledAutomationSendState,
  type AutomationSendState,
} from "./automation-reply";
import {
  recordAutomationEventSafe,
  safeErrorText,
} from "./automation-observability";

export type RecoveredAutomationJobsSummary =
  RecoverOrphanedAutomationJobsResult & {
    analysisExecuted: number;
    analysisFailed: number;
  };

async function completeOrFailSafely(
  store: DataStore,
  userId: string,
  jobId: string,
  error?: string,
): Promise<void> {
  try {
    if (error) {
      await store.failAutomationJob(userId, jobId, { error });
    } else {
      await store.completeAutomationJob(userId, jobId);
    }
  } catch {
    // Best effort; recovery must never break the scheduler tick.
  }
}

/**
 * Requeues orphaned automation jobs and immediately executes recovered
 * analysis jobs so their leads/replies do not wait for another analysis pass.
 * The caller's deadline is respected; unprocessed analysis jobs stay pending.
 */
export async function recoverOrphanedAutomationJobsForUser(input: {
  store: DataStore;
  userId: string;
  now: () => Date;
  deadlineAt: number;
  trigger?: SearchScheduleRunTrigger;
  /** Shared run state so recovered sends respect the current reply cap. */
  state?: AutomationSendState;
}): Promise<RecoveredAutomationJobsSummary> {
  const { store, userId, now, deadlineAt } = input;
  const summary: RecoveredAutomationJobsSummary = {
    requeued: 0,
    deadLettered: 0,
    cleaned: 0,
    analysisJobs: [],
    analysisExecuted: 0,
    analysisFailed: 0,
  };
  if (now().getTime() >= deadlineAt) return summary;
  let recovered: RecoverOrphanedAutomationJobsResult;
  try {
    recovered = await store.recoverOrphanedAutomationJobs(userId, {
      nowIso: now().toISOString(),
    });
  } catch {
    return summary;
  }
  summary.requeued = recovered.requeued;
  summary.deadLettered = recovered.deadLettered;
  summary.cleaned = recovered.cleaned;
  summary.analysisJobs = recovered.analysisJobs;
  const recordRecoveryEvent = async () => {
    if (
      summary.requeued === 0 &&
      summary.deadLettered === 0 &&
      summary.cleaned === 0
    ) {
      return;
    }
    await recordAutomationEventSafe(store, userId, {
      kind: "automation_job_recovered",
      level: "info",
      message: `Recovered ${summary.requeued + summary.deadLettered + summary.cleaned} orphaned automation ${summary.requeued + summary.deadLettered + summary.cleaned === 1 ? "job" : "jobs"}.`,
      metadata: {
        requeued: summary.requeued,
        deadLettered: summary.deadLettered,
        cleaned: summary.cleaned,
        analysisJobs: summary.analysisJobs.length,
        analysisExecuted: summary.analysisExecuted,
        trigger: input.trigger ?? "hourly",
      },
    });
  };
  if (recovered.analysisJobs.length === 0) {
    await recordRecoveryEvent();
    return summary;
  }

  let schedule: SearchSchedule | null = null;
  try {
    schedule = await store.getSearchSchedule(userId);
  } catch {
    schedule = null;
  }
  if (!schedule) {
    for (const job of recovered.analysisJobs) {
      await completeOrFailSafely(store, userId, job.id);
    }
    await recordRecoveryEvent();
    return summary;
  }

  let state: AutomationSendState;
  if (input.state) {
    state = input.state;
  } else {
    try {
      state = await loadScheduledAutomationSendState({
        store,
        schedule,
        nowMs: now().getTime(),
      });
    } catch {
      state = createAutomationSendState(schedule.maxRepliesPerRun);
    }
  }

  for (const job of recovered.analysisJobs) {
    if (now().getTime() >= deadlineAt) break;
    const historyId =
      typeof job.payload.historyId === "string" ? job.payload.historyId : null;
    const postId =
      typeof job.payload.postId === "string" ? job.payload.postId : null;
    if (!historyId || !postId) {
      await completeOrFailSafely(store, userId, job.id);
      continue;
    }
    try {
      const history = await store.getSearchHistory(userId, historyId);
      if (!history) {
        await completeOrFailSafely(store, userId, job.id);
        continue;
      }
      const items = await store.getSearchHistoryResults(userId, historyId);
      const item = items.find((candidate) => candidate.post.id === postId);
      if (!item) {
        await completeOrFailSafely(store, userId, job.id);
        continue;
      }
      if (
        !item.analysis ||
        !item.analysis.isRelevant ||
        !isInScheduleFreshnessWindow(item.post.publishedAt, now()) ||
        !analysisMatchesScheduleGoal(
          item.analysis,
          effectiveGoalForSchedule(schedule),
        )
      ) {
        await completeOrFailSafely(store, userId, job.id);
        continue;
      }
      await handleScheduledAnalysisItem({
        store,
        userId,
        item,
        context: {
          history,
          schedule,
          trigger: input.trigger ?? "hourly",
          allowDisabledSchedule: true,
          now,
          deadlineAt,
          state,
        },
      });
      summary.analysisExecuted += 1;
    } catch (error) {
      summary.analysisFailed += 1;
      await completeOrFailSafely(
        store,
        userId,
        job.id,
        safeErrorText(error, "Could not execute recovered analysis job."),
      );
    }
  }
  await recordRecoveryEvent();
  return summary;
}
