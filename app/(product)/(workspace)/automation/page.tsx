import type { Metadata } from "next";
import Link from "next/link";
import {
  PriorityBadge,
  ScheduleRunStatusBadge,
  StatusBadge,
} from "@/components/app/Badges";
import AutomationJobRetryButton from "@/components/app/AutomationJobRetryButton";
import RunScheduleButton from "@/components/app/RunScheduleButton";
import {
  isRetryableAutomationJob,
  prioritizeAutomationJobsForDisplay,
} from "@/lib/automation-jobs";
import {
  IconAlert,
  IconArrowRight,
  IconBolt,
  IconCheck,
  IconClock,
  IconExternal,
  IconRefresh,
  IconSend,
  IconShield,
  IconThumbUp,
} from "@/components/app/icons";
import {
  alertSuccessClass,
  alertWarningClass,
  badgeBase,
  buttonPrimary,
  buttonSecondary,
  buttonSmall,
  cardClass,
  cardPad,
  emptyStateClass,
  eyebrowClass,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import {
  DATA_SOURCE_LABELS,
  REPLY_SEND_SOURCE_LABELS,
  normalizeSearchSource,
  type AutomationEventLevel,
  type AutomationJobStatus,
  type AutomationJobType,
  type AutomationSentReply,
  type SearchHistoryRecord,
  type SearchSchedule,
  type SearchScheduleRun,
} from "@/lib/domain";
import {
  presentAutomationRun,
  summarizeAnalysisProgress,
  type AnalysisProgressSnapshot,
  type AutomationRunView,
} from "@/lib/services/automation-run-status";
import { getWorkspaceHealthForUser } from "@/lib/services/health";
import { computeReplyQualityMetrics } from "@/lib/services/reply-quality";
import { formatDateTime, truncate } from "@/lib/format";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Automation",
  description:
    "Monitor hourly automation status, results, and complete run history.",
};

type AutomationPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const pillEnabled = `${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`;
const pillPaused = `${badgeBase} border-line bg-paper text-muted`;

const JOB_TYPE_LABELS: Record<AutomationJobType, string> = {
  discovery: "Discovery",
  analysis: "Analysis",
  reply: "Auto-reply",
};

const JOB_STATUS_LABELS: Record<AutomationJobStatus, string> = {
  pending: "Pending",
  running: "Running",
  completed: "Completed",
  dead_letter: "Dead letter",
};

function jobStatusPill(status: AutomationJobStatus): string {
  if (status === "completed") {
    return `${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`;
  }
  if (status === "dead_letter") {
    return `${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`;
  }
  if (status === "running") {
    return `${badgeBase} border-accent-line bg-accent-soft text-accent-dark`;
  }
  return `${badgeBase} border-line bg-paper text-muted`;
}

function healthStatusPill(status: "ok" | "warning" | "error"): string {
  if (status === "ok") {
    return `${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`;
  }
  if (status === "warning") {
    return `${badgeBase} border-[#f3e3b5] bg-warning-soft text-warning`;
  }
  return `${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`;
}

function formatCooldown(ms: number): string {
  if (ms <= 0) return "ready";
  const seconds = Math.ceil(ms / 1_000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

type SentTriggerFilter = "all" | "hourly" | "manual";
type EventLevelFilter = "all" | AutomationEventLevel;

const EVENT_KIND_FILTERS = [
  { value: "all", label: "All events" },
  { value: "scheduled_search_run", label: "Scheduled runs" },
  {
    value: "scheduled_analysis_completed",
    label: "Background analysis completed",
  },
  { value: "auto_reply_sent", label: "Auto-reply sent" },
  { value: "auto_reply_error", label: "Auto-reply errors" },
  { value: "auto_reply_global_error", label: "Auto-reply halted" },
  { value: "auto_reply_blocked", label: "Auto-reply blocked" },
  { value: "auto_reply_claim_error", label: "Auto-reply claim errors" },
  { value: "auto_reply_already_commented", label: "Already commented" },
  { value: "scheduled_lead_save_failed", label: "Lead save failed" },
  { value: "automation_job_recovered", label: "Job recovery" },
] as const;

type EventKindFilter = (typeof EVENT_KIND_FILTERS)[number]["value"];

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^\d+$/.test(raw)) return 1;
  return Math.min(10_000, Math.max(1, Number(raw)));
}

function parseSentTrigger(
  value: string | string[] | undefined,
): SentTriggerFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === "hourly" || raw === "manual" ? raw : "all";
}

function parseEventLevel(
  value: string | string[] | undefined,
): EventLevelFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === "info" || raw === "warning" || raw === "error") return raw;
  return "all";
}

function parseEventKind(
  value: string | string[] | undefined,
): EventKindFilter {
  const raw = Array.isArray(value) ? value[0] : value;
  return EVENT_KIND_FILTERS.some((option) => option.value === raw)
    ? (raw as EventKindFilter)
    : "all";
}

type AutomationHrefInput = {
  page?: number;
  sentTrigger?: SentTriggerFilter;
  sentPage?: number;
  alertPage?: number;
  eventPage?: number;
  eventLevel?: EventLevelFilter;
  eventKind?: EventKindFilter;
  jobPage?: number;
};

function automationHref(input: AutomationHrefInput): string {
  const params = new URLSearchParams();
  if (input.page && input.page > 1) params.set("page", String(input.page));
  if (input.sentTrigger && input.sentTrigger !== "all") {
    params.set("sentTrigger", input.sentTrigger);
  }
  if (input.sentPage && input.sentPage > 1) {
    params.set("sentPage", String(input.sentPage));
  }
  if (input.alertPage && input.alertPage > 1) {
    params.set("alertPage", String(input.alertPage));
  }
  if (input.eventPage && input.eventPage > 1) {
    params.set("eventPage", String(input.eventPage));
  }
  if (input.eventLevel && input.eventLevel !== "all") {
    params.set("eventLevel", input.eventLevel);
  }
  if (input.eventKind && input.eventKind !== "all") {
    params.set("eventKind", input.eventKind);
  }
  if (input.jobPage && input.jobPage > 1) {
    params.set("jobPage", String(input.jobPage));
  }
  const query = params.toString();
  return query ? `/automation?${query}` : "/automation";
}

const ALERTS_PER_PAGE = 10;
const EVENTS_PER_PAGE = 20;
const JOBS_PER_PAGE = 10;
const SENT_PER_PAGE = 10;
const RUNS_PER_PAGE = 20;

