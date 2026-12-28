import "server-only";
import type {
  SearchHistoryRecord,
  SearchScheduleRun,
} from "@/lib/domain";
import type { DataStore } from "@/lib/store/types";
import { presentAutomationRun } from "./automation-run-status";

/** Recent runs scanned for pending-analysis reconciliation on each queue tick. */
const RECENT_RUN_RECONCILE_LIMIT = 25;

/**
 * Keeps `search_schedules.last_run_status/last_run_error` aligned with the
 * latest run row without clobbering a newer run recorded in the meantime.
 */
async function reconcileScheduleSummary(input: {
  store: DataStore;
  userId: string;
  run: SearchScheduleRun;
  history: SearchHistoryRecord;
  repliedCount: number;
}): Promise<void> {
  const { store, userId, run, history, repliedCount } = input;
  const schedule = await store.getSearchSchedule(userId);
  if (!schedule) return;
  const lastRunMs = schedule.lastRunAt
    ? Date.parse(schedule.lastRunAt)
    : Number.NaN;
  const runMs = Date.parse(run.finishedAt);
  // Never overwrite a newer run summary with an older reconciled run.
  if (Number.isFinite(lastRunMs) && Number.isFinite(runMs) && lastRunMs > runMs) {
    return;
  }
  const view = presentAutomationRun(run, history);
  const nextReplied = Math.max(schedule.lastRepliedCount, repliedCount);
  const sameTimestamp = schedule.lastRunAt === run.finishedAt;
  if (
    schedule.lastRunStatus === view.status &&
    schedule.lastRunError === view.errorMessage &&
    schedule.lastRepliedCount === nextReplied &&
    sameTimestamp
  ) {
    return;
  }
  await store.updateSearchScheduleRun(userId, {
    lastRunAt:
      sameTimestamp && schedule.lastRunAt
        ? schedule.lastRunAt
        : run.finishedAt,
    lastRunStatus: view.status,
    lastRunError: view.errorMessage,
    lastFetchedCount: schedule.lastFetchedCount,
    lastRepliedCount: nextReplied,
  });
}

/**
 * Recomputes the saved-lead and auto-sent counts of schedule runs linked to
 * one search history. Background analysis and reply retries happen after the
 * schedule run row is first written, so the stored counts must be reconciled
 * once their outcomes exist. Resolved runs are also adapted to the same
 * status/message the Automation page would derive from the live history, and
 * the schedule's latest-run summary is aligned with that view.
 */
export async function reconcileScheduleRunsForHistory(input: {
  store: DataStore;
  userId: string;
  history: SearchHistoryRecord;
  /** Also refresh completed runs when a later reply retry sends a reply. */
  includeResolved?: boolean;
}): Promise<void> {
  const { store, userId, history } = input;
  try {
    const runs = await store.listSearchScheduleRuns(
      userId,
      RECENT_RUN_RECONCILE_LIMIT,
      0,
    );
    const linked = runs.filter(
      (run) =>
        run.searchHistoryId === history.id &&
        (run.analysisPending || input.includeResolved === true),
    );
    const latestForHistory = runs.find(
      (run) => run.searchHistoryId === history.id,
    );
    if (linked.length === 0 && !latestForHistory) return;

    const counts = await store.countSearchHistoryAutomationOutcomes(
      userId,
      history.id,
    );
    for (const run of linked) {
      const view = presentAutomationRun(run, history);
      // Never lower counts already attributed inline (for example when the
      // run also saved leads from an older backlog history).
      const nextLeads = Math.max(run.leadsSavedCount, counts.leadsSavedCount);
      const nextReplied = Math.max(run.repliedCount, counts.repliedCount);
      const resolved = run.analysisPending && view.analysisResolved;
      if (
        nextLeads === run.leadsSavedCount &&
        nextReplied === run.repliedCount &&
        !resolved
      ) {
        continue;
      }
      await store.updateSearchScheduleRunRecord(userId, run.id, {
        leadsSavedCount: nextLeads,
        repliedCount: nextReplied,
        ...(resolved
          ? {
              status: view.status,
              errorMessage: view.errorMessage,
              analysisPending: false,
            }
          : {}),
      });
    }
    if (latestForHistory) {
      await reconcileScheduleSummary({
        store,
        userId,
        run: latestForHistory,
        history,
        repliedCount: Math.max(
          latestForHistory.repliedCount,
          counts.repliedCount,
        ),
      });
    }
  } catch {
    // Best-effort: reconciliation must never block analysis or reply delivery.
  }
}

/**
 * Reconciles recent runs that still carry `analysisPending`, including runs
 * whose history was already completed before reconciliation existed. Also
 * refreshes the latest run's summary so legacy stale `search_schedules`
 * statuses are healed even after their run row was already resolved.
 */
export async function reconcilePendingScheduleRunsForUser(input: {
  store: DataStore;
  userId: string;
  limit?: number;
}): Promise<void> {
  const { store, userId } = input;
  try {
    const runs = await store.listSearchScheduleRuns(
      userId,
      input.limit ?? RECENT_RUN_RECONCILE_LIMIT,
      0,
    );
    const historyIds = [
      ...new Set(
        [
          ...runs
            .filter((run) => run.analysisPending && run.searchHistoryId)
            .map((run) => run.searchHistoryId as string),
          ...(runs[0]?.searchHistoryId ? [runs[0].searchHistoryId] : []),
        ],
      ),
    ];
    for (const historyId of historyIds) {
      let history: SearchHistoryRecord | null = null;
      try {
        history = await store.getSearchHistory(userId, historyId);
      } catch {
        history = null;
      }
      if (!history) continue;
      await reconcileScheduleRunsForHistory({ store, userId, history });
    }
  } catch {
    // Best-effort: run history reconciliation must not break the queue tick.
  }
}