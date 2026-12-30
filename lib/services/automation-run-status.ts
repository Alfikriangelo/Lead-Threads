import type {
  SearchHistoryRecord,
  SearchResultItem,
  SearchScheduleRun,
  SearchScheduleRunStatus,
} from "@/lib/domain";

export type RunAnalysisProgress =
  | "inline"
  | "pending"
  | "finished"
  | "finished_with_errors";

export type AnalysisProgressSnapshot = {
  completed: number;
  total: number;
};

export type AutomationRunView = {
  status: SearchScheduleRunStatus;
  errorMessage: string | null;
  analysisProgress: RunAnalysisProgress;
  analysisNote: string | null;
  analysisProgressText: string | null;
  analysisEtaText: string | null;
  analysisResolved: boolean;
};

export const ANALYSIS_DEFERRED_NOTE =
  "Background analysis continues automatically for queued posts.";

export const PENDING_ANALYSIS_NOTES = [
  "Some leads will be saved automatically as analysis continues.",
  "Auto-reply continues automatically as more posts finish analyzing.",
  "Some analyses are still queued and will continue automatically in the background.",
  ANALYSIS_DEFERRED_NOTE,
] as const;

/** Counts terminal analyses for the real `completed/total` run progress. */
export function summarizeAnalysisProgress(
  items: ReadonlyArray<
    Pick<SearchResultItem, "analysis" | "analysisStatus">
  >,
): AnalysisProgressSnapshot {
  const total = items.length;
  const completed = items.filter(
    (item) =>
      Boolean(item.analysis) || item.analysisStatus === "completed",
  ).length;
  return { completed, total };
}

function formatProgressText(
  progress: AnalysisProgressSnapshot | null | undefined,
): string | null {
  if (!progress || progress.total <= 0) return null;
  return `${progress.completed}/${progress.total} analyzed`;
}

/**
 * Approximate wall-clock wait for queued analyses based on the AI request
 * pacing. Local prefiltered posts finish faster, so this is a conservative
 * upper bound used for backlog ETA metadata and UI hints.
 */
export function estimateAnalysisBacklogEtaMs(
  remaining: number,
  pacing: { requestsPerMin?: number; minIntervalMs?: number } = {},
): number | null {
  const count = Math.max(0, Math.ceil(remaining));
  if (count === 0) return null;
  const requestsPerMin = Math.max(1, pacing.requestsPerMin ?? 10);
  const minIntervalMs = Math.max(0, pacing.minIntervalMs ?? 6_000);
  const perItemMs = Math.max(minIntervalMs, Math.ceil(60_000 / requestsPerMin));
  return count * perItemMs;
}

export function formatBacklogEta(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  if (ms <= 0) return null;
  if (ms < 60_000) return "<1m";
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
}

function isActiveHistory(
  history: Pick<SearchHistoryRecord, "status">,
): boolean {
  return history.status === "queued" || history.status === "running";
}

function stripPendingAnalysisNotes(message: string | null): string | null {
  if (!message) return null;
  let cleaned = message;
  for (const note of PENDING_ANALYSIS_NOTES) {
    cleaned = cleaned.split(note).join(" ");
  }
  const normalized = cleaned.replace(/\s+/g, " ").trim();
  return normalized || null;
}

function combineMessages(...messages: Array<string | null | undefined>) {
  const unique = [...new Set(messages.map((item) => item?.trim()).filter(Boolean))];
  return unique.length > 0 ? unique.join(" ") : null;
}

/**
 * Resolves the static analysis-pending snapshot recorded when a run ended
 * against the live search history. Once the minute queue worker finishes the
 * linked history, the run can show completion instead of a stale warning.
 */
export function presentAutomationRun(
  run: Pick<SearchScheduleRun, "status" | "analysisPending" | "errorMessage">,
  history:
    | Pick<SearchHistoryRecord, "status" | "errorMessage" | "completedAt">
    | null
    | undefined,
  progress?: AnalysisProgressSnapshot | null,
): AutomationRunView {
  const analysisProgressText = formatProgressText(progress);
  const remaining = progress
    ? Math.max(0, progress.total - progress.completed)
    : 0;
  const analysisEtaText =
    run.analysisPending && remaining > 0
      ? formatBacklogEta(estimateAnalysisBacklogEtaMs(remaining))
      : null;
  if (!run.analysisPending) {
    return {
      status: run.status,
      errorMessage: run.errorMessage,
      analysisProgress: "inline",
      analysisNote: null,
      analysisProgressText,
      analysisEtaText: null,
      analysisResolved: false,
    };
  }

  if (!history || isActiveHistory(history)) {
    return {
      status: run.status,
      errorMessage: run.errorMessage,
      analysisProgress: "pending",
      analysisNote:
        "Background analysis in progress. Continues automatically in the background.",
      analysisProgressText,
      analysisEtaText,
      analysisResolved: false,
    };
  }

  const stripped = stripPendingAnalysisNotes(run.errorMessage);
  if (
    history.status === "partial" ||
    history.status === "failed" ||
    history.status === "rate_limited"
  ) {
    return {
      status: "partial",
      errorMessage: combineMessages(
        stripped,
        history.errorMessage ??
          "Background analysis finished with failed posts. Review the search results to retry them.",
      ),
      analysisProgress: "finished_with_errors",
      analysisNote: "Background analysis finished with warnings",
      analysisProgressText,
      analysisEtaText: null,
      analysisResolved: true,
    };
  }

  return {
    status:
      run.status === "partial" && stripped === null ? "success" : run.status,
    errorMessage: stripped,
    analysisProgress: "finished",
    analysisNote: "Background analysis finished",
    analysisProgressText,
    analysisEtaText: null,
    analysisResolved: true,
  };
}
