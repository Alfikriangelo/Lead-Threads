import "server-only";
import type { SearchHistoryRecord } from "@/lib/domain";
import type { DataStore } from "@/lib/store/types";
import { presentAutomationRun } from "./automation-run-status";

/** Recent runs scanned for pending-analysis reconciliation on each queue tick. */
const RECENT_RUN_RECONCILE_LIMIT = 25;

/**
 * Recomputes the saved-lead and auto-sent counts of schedule runs linked to
 * one search history. Background analysis and reply retries happen after the
 * schedule run row is first written, so the stored counts must be reconciled
 * once their outcomes exist. Resolved runs are also adapted to the same
 * status/message the Automation page would derive from the live history.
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
    if (linked.length === 0) return;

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
  } catch {
    // Best-effort: reconciliation must never block analysis or reply delivery.
  }
}

/**
 * Reconciles recent runs that still carry `analysisPending`, including runs
 * whose history was already completed before reconciliation existed.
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
        runs
          .filter((run) => run.analysisPending && run.searchHistoryId)
          .map((run) => run.searchHistoryId as string),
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