function SentPostInsight({ insight }: { insight: AutomationSentReply }) {
  const authorLabel = insight.post.authorIdentifier
    ? `@${insight.post.authorIdentifier}`
    : "Unknown author";
  const sentLabel = REPLY_SEND_SOURCE_LABELS[insight.sendSource];
  const hourly = insight.sendSource === "hourly_automation";

  return (
    <tr className="align-top">
      <td className="px-4 py-4 align-top">
        <div className="min-w-0 max-w-[420px] space-y-2.5 xl:min-w-[220px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="break-words text-sm font-semibold text-ink">
              {authorLabel}
            </span>
            <span
              className={`${badgeBase} ${
                hourly
                  ? "border-accent-line bg-accent-soft text-accent-dark"
                  : "border-line bg-paper text-body"
              }`}
            >
              {sentLabel}
            </span>
            <PriorityBadge priority={insight.analysis.priority} />
            <StatusBadge status={insight.leadStatus} />
          </div>
          <p className="whitespace-pre-line break-words text-[0.8125rem] leading-relaxed text-ink">
            {truncate(insight.post.content, 320)}
          </p>
          <p className="text-xs leading-relaxed text-muted">
            {insight.analysis.classification}
            {insight.post.publishedAt
              ? ` · Published ${formatDateTime(insight.post.publishedAt)}`
              : ""}
          </p>
        </div>
      </td>
      <td className="px-4 py-4 align-top">
        <div className="min-w-0 max-w-[420px] space-y-2 xl:min-w-[220px]">
          <p className="whitespace-pre-line break-words rounded-[14px] border border-accent-line bg-accent-soft/60 p-3.5 text-[0.8125rem] leading-relaxed text-ink">
            {insight.replyContent}
          </p>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
            <span>
              Sent{" "}
              <time dateTime={insight.sentAt}>
                {formatDateTime(insight.sentAt)}
              </time>
            </span>
            <span aria-hidden="true">·</span>
            <span>Lead score {insight.analysis.score}/100</span>
            {insight.remoteReplyId ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="break-all">
                  Threads reply ID {insight.remoteReplyId}
                </span>
              </>
            ) : null}
          </p>
        </div>
      </td>
      <td className="px-4 py-4 align-top">
        <div className="flex min-w-[110px] flex-col gap-2">
          <Link
            href={`/leads/${insight.leadId}`}
            className={`${buttonSmall} h-10 px-3 text-xs xl:h-8`}
            aria-label={`Open lead from ${authorLabel} sent ${formatDateTime(insight.sentAt)}`}
          >
            Open lead
            <IconArrowRight className="h-3.5 w-3.5" />
          </Link>
          {insight.post.permalink ? (
            <a
              href={insight.post.permalink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium text-body underline-offset-4 hover:text-accent hover:underline xl:min-h-8"
            >
              Open post
              <IconExternal className="h-3.5 w-3.5" />
            </a>
          ) : null}
        </div>
      </td>
    </tr>
  );
}

function SentPostCard({ insight }: { insight: AutomationSentReply }) {
  const authorLabel = insight.post.authorIdentifier
    ? `@${insight.post.authorIdentifier}`
    : "Unknown author";
  const sentLabel = REPLY_SEND_SOURCE_LABELS[insight.sendSource];
  const hourly = insight.sendSource === "hourly_automation";

  return (
    <li className="min-w-0 rounded-card border border-line bg-surface p-4 shadow-card">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-words text-sm font-semibold text-ink">
          {authorLabel}
        </span>
        <span
          className={`${badgeBase} ${
            hourly
              ? "border-accent-line bg-accent-soft text-accent-dark"
              : "border-line bg-paper text-body"
          }`}
        >
          {sentLabel}
        </span>
        <PriorityBadge priority={insight.analysis.priority} />
        <StatusBadge status={insight.leadStatus} />
      </div>
      <p className="mt-2 whitespace-pre-line break-words text-[0.8125rem] leading-relaxed text-ink">
        {truncate(insight.post.content, 320)}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        {insight.analysis.classification}
        {insight.post.publishedAt
          ? ` · Published ${formatDateTime(insight.post.publishedAt)}`
          : ""}
      </p>
      <p className="mt-3 whitespace-pre-line break-words rounded-[14px] border border-accent-line bg-accent-soft/60 p-3.5 text-[0.8125rem] leading-relaxed text-ink">
        {insight.replyContent}
      </p>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
        <span>
          Sent{" "}
          <time dateTime={insight.sentAt}>
            {formatDateTime(insight.sentAt)}
          </time>
        </span>
        <span aria-hidden="true">·</span>
        <span>Lead score {insight.analysis.score}/100</span>
        {insight.remoteReplyId ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="break-all">Threads reply ID {insight.remoteReplyId}</span>
          </>
        ) : null}
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Link
          href={`/leads/${insight.leadId}`}
          className={`${buttonSmall} min-h-11 justify-center px-3 text-xs`}
          aria-label={`Open lead from ${authorLabel} sent ${formatDateTime(insight.sentAt)}`}
        >
          Open lead
          <IconArrowRight className="h-3.5 w-3.5" />
        </Link>
        {insight.post.permalink ? (
          <a
            href={insight.post.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-line bg-surface px-3 text-xs font-medium text-body underline-offset-4 hover:text-accent hover:underline"
          >
            Open post
            <IconExternal className="h-3.5 w-3.5" />
          </a>
        ) : null}
      </div>
    </li>
  );
}

function scheduleLabel(
  schedule: Pick<SearchSchedule, "goal" | "keywords">,
): string {
  return schedule.goal.trim() || schedule.keywords.join(", ") || "Saved search";
}

/** pg_cron runs the hourly sweep at minute 7 of every UTC hour. */
const HOURLY_SCHEDULE_UTC_MINUTE = 7;

function nextScheduledRun(now: Date): Date {
  const next = new Date(now);
  next.setUTCSeconds(0, 0);
  next.setUTCMinutes(HOURLY_SCHEDULE_UTC_MINUTE);
  if (next.getTime() <= now.getTime()) {
    next.setUTCHours(next.getUTCHours() + 1);
  }
  return next;
}

function formatDuration(startedAt: string, finishedAt: string): string {
  const started = Date.parse(startedAt);
  const finished = Date.parse(finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished)) return "-";
  const ms = Math.max(0, finished - started);
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return `${minutes}m ${seconds}s`;
}

function RunMetrics({
  run,
  view,
}: {
  run: SearchScheduleRun;
  view: AutomationRunView;
}) {
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-body">
      <span>{run.fetchedCount} fetched</span>
      <span aria-hidden="true" className="text-muted">
        ·
      </span>
      <span>{run.leadsSavedCount} leads saved</span>
      <span aria-hidden="true" className="text-muted">
        ·
      </span>
      <span>{run.repliedCount} auto-sent</span>
      {view.analysisProgressText ? (
        <>
          <span aria-hidden="true" className="text-muted">
            ·
          </span>
          <span>{view.analysisProgressText}</span>
        </>
      ) : null}
      {view.analysisEtaText ? (
        <>
          <span aria-hidden="true" className="text-muted">
            ·
          </span>
          <span>~{view.analysisEtaText} left</span>
        </>
      ) : null}
      {view.analysisNote ? (
        <>
          <span aria-hidden="true" className="text-muted">
            ·
          </span>
          <span
            className={
              view.analysisProgress === "finished"
                ? "text-positive"
                : "text-warning"
            }
          >
            {view.analysisNote}
          </span>
        </>
      ) : null}
    </p>
  );
}

