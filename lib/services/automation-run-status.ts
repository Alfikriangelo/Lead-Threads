import type {
  SearchHistoryRecord,
  SearchScheduleRun,
  SearchScheduleRunStatus,
} from "@/lib/domain";

export type RunAnalysisProgress =
  | "inline"
  | "pending"
  | "finished"
  | "finished_with_errors";

export type AutomationRunView = {
  status: SearchScheduleRunStatus;
  errorMessage: string | null;
  analysisProgress: RunAnalysisProgress;
  analysisNote: string | null;
  analysisResolved: boolean;
};

const PENDING_ANALYSIS_NOTES = [
  "Some leads will be saved automatically as analysis continues.",
  "Auto-reply continues automatically as more posts finish analyzing.",
  "Some analyses are still queued and will continue automatically in the background.",
] as const;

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
): AutomationRunView {
  if (!run.analysisPending) {
    return {
      status: run.status,
      errorMessage: run.errorMessage,
      analysisProgress: "inline",
      analysisNote: null,
      analysisResolved: false,
    };
  }

  if (!history || isActiveHistory(history)) {
    return {
      status: run.status,
      errorMessage: run.errorMessage,
      analysisProgress: "pending",
      analysisNote:
        "Background analysis in progress. Finishes automatically within a minute.",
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
      analysisResolved: true,
    };
  }

  return {
    status:
      run.status === "partial" && stripped === null ? "success" : run.status,
    errorMessage: stripped,
    analysisProgress: "finished",
    analysisNote: "Background analysis finished",
    analysisResolved: true,
  };
}