export default async function AutomationPage({
  searchParams,
}: AutomationPageProps) {
  const user = await requireUser();
  const store = await getStore();
  const params = await searchParams;
  const page = parsePage(params.page);
  const limit = RUNS_PER_PAGE;
  const offset = (page - 1) * limit;
  const sentPage = parsePage(params.sentPage);
  const sentTrigger = parseSentTrigger(params.sentTrigger);
  const alertPage = parsePage(params.alertPage);
  const eventPage = parsePage(params.eventPage);
  const eventLevel = parseEventLevel(params.eventLevel);
  const eventKind = parseEventKind(params.eventKind);
  const eventFilterOptions = {
    ...(eventLevel !== "all" ? { level: eventLevel } : {}),
    ...(eventKind !== "all" ? { kind: eventKind } : {}),
  };
  const sentLimit = SENT_PER_PAGE;
  const sentOffset = (sentPage - 1) * sentLimit;
  const alertOffset = (alertPage - 1) * ALERTS_PER_PAGE;
  const eventOffset = (eventPage - 1) * EVENTS_PER_PAGE;
  const jobPage = parsePage(params.jobPage);
  const jobOffset = (jobPage - 1) * JOBS_PER_PAGE;
  const now = new Date();

  const [
    schedule,
    runs,
    latestRuns,
    totalRuns,
    sentReplies,
    sentTotal,
    hourlySentTotal,
    manualSentTotal,
    workspaceHealth,
    automationEvents,
    filteredEventTotal,
    activeAlerts,
    activeAlertCount,
    automationJobs,
    jobsTotal,
    pendingJobs,
    runningJobs,
    deadLetterJobs,
    replyOutcomes,
    replyOutcomeCount,
    recentHistories,
  ] = await Promise.all([
    store.getSearchSchedule(user.id),
    store.listSearchScheduleRuns(user.id, limit, offset).catch(() => []),
    store.listSearchScheduleRuns(user.id, 1, 0).catch(() => []),
    store.countSearchScheduleRuns(user.id).catch(() => 0),
    store
      .listAutomationSentReplies(user.id, {
        trigger: sentTrigger,
        limit: sentLimit,
        offset: sentOffset,
      })
      .catch(() => []),
    store.countAutomationSentReplies(user.id, sentTrigger).catch(() => 0),
    store.countAutomationSentReplies(user.id, "hourly").catch(() => 0),
    store.countAutomationSentReplies(user.id, "manual").catch(() => 0),
    getWorkspaceHealthForUser(user.id, { store }).catch(() => null),
    store
      .listAutomationEvents(user.id, {
        limit: EVENTS_PER_PAGE,
        offset: eventOffset,
        ...eventFilterOptions,
      })
      .catch(() => []),
    store
      .countAutomationEvents(user.id, eventFilterOptions)
      .catch(() => 0),
    store
      .listAutomationAlerts(user.id, {
        limit: ALERTS_PER_PAGE,
        offset: alertOffset,
      })
      .catch(() => []),
    store.countAutomationAlerts
      ? store.countAutomationAlerts(user.id).catch(() => 0)
      : Promise.resolve(0),
    store
      .listAutomationJobs(user.id, {
        limit: JOBS_PER_PAGE,
        offset: jobOffset,
      })
      .catch(() => []),
    store.countAutomationJobs(user.id).catch(() => 0),
    store.countAutomationJobs(user.id, "pending").catch(() => 0),
    store.countAutomationJobs(user.id, "running").catch(() => 0),
    store.countAutomationJobs(user.id, "dead_letter").catch(() => 0),
    store
      .listReplyOutcomes(user.id, { limit: 200 })
      .catch(() => []),
    store.countReplyOutcomes
      ? store.countReplyOutcomes(user.id).catch(() => 0)
      : Promise.resolve(0),
    store.listSearchHistory(user.id, 100, 0).catch(() => []),
  ]);
  const automationJobsForDisplay = prioritizeAutomationJobsForDisplay(
    automationJobs,
    { nowMs: now.getTime(), limit: JOBS_PER_PAGE },
  );
  const replyQuality = computeReplyQualityMetrics(replyOutcomes);
  const replyOutcomeTotal = Math.max(replyOutcomeCount, replyOutcomes.length);
  const activeAlertTotal = Math.max(
    activeAlertCount,
    activeAlerts.length + alertOffset,
  );
  const alertTotalPages = Math.max(
    1,
    Math.ceil(activeAlertTotal / ALERTS_PER_PAGE),
  );
  const eventTotalPages = Math.max(
    1,
    Math.ceil(filteredEventTotal / EVENTS_PER_PAGE),
  );
  const jobsTotalPages = Math.max(1, Math.ceil(jobsTotal / JOBS_PER_PAGE));
  const hasMore = offset + runs.length < totalRuns;
  const totalPages = Math.max(1, Math.ceil(totalRuns / limit));
  const latestRun = latestRuns[0] ?? null;
  const linkedHistoryIds = Array.from(
    new Set(
      [...runs, ...latestRuns]
        .map((run) => run.searchHistoryId)
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const runHistoryById = new Map<string, SearchHistoryRecord>();
  if (linkedHistoryIds.length > 0) {
    for (const history of recentHistories) {
      runHistoryById.set(history.id, history);
    }
    const missingHistoryIds = linkedHistoryIds.filter(
      (id) => !runHistoryById.has(id),
    );
    if (missingHistoryIds.length > 0) {
      const fetchedHistories = await Promise.all(
        missingHistoryIds.map((id) =>
          store.getSearchHistory(user.id, id).catch(() => null),
        ),
      );
      for (const history of fetchedHistories) {
        if (history) runHistoryById.set(history.id, history);
      }
    }
  }
  const progressByHistoryId = new Map<string, AnalysisProgressSnapshot>();
  const progressHistoryIds = Array.from(
    new Set(
      [...runs, ...latestRuns]
        .filter((run) => run.analysisPending && run.searchHistoryId)
        .map((run) => run.searchHistoryId as string),
    ),
  );
  if (progressHistoryIds.length > 0) {
    const progressItems = await Promise.all(
      progressHistoryIds.map((id) =>
        store.getSearchHistoryResults(user.id, id).catch(() => []),
      ),
    );
    progressHistoryIds.forEach((id, index) => {
      progressByHistoryId.set(
        id,
        summarizeAnalysisProgress(progressItems[index]),
      );
    });
  }
  const runView = (run: SearchScheduleRun): AutomationRunView => {
    const history = run.searchHistoryId
      ? (runHistoryById.get(run.searchHistoryId) ?? null)
      : null;
    const progress = run.searchHistoryId
      ? (progressByHistoryId.get(run.searchHistoryId) ?? null)
      : null;
    return presentAutomationRun(run, history, progress);
  };
  const latestRunView = latestRun ? runView(latestRun) : null;
  const allSentTotal = hourlySentTotal + manualSentTotal;
  const sentHasMore = sentOffset + sentReplies.length < sentTotal;
  const sentTotalPages = Math.max(1, Math.ceil(sentTotal / sentLimit));
  const sentTriggerOptions: Array<{
    value: SentTriggerFilter;
    label: string;
    count: number;
  }> = [
    { value: "all", label: "All auto-sent", count: allSentTotal },
    { value: "hourly", label: "Hourly automation", count: hourlySentTotal },
    { value: "manual", label: "Manual Run now", count: manualSentTotal },
  ];

  const upcomingRun = nextScheduledRun(now);
  const lastRunMs = schedule?.lastRunAt ? Date.parse(schedule.lastRunAt) : NaN;
  const updatedMs = schedule ? Date.parse(schedule.updatedAt) : NaN;
  const latestActivityMs = Math.max(
    Number.isFinite(lastRunMs) ? lastRunMs : 0,
    Number.isFinite(updatedMs) ? updatedMs : 0,
  );
  const stale =
    Boolean(schedule?.enabled) &&
    latestActivityMs > 0 &&
    now.getTime() - latestActivityMs >= 2 * 60 * 60 * 1_000;

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Automation</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Hourly Automation</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
            See whether hourly automation is active, what the latest run
            found, and every run recorded with its start time, finish time,
            results, and notes.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:items-end">
          <div className="flex flex-wrap items-start gap-2 sm:justify-end">
            {schedule ? <RunScheduleButton /> : null}
            <Link
              href="/settings#hourly-automation"
              className={`${schedule ? buttonSecondary : buttonPrimary} shrink-0`}
            >
              {schedule ? "Edit schedule" : "Set up automation"}
              <IconArrowRight className="h-4 w-4" />
            </Link>
          </div>
          {schedule ? (
            <p className="max-w-xs text-xs leading-relaxed text-muted sm:text-right">
              Run now uses your saved goal, keywords, filters, and auto-send
              setting.
            </p>
          ) : null}
        </div>
      </header>

      {!schedule ? (
        <section
          className={`${cardClass} ${cardPad} mt-6`}
          aria-labelledby="automation-empty-title"
        >
          <div className={emptyStateClass}>
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconBolt className="h-5 w-5" />
            </span>
            <div>
              <h2
                id="automation-empty-title"
                className="font-display text-lg font-medium tracking-[-0.02em] text-ink"
              >
                Hourly automation is not set up yet
              </h2>
              <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-body">
                Save a goal or keywords in Settings to run the search every
                hour, save relevant leads automatically, and optionally send
                replies to High priority posts.
              </p>
            </div>
            <Link
              href="/settings#hourly-automation"
              className={buttonPrimary}
            >
              Set up in Settings
              <IconArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </section>
      ) : (
        <>
          {stale ? (
            <div className={`${alertWarningClass} mt-5`} role="status">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Hourly automation is enabled, but no run has been recorded
                since{" "}
                {formatDateTime(new Date(latestActivityMs))}. Automatic hourly
                runs may be delayed or not reaching this workspace yet. Use
                Run now to test the saved setup while the hourly trigger is
                checked.
              </span>
            </div>
          ) : schedule.enabled ? (
            <div className={`${alertSuccessClass} mt-5`} role="status">
              <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {latestRun
                  ? `Hourly automation is active. The next run is due ${formatDateTime(upcomingRun)}.`
                  : `Hourly automation is enabled. The first run is due ${formatDateTime(upcomingRun)}.`}
              </span>
            </div>
          ) : (
            <div className={`${alertWarningClass} mt-5`} role="status">
              <IconClock className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Hourly automation is paused. Saved settings are kept, and no
                automatic run will start until you enable it again.
              </span>
            </div>
          )}

          <section
            className={`${cardClass} ${cardPad} mt-6`}
            aria-labelledby="automation-status-title"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="automation-status-title"
                    className={sectionTitleClass}
                  >
                    Current schedule
                  </h2>
                  <span
                    className={
                      schedule.enabled ? pillEnabled : pillPaused
                    }
                  >
                    {schedule.enabled ? "Enabled" : "Paused"}
                  </span>
                </div>
                <p className="mt-2 break-words text-sm font-medium text-ink">
                  {scheduleLabel(schedule)}
                </p>
                {schedule.goal.trim() && schedule.keywords.length > 0 ? (
                  <p className="mt-1 break-words text-xs leading-relaxed text-muted">
                    Keywords: {schedule.keywords.join(", ")}
                  </p>
                ) : null}
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 px-3.5 py-1.5 text-xs font-medium text-body">
                Every hour at :07 UTC
              </div>
            </div>

            <dl className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">Next run</dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {schedule.enabled
                    ? formatDateTime(upcomingRun)
                    : "Paused"}
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">
                  Last run recorded
                </dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {schedule.lastRunAt
                    ? formatDateTime(schedule.lastRunAt)
                    : "Not run yet"}
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">Source</dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {
                    DATA_SOURCE_LABELS[
                      normalizeSearchSource(schedule.source) ?? schedule.source
                    ]
                  }
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">
                  Posts per hour
                </dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  Up to {schedule.limit}
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5 sm:col-span-2 xl:col-span-4">
                <dt className="text-xs font-medium text-muted">Auto-send</dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {schedule.autoReply
                    ? `On, up to ${schedule.maxRepliesPerRun} replies per hour. Only High priority posts scoring 75 or higher are eligible.`
                    : "Off. Relevant posts are saved as leads for manual follow-up."}
                </dd>
              </div>
            </dl>

            {latestRun && latestRunView ? (
              <div className="mt-5 rounded-[14px] border border-line bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">
                    Latest run
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`${badgeBase} border-line bg-paper text-muted`}>
                      {latestRun.trigger === "manual"
                        ? "Manual run"
                        : "Hourly run"}
                    </span>
                    <ScheduleRunStatusBadge status={latestRunView.status} />
                  </div>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-muted">
                  Started{" "}
                  <time dateTime={latestRun.startedAt}>
                    {formatDateTime(latestRun.startedAt)}
                  </time>{" "}
                  · Finished{" "}
                  <time dateTime={latestRun.finishedAt}>
                    {formatDateTime(latestRun.finishedAt)}
                  </time>{" "}
                  · Duration{" "}
                  {formatDuration(latestRun.startedAt, latestRun.finishedAt)}
                </p>
                <RunMetrics run={latestRun} view={latestRunView} />
                {latestRunView.errorMessage ? (
                  <p className="mt-2 break-words text-xs leading-relaxed text-warning">
                    {latestRunView.errorMessage}
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {latestRun.searchHistoryId ? (
                    <Link
                      href={`/history/${latestRun.searchHistoryId}`}
                      className={`${buttonSmall} h-8 px-3 text-xs`}
                    >
                      View search results
                      <IconArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  ) : null}
                  <Link
                    href="/leads"
                    className="text-xs font-medium text-accent underline-offset-4 hover:underline"
                  >
                    Open leads
                  </Link>
                </div>
              </div>
            ) : (
              <div className="mt-5 rounded-[14px] border border-dashed border-line-strong bg-paper/50 p-4 text-xs leading-relaxed text-muted">
                No run has been recorded for this schedule yet. Each hourly
                run and manual Run now execution will appear in the history
                below with its timestamp and results.
              </div>
            )}
          </section>
        </>
      )}

      {activeAlertTotal > 0 ? (
        <section
          className={`${cardClass} ${cardPad} mt-6`}
          aria-labelledby="automation-alerts-title"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
                <IconAlert className="h-4 w-4" />
              </span>
              <h2 id="automation-alerts-title" className={sectionTitleClass}>
                Active automation alerts
              </h2>
            </div>
            <p className="text-xs text-muted" role="status">
              {activeAlertTotal}{" "}
              {activeAlertTotal === 1 ? "alert" : "alerts"}
            </p>
          </div>
          {activeAlerts.length === 0 ? (
            <p className="mt-3 rounded-[14px] border border-dashed border-line-strong bg-paper/50 p-4 text-xs leading-relaxed text-muted">
              No alerts on this page.
            </p>
          ) : (
            <ul className="mt-4 divide-y divide-line">
              {activeAlerts.map((alert) => (
                <li key={alert.id} className="py-3.5 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`${badgeBase} ${
                        alert.severity === "error"
                          ? "border-[#f2c6c1] bg-danger-soft text-danger"
                          : "border-[#f3e3b5] bg-warning-soft text-warning"
                      }`}
                    >
                      {alert.severity === "error" ? "Error" : "Warning"}
                    </span>
                    <h3 className="break-words text-sm font-medium text-ink">
                      {alert.title}
                    </h3>
                  </div>
                  <p className="mt-1 break-words text-xs leading-relaxed text-body">
                    {alert.message}
                  </p>
                  <p className="mt-1 text-[0.6875rem] text-muted">
                    First seen {formatDateTime(alert.firstSeenAt)}{" "}
                    <span aria-hidden="true">·</span> Last seen{" "}
                    {formatDateTime(alert.lastSeenAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {alertTotalPages > 1 ? (
            <nav
              aria-label="Automation alerts pagination"
              className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
            >
              {alertPage > 1 ? (
                <Link
                  href={automationHref({
                    page,
                    sentTrigger,
                    sentPage,
                    alertPage: alertPage - 1,
                    eventPage,
                    eventLevel,
                    eventKind,
                    jobPage,
                  })}
                  className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
                >
                  Previous alerts
                </Link>
              ) : (
                <span className="hidden sm:block" />
              )}
              <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
                Page {Math.min(alertPage, alertTotalPages)} of {alertTotalPages}
              </span>
              {alertPage < alertTotalPages ? (
                <Link
                  href={automationHref({
                    page,
                    sentTrigger,
                    sentPage,
                    alertPage: alertPage + 1,
                    eventPage,
                    eventLevel,
                    eventKind,
                    jobPage,
                  })}
                  className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
                >
                  Next alerts
                  <IconArrowRight className="h-4 w-4" />
                </Link>
              ) : (
                <span className="hidden sm:block" />
              )}
            </nav>
          ) : null}
        </section>
      ) : null}

      {workspaceHealth ? (
        <section
          className={`${cardClass} ${cardPad} mt-6`}
          aria-labelledby="automation-health-title"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                <IconShield className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 id="automation-health-title" className={sectionTitleClass}>
                  Workspace health
                </h2>
                <p className="mt-0.5 text-xs text-muted">
                  Checked {formatDateTime(workspaceHealth.checkedAt)}. Secrets
                  are checked without being displayed.
                </p>
              </div>
            </div>
            <span className={healthStatusPill(workspaceHealth.status)}>
              {workspaceHealth.status === "ok"
                ? "All clear"
                : workspaceHealth.status === "warning"
                  ? "Needs attention"
                  : "Action needed"}
            </span>
          </div>

          <ul className="mt-4 grid gap-3 sm:grid-cols-3">
            {workspaceHealth.checks.map((check) => (
              <li
                key={check.id}
                className="rounded-[14px] border border-line bg-paper/60 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-ink">
                    {check.label}
                  </h3>
                  <span className={healthStatusPill(check.status)}>
                    {check.status === "ok"
                      ? "OK"
                      : check.status === "warning"
                        ? "Warning"
                        : "Error"}
                  </span>
                </div>
                <p className="mt-1.5 break-words text-xs leading-relaxed text-body">
                  {check.detail}
                </p>
              </li>
            ))}
          </ul>

          {workspaceHealth.groq.configuredKeys > 0 ? (
            <div className="mt-4 rounded-[14px] border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-ink">
                  Groq key status ({workspaceHealth.groq.model})
                </h3>
                <p className="text-xs text-muted">
                  {workspaceHealth.groq.healthyKeys} healthy{" "}
                  <span aria-hidden="true">·</span>{" "}
                  {workspaceHealth.groq.coolingDownKeys} cooling down{" "}
                  <span aria-hidden="true">·</span>{" "}
                  {workspaceHealth.groq.authFailedKeys} rejected
                </p>
              </div>
              <ul className="mt-3 space-y-2">
                {workspaceHealth.groq.keys.map((key) => (
                  <li
                    key={key.fingerprint}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line bg-paper/60 px-3 py-2 text-xs"
                  >
                    <span className="font-medium text-ink">{key.label}</span>
                    <span
                      className={
                        key.state === "healthy"
                          ? "text-positive"
                          : key.state === "cooldown"
                            ? "text-warning"
                            : "text-danger"
                      }
                    >
                      {key.state === "healthy"
                        ? "Healthy"
                        : key.state === "cooldown"
                          ? `Cooling down (${formatCooldown(key.cooldownRemainingMs)} left)`
                          : "Auth failed"}
                    </span>
                    <span className="text-muted">
                      {key.successes} ok <span aria-hidden="true">·</span>{" "}
                      {key.failures} failed
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="automation-jobs-title"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconRefresh className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 id="automation-jobs-title" className={sectionTitleClass}>
                Durable job queue
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                Discovery, analysis, and reply work with retries and
                dead-letter recovery.
              </p>
            </div>
          </div>
          <p className="text-xs text-muted" role="status">
            {pendingJobs} pending <span aria-hidden="true">·</span>{" "}
            {runningJobs} running <span aria-hidden="true">·</span>{" "}
            {deadLetterJobs} dead-letter
            {jobsTotalPages > 1
              ? ` · Page ${Math.min(jobPage, jobsTotalPages)} of ${jobsTotalPages}`
              : ""}
          </p>
        </div>

        {jobsTotal === 0 ? (
          <p className="mt-3 rounded-[14px] border border-dashed border-line-strong bg-paper/50 p-4 text-xs leading-relaxed text-muted">
            No durable jobs have been recorded yet. Runs will enqueue
            discovery, analysis, and reply jobs here.
          </p>
        ) : automationJobs.length === 0 ? (
          <p className="mt-3 rounded-[14px] border border-dashed border-line-strong bg-paper/50 p-4 text-xs leading-relaxed text-muted">
            No durable jobs on this page.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {automationJobsForDisplay.map((job) => (
              <li
                key={job.id}
                className="flex flex-col gap-3 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-ink">
                      {JOB_TYPE_LABELS[job.type]}
                    </span>
                    <span className={jobStatusPill(job.status)}>
                      {JOB_STATUS_LABELS[job.status]}
                    </span>
                    <span className="text-xs text-muted">
                      Attempt {job.attempts}/{job.maxAttempts}
                    </span>
                  </div>
                  <p className="mt-1 break-words text-xs text-muted">
                    {truncate(job.dedupeKey, 120)}
                  </p>
                  <p className="mt-0.5 text-[0.6875rem] leading-relaxed text-muted">
                    Available {formatDateTime(job.availableAt)}{" "}
                    <span aria-hidden="true">·</span> Updated{" "}
                    {formatDateTime(job.updatedAt)}
                  </p>
                  {job.lastError ? (
                    <p className="mt-1 break-words text-xs leading-relaxed text-warning">
                      {job.lastError}
                    </p>
                  ) : null}
                </div>
                {isRetryableAutomationJob(job) ? (
                  <AutomationJobRetryButton jobId={job.id} />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {jobsTotalPages > 1 ? (
          <nav
            aria-label="Durable job queue pagination"
            className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
          >
            {jobPage > 1 ? (
              <Link
                href={automationHref({
                  page,
                  sentTrigger,
                  sentPage,
                  alertPage,
                  eventPage,
                  eventLevel,
                  eventKind,
                  jobPage: jobPage - 1,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Previous jobs
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
            <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
              Page {Math.min(jobPage, jobsTotalPages)} of {jobsTotalPages}
            </span>
            {jobPage < jobsTotalPages ? (
              <Link
                href={automationHref({
                  page,
                  sentTrigger,
                  sentPage,
                  alertPage,
                  eventPage,
                  eventLevel,
                  eventKind,
                  jobPage: jobPage + 1,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Next jobs
                <IconArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
          </nav>
        ) : null}
      </section>

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="automation-events-title"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconClock className="h-4 w-4" />
            </span>
            <h2 id="automation-events-title" className={sectionTitleClass}>
              Automation activity log
            </h2>
          </div>
          <p className="text-xs text-muted" role="status">
            {filteredEventTotal}{" "}
            {filteredEventTotal === 1 ? "matching event" : "matching events"}
          </p>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          Persisted operational events with secret-free metadata.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {(["all", "info", "warning", "error"] as const).map((level) => {
            const active = eventLevel === level;
            return (
              <Link
                key={level}
                href={automationHref({
                  page,
                  sentTrigger,
                  sentPage,
                  alertPage,
                  jobPage,
                  eventLevel: level,
                  eventKind,
                })}
                aria-current={active ? "page" : undefined}
                className={`${badgeBase} min-h-11 px-3.5 sm:min-h-0 sm:px-2.5 ${
                  active
                    ? "border-accent-line bg-accent-soft text-accent-dark"
                    : "border-line bg-paper text-muted"
                }`}
              >
                {level === "all" ? "All levels" : level}
              </Link>
            );
          })}
        </div>
        <form method="get" className="mt-3 flex flex-wrap items-center gap-2">
          {page > 1 ? <input type="hidden" name="page" value={page} /> : null}
          {sentTrigger !== "all" ? (
            <input type="hidden" name="sentTrigger" value={sentTrigger} />
          ) : null}
          {sentPage > 1 ? (
            <input type="hidden" name="sentPage" value={sentPage} />
          ) : null}
          {eventLevel !== "all" ? (
            <input type="hidden" name="eventLevel" value={eventLevel} />
          ) : null}
          {alertPage > 1 ? (
            <input type="hidden" name="alertPage" value={alertPage} />
          ) : null}
          {jobPage > 1 ? (
            <input type="hidden" name="jobPage" value={jobPage} />
          ) : null}
          <label
            htmlFor="event-kind-filter"
            className="text-xs font-medium text-body"
          >
            Event type
          </label>
          <select
            id="event-kind-filter"
            name="eventKind"
            defaultValue={eventKind}
            className="min-h-11 max-w-full rounded-full border border-line bg-surface px-3 text-xs text-ink sm:min-h-9"
          >
            {EVENT_KIND_FILTERS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="submit"
            className={`${buttonSmall} min-h-11 px-4 sm:min-h-9`}
          >
            Apply filter
          </button>
        </form>
        {automationEvents.length === 0 ? (
          <p className="mt-3 rounded-[14px] border border-dashed border-line-strong bg-paper/50 p-4 text-xs leading-relaxed text-muted">
            {eventLevel === "all" && eventKind === "all"
              ? "No automation events recorded yet."
              : eventPage > 1
                ? "No automation events on this page."
                : "No automation events match these filters."}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {automationEvents.map((event) => (
              <li key={event.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`${badgeBase} ${
                      event.level === "error"
                        ? "border-[#f2c6c1] bg-danger-soft text-danger"
                        : event.level === "warning"
                          ? "border-[#f3e3b5] bg-warning-soft text-warning"
                          : "border-line bg-paper text-muted"
                    }`}
                  >
                    {event.level}
                  </span>
                  <span className="min-w-0 break-all font-mono text-[0.6875rem] text-muted">
                    {event.kind}
                  </span>
                  <time
                    dateTime={event.createdAt}
                    className="w-full text-[0.6875rem] text-muted sm:ml-auto sm:w-auto"
                  >
                    {formatDateTime(event.createdAt)}
                  </time>
                </div>
                <p className="mt-1 break-words text-xs leading-relaxed text-body">
                  {event.message}
                </p>
              </li>
            ))}
          </ul>
        )}
        {eventTotalPages > 1 ? (
          <nav
            aria-label="Automation activity log pagination"
            className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
          >
            {eventPage > 1 ? (
              <Link
                href={automationHref({
                  page,
                  sentTrigger,
                  sentPage,
                  alertPage,
                  eventPage: eventPage - 1,
                  eventLevel,
                  eventKind,
                  jobPage,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Previous events
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
            <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
              Page {Math.min(eventPage, eventTotalPages)} of {eventTotalPages}
            </span>
            {eventPage < eventTotalPages ? (
              <Link
                href={automationHref({
                  page,
                  sentTrigger,
                  sentPage,
                  alertPage,
                  eventPage: eventPage + 1,
                  eventLevel,
                  eventKind,
                  jobPage,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Next events
                <IconArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
          </nav>
        ) : null}
      </section>

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="automation-quality-title"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconThumbUp className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 id="automation-quality-title" className={sectionTitleClass}>
                Reply quality feedback
              </h2>
              <p className="mt-0.5 text-xs leading-relaxed text-muted">
                Outcomes you record on sent replies guide future reply drafts.
              </p>
            </div>
          </div>
          <span className={`${badgeBase} border-line bg-paper text-muted`}>
            {replyQuality.evaluated} evaluated
          </span>
        </div>

        <dl className="mt-4 grid gap-3 sm:grid-cols-4">
          <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
            <dt className="text-xs text-muted">Sent replies tracked</dt>
            <dd className="mt-1 font-display text-2xl font-medium leading-none tracking-[-0.03em] text-ink">
              {replyQuality.total}
            </dd>
            <p className="mt-1 text-[0.6875rem] text-muted">
              {replyOutcomeTotal} total recorded
            </p>
          </div>
          <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
            <dt className="text-xs text-muted">Good replies</dt>
            <dd className="mt-1 font-display text-2xl font-medium leading-none tracking-[-0.03em] text-positive">
              {replyQuality.good}
            </dd>
          </div>
          <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
            <dt className="text-xs text-muted">Needs improvement</dt>
            <dd className="mt-1 font-display text-2xl font-medium leading-none tracking-[-0.03em] text-warning">
              {replyQuality.bad}
            </dd>
          </div>
          <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
            <dt className="text-xs text-muted">Good rate</dt>
            <dd className="mt-1 font-display text-2xl font-medium leading-none tracking-[-0.03em] text-ink">
              {replyQuality.goodRate === null
                ? "-"
                : `${Math.round(replyQuality.goodRate * 100)}%`}
            </dd>
          </div>
        </dl>

        {replyQuality.topRejectionReasons.length > 0 ? (
          <div className="mt-4">
            <h3 className="text-xs font-semibold text-ink">
              Most common rejection reasons
            </h3>
            <ul className="mt-2 flex flex-wrap gap-2">
              {replyQuality.topRejectionReasons.map((item) => (
                <li
                  key={item.reason}
                  className="rounded-full border border-line bg-paper px-3 py-1 text-xs text-body"
                >
                  {item.label}{" "}
                  <span className="font-medium text-ink">{item.count}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="mt-4 text-xs leading-relaxed text-muted">
            Open a sent reply on any lead page to mark it good or add
            rejection feedback. Notes help calibrate future drafts.
          </p>
        )}
      </section>

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="automation-sent-title"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconSend className="h-4 w-4" />
            </span>
            <h2 id="automation-sent-title" className={sectionTitleClass}>
              Auto-sent post insights
            </h2>
          </div>
          <p className="text-xs text-muted" role="status">
            {allSentTotal} {allSentTotal === 1 ? "post" : "posts"} auto-sent
          </p>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          See exactly which posts received replies from hourly automation or a
          manual Run now, including the post text, sent reply, score, and sent
          time. Replies you send by hand from a lead page are not included.
        </p>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-[14px] border border-accent-line bg-accent-soft/60 p-3.5">
            <p className="text-xs font-medium text-accent-dark">
              Hourly automation
            </p>
            <p className="mt-1 font-display text-2xl font-medium leading-none tracking-[-0.03em] text-accent-dark">
              {hourlySentTotal}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-body">
              {hourlySentTotal === 1 ? "post auto-sent" : "posts auto-sent"} by
              scheduled hourly runs
            </p>
          </div>
          <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
            <p className="text-xs font-medium text-muted">Manual Run now</p>
            <p className="mt-1 font-display text-2xl font-medium leading-none tracking-[-0.03em] text-ink">
              {manualSentTotal}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-body">
              {manualSentTotal === 1 ? "post auto-sent" : "posts auto-sent"} by
              manual automation runs
            </p>
          </div>
          <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
            <p className="text-xs font-medium text-muted">
              Total auto-sent posts
            </p>
            <p className="mt-1 font-display text-2xl font-medium leading-none tracking-[-0.03em] text-ink">
              {allSentTotal}
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-body">
              Newest sends appear first; manual sends are excluded
            </p>
          </div>
        </div>

        <nav
          aria-label="Filter auto-sent posts"
          className="mt-4 flex flex-wrap items-center gap-2"
        >
          {sentTriggerOptions.map((option) => {
            const active = sentTrigger === option.value;
            return (
              <Link
                key={option.value}
                href={automationHref({
                  page,
                  sentTrigger: option.value,
                  alertPage,
                  eventPage,
                  eventLevel,
                  eventKind,
                  jobPage,
                })}
                aria-current={active ? "page" : undefined}
                className={
                  active
                    ? "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-accent bg-accent px-3 text-xs font-medium text-white sm:min-h-9"
                    : `${buttonSmall} min-h-11 px-3 text-xs sm:min-h-9`
                }
              >
                {option.label}
                <span
                  className={
                    active
                      ? "rounded-full bg-white/20 px-1.5 py-0.5 text-[0.6875rem] leading-none"
                      : "rounded-full bg-paper px-1.5 py-0.5 text-[0.6875rem] leading-none text-muted"
                  }
                >
                  {option.count}
                </span>
              </Link>
            );
          })}
        </nav>

        {sentReplies.length === 0 ? (
          <div className={`${emptyStateClass} mt-4`}>
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconSend className="h-5 w-5" />
            </span>
            <div>
              <p className="text-sm font-medium text-ink">
                {allSentTotal === 0
                  ? "No auto-sent posts yet"
                  : "No auto-sent posts for this filter"}
              </p>
              <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">
                {allSentTotal === 0
                  ? "When hourly automation or Run now publishes a reply, the post and its sent reply will appear here."
                  : "Try All auto-sent to see posts sent by the other automation trigger."}
              </p>
            </div>
          </div>
        ) : (
          <>
            {sentTotal > sentReplies.length ? (
              <p className="mt-4 text-xs text-muted" role="status">
                Showing posts {sentOffset + 1}-
                {sentOffset + sentReplies.length} of {sentTotal}
              </p>
            ) : null}
            <ul
              className="mt-4 grid gap-3 lg:hidden"
              aria-label="Auto-sent post insights"
            >
              {sentReplies.map((insight) => (
                <SentPostCard key={insight.replyId} insight={insight} />
              ))}
            </ul>
            <div className="mt-4 hidden overflow-x-auto rounded-card border border-line bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 lg:block">
              <table className="w-full min-w-[760px] border-collapse text-left text-sm">
                <thead className="bg-paper/70 text-[0.6875rem] uppercase tracking-[0.1em] text-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Post
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Reply sent
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {sentReplies.map((insight) => (
                    <SentPostInsight key={insight.replyId} insight={insight} />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {sentPage > 1 || sentHasMore ? (
          <nav
            aria-label="Auto-sent post insights pagination"
            className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
          >
            {sentPage > 1 ? (
              <Link
                href={automationHref({
                  page,
                  sentTrigger,
                  sentPage: sentPage - 1,
                  alertPage,
                  eventPage,
                  eventLevel,
                  eventKind,
                  jobPage,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Previous posts
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
            <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
              Page {sentPage} of {sentTotalPages}
            </span>
            {sentHasMore ? (
              <Link
                href={automationHref({
                  page,
                  sentTrigger,
                  sentPage: sentPage + 1,
                  alertPage,
                  eventPage,
                  eventLevel,
                  eventKind,
                  jobPage,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Next posts
                <IconArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
          </nav>
        ) : null}
      </section>

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="automation-history-title"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconClock className="h-4 w-4" />
            </span>
            <h2 id="automation-history-title" className={sectionTitleClass}>
              Run history
            </h2>
          </div>
          <p className="text-xs text-muted" role="status">
            {totalRuns} {totalRuns === 1 ? "run" : "runs"}
            {totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ""}
          </p>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          Every hourly sweep and manual run is listed with its start time,
          finish time, duration, fetched posts, saved leads, auto-sent replies,
          and any notes.
        </p>

        {runs.length === 0 ? (
          <div className={`${emptyStateClass} mt-4`}>
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconBolt className="h-5 w-5" />
            </span>
            <div>
              <p className="text-sm font-medium text-ink">
                No automation runs yet
              </p>
              <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">
                Runs will appear here after the next scheduled hour or after
                you use Run now.
              </p>
            </div>
          </div>
        ) : (
          <>
            <ul
              className="mt-4 grid gap-3 lg:hidden"
              aria-label="Automation run history"
            >
              {runs.map((run) => {
                const view = runView(run);
                return (
                  <li
                    key={run.id}
                    className="min-w-0 rounded-card border border-line bg-surface p-4 shadow-card"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-words text-sm font-medium text-ink">
                        {scheduleLabel(run)}
                      </span>
                      <span
                        className={`${badgeBase} border-line bg-paper text-muted`}
                      >
                        {run.trigger === "manual" ? "Manual run" : "Hourly run"}
                      </span>
                      <ScheduleRunStatusBadge status={view.status} />
                    </div>
                    {run.goal.trim() && run.keywords.length > 0 ? (
                      <p className="mt-1.5 break-words text-xs text-muted">
                        Keywords: {run.keywords.join(", ")}
                      </p>
                    ) : null}
                    <dl className="mt-3 grid gap-1 text-xs text-muted">
                      <div className="flex flex-wrap gap-x-1.5">
                        <dt>Started</dt>
                        <dd className="text-body">
                          <time dateTime={run.startedAt}>
                            {formatDateTime(run.startedAt)}
                          </time>
                        </dd>
                      </div>
                      <div className="flex flex-wrap gap-x-1.5">
                        <dt>Finished</dt>
                        <dd className="text-body">
                          <time dateTime={run.finishedAt}>
                            {formatDateTime(run.finishedAt)}
                          </time>
                        </dd>
                      </div>
                      <div className="flex flex-wrap gap-x-1.5">
                        <dt>Duration</dt>
                        <dd className="text-body">
                          {formatDuration(run.startedAt, run.finishedAt)}
                        </dd>
                      </div>
                    </dl>
                    <div className="mt-3 border-t border-line pt-3">
                      <RunMetrics run={run} view={view} />
                      {view.errorMessage ? (
                        <p className="mt-1.5 break-words text-xs leading-relaxed text-warning">
                          {view.errorMessage}
                        </p>
                      ) : null}
                    </div>
                    <div className="mt-3">
                      {run.searchHistoryId ? (
                        <Link
                          href={`/history/${run.searchHistoryId}`}
                          className={`${buttonSmall} min-h-11 w-full justify-center px-3 text-xs`}
                          aria-label={`View search results from ${formatDateTime(run.startedAt)}`}
                        >
                          View results
                        </Link>
                      ) : (
                        <span className="text-xs text-muted">No history</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="mt-4 hidden overflow-x-auto rounded-card border border-line bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 lg:block">
              <table className="w-full min-w-[760px] border-collapse text-left text-sm">
                <thead className="bg-paper/70 text-[0.6875rem] uppercase tracking-[0.1em] text-muted">
                  <tr>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Run
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Timing
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Results
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {runs.map((run) => {
                    const view = runView(run);
                    return (
                      <tr key={run.id} className="align-top">
                        <td className="px-4 py-4 align-top">
                          <div className="min-w-0 max-w-[320px] space-y-2 xl:min-w-[180px]">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="break-words text-sm font-medium text-ink">
                                {scheduleLabel(run)}
                              </span>
                              <span
                                className={`${badgeBase} border-line bg-paper text-muted`}
                              >
                                {run.trigger === "manual"
                                  ? "Manual run"
                                  : "Hourly run"}
                              </span>
                              <ScheduleRunStatusBadge status={view.status} />
                            </div>
                            {run.goal.trim() && run.keywords.length > 0 ? (
                              <p className="break-words text-xs text-muted">
                                Keywords: {run.keywords.join(", ")}
                              </p>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-4 align-top">
                          <div className="min-w-0 space-y-1 text-xs text-muted xl:min-w-[150px]">
                            <p>
                              Started{" "}
                              <time dateTime={run.startedAt}>
                                {formatDateTime(run.startedAt)}
                              </time>
                            </p>
                            <p>
                              Finished{" "}
                              <time dateTime={run.finishedAt}>
                                {formatDateTime(run.finishedAt)}
                              </time>
                            </p>
                            <p>
                              Duration{" "}
                              {formatDuration(run.startedAt, run.finishedAt)}
                            </p>
                          </div>
                        </td>
                        <td className="px-4 py-4 align-top">
                          <div className="min-w-0 max-w-[420px] xl:min-w-[220px]">
                            <RunMetrics run={run} view={view} />
                            {view.errorMessage ? (
                              <p className="mt-1.5 break-words text-xs leading-relaxed text-warning">
                                {view.errorMessage}
                              </p>
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-4 align-top">
                          {run.searchHistoryId ? (
                            <Link
                              href={`/history/${run.searchHistoryId}`}
                              className={`${buttonSmall} h-10 px-3 text-xs xl:h-8`}
                              aria-label={`View search results from ${formatDateTime(run.startedAt)}`}
                            >
                              View results
                            </Link>
                          ) : (
                            <span className="text-xs text-muted">No history</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}

        {page > 1 || hasMore ? (
          <nav
            aria-label="Automation history pagination"
            className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
          >
            {page > 1 ? (
              <Link
                href={automationHref({
                  page: page - 1,
                  sentTrigger,
                  sentPage,
                  alertPage,
                  eventPage,
                  eventLevel,
                  eventKind,
                  jobPage,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Previous
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
            <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
              Page {page} of {totalPages}
            </span>
            {hasMore ? (
              <Link
                href={automationHref({
                  page: page + 1,
                  sentTrigger,
                  sentPage,
                  alertPage,
                  eventPage,
                  eventLevel,
                  eventKind,
                  jobPage,
                })}
                className={`${buttonSecondary} min-h-11 flex-1 sm:min-h-9 sm:flex-none`}
              >
                Next
                <IconArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
