import "server-only";
import { randomUUID } from "node:crypto";
import type { AuthorizedDataConnector } from "@/lib/connectors";
import {
  AUTO_REPLY_MIN_SCORE,
  AUTOMATION_INTERVAL_MS,
  defaultThreadsCommunityIds,
  isThreadsReplyTarget,
  type SearchHistoryRecord,
  type SearchResultItem,
  type SearchSchedule,
  type SearchScheduleRunStatus,
  type SearchScheduleRunTrigger,
  type ThreadsCommunityId,
} from "@/lib/domain";
import { getSearchLimits, isThreadsConfigured } from "@/lib/env";
import {
  analysisMatchesScheduleGoal,
  effectiveGoalForSchedule,
} from "@/lib/ai/goal";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { getQuickSearchDateRange } from "@/lib/search-date-range";
import { getAdminStore } from "@/lib/store";
import type { DataStore } from "@/lib/store/types";
import { searchScheduleSchema, searchSchema } from "@/lib/validation";
import {
  createAutomationSendState,
  historyMatchesScheduleScope,
  isInScheduleFreshnessWindow,
  isSendableLeadStatus,
  loadScheduledAutomationSendState,
  reconcileRecurringReplyErrorAlert,
  recordAutomationOutcome,
  sendAutomatedReplyForScheduledItem,
  type AutomationSendState,
} from "./automation-reply";
import { saveLeadForUser } from "./leads";
import { isOrphanedAutomationJob } from "@/lib/automation-jobs";
import { isPermanentThreadsReplyError } from "@/lib/connectors/threads";
import { recoverOrphanedAutomationJobsForUser } from "./automation-job-recovery";
import {
  raiseAutomationAlertSafe,
  recordAutomationEventSafe,
  resolveAutomationAlertSafe,
} from "./automation-observability";
import {
  reconcilePendingScheduleRunsForUser,
  reconcileScheduleRunsForHistory,
} from "./automation-run-reconcile";
import {
  estimateAnalysisBacklogEtaMs,
  formatBacklogEta,
  PENDING_ANALYSIS_NOTES,
  summarizeAnalysisProgress,
  type AnalysisProgressSnapshot,
} from "./automation-run-status";
import { processSearchAnalysisBatch, runSearch } from "./search";

/** Stay safely inside the route's 60 second max duration. */
export const DEFAULT_SCHEDULE_RUN_BUDGET_MS = 48_000;
/** Background analysis drain budget; leaves headroom under the 60s route limit. */
export const DEFAULT_QUEUE_DRAIN_BUDGET_MS = 45_000;
const MIN_SEARCH_START_BUDGET_MS = 20_000;
/** Time kept after analysis so generated replies can be drafted and published. */
const REPLY_RESERVE_MS = 18_000;
/** Discovery stops early enough to save leads and send pending replies. */
const SEARCH_REPLY_RESERVE_MS = 15_000;
/** Minimum time kept for the reply pass after saving leads. */
const MIN_REPLY_SEND_BUDGET_MS = 10_000;
/** Do not claim an analysis item with less time than this left. */
const MIN_ANALYSIS_ITEM_BUDGET_MS = 10_000;
/** Discovery leaves at least one analysis slot before the next background handoff. */
const SEARCH_ANALYSIS_RESERVE_MS = MIN_ANALYSIS_ITEM_BUDGET_MS;
const RECENT_SCHEDULED_HISTORY_LIMIT = 100;

export type ScheduleRunResult = {
  userId: string;
  status: SearchScheduleRunStatus;
  fetchedCount: number;
  leadsSavedCount: number;
  repliedCount: number;
  analysisPending: boolean;
  errorMessage?: string;
};

export type ScheduledSearchSummary = {
  schedulesChecked: number;
  schedulesSucceeded: number;
  schedulesPartial: number;
  schedulesFailed: number;
  totalFetched: number;
  totalReplied: number;
  results: ScheduleRunResult[];
};

export type RunScheduleOptions = {
  store?: DataStore;
  connector?: AuthorizedDataConnector;
  /** Home-feed connector merged into the combined live Threads source. */
  homeFeedConnector?: AuthorizedDataConnector;
  /** Owner-only Threads Communities connector merged into live search. */
  communityConnector?: AuthorizedDataConnector;
  now?: () => Date;
  budgetMs?: number;
  /** Whether the execution came from the scheduled sweep or a manual run. */
  trigger?: SearchScheduleRunTrigger;
};

export type RunScheduledSearchesOptions = RunScheduleOptions & {
  schedules?: SearchSchedule[];
};

export type ScheduledQueueHistoryResult = {
  userId: string;
  historyId: string;
  processed: number;
  remaining: number;
  done: boolean;
  replied: number;
  errors: string[];
};

export type ScheduledQueueSummary = {
  schedulesChecked: number;
  historiesProcessed: number;
  totalProcessed: number;
  totalPending: number;
  totalReplied: number;
  results: ScheduledQueueHistoryResult[];
};

export type RunScheduledQueueOptions = {
  store?: DataStore;
  now?: () => Date;
  budgetMs?: number;
  schedules?: SearchSchedule[];
};

type ScheduleContext = {
  store: DataStore;
  connector?: AuthorizedDataConnector;
  homeFeedConnector?: AuthorizedDataConnector;
  communityConnector?: AuthorizedDataConnector;
  now: () => Date;
  scheduleBudgetMs: number;
  trigger: SearchScheduleRunTrigger;
};

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message.replace(/\s+/g, " ").trim().slice(0, 240);
  }
  return fallback;
}

function joinErrors(errors: string[]): string | null {
  const unique = [...new Set(errors.map((item) => item.trim()).filter(Boolean))];
  if (unique.length === 0) return null;
  return unique.join(" ").slice(0, 320);
}

/** Best-effort persistence of one automation run for the sidebar history page. */
async function saveScheduleRun(
  ctx: ScheduleContext,
  schedule: Pick<
    SearchSchedule,
    "userId" | "goal" | "keywords" | "source" | "autoReply"
  >,
  input: {
    status: SearchScheduleRunStatus;
    startedAt: Date;
    finishedAt: Date;
    fetchedCount: number;
    leadsSavedCount: number;
    repliedCount: number;
    analysisPending: boolean;
    searchHistoryId: string | null;
    errorMessage: string | null;
  },
): Promise<void> {
  try {
    await ctx.store.createSearchScheduleRun({
      id: randomUUID(),
      userId: schedule.userId,
      trigger: ctx.trigger,
      status: input.status,
      goal: schedule.goal,
      keywords: [...schedule.keywords],
      source: schedule.source,
      autoReply: schedule.autoReply,
      startedAt: input.startedAt.toISOString(),
      finishedAt: input.finishedAt.toISOString(),
      fetchedCount: input.fetchedCount,
      leadsSavedCount: input.leadsSavedCount,
      repliedCount: input.repliedCount,
      analysisPending: input.analysisPending,
      searchHistoryId: input.searchHistoryId,
      errorMessage: input.errorMessage,
    });
  } catch {
    // Run history must never break the scheduled sweep or auto-send state.
  }
}

function isActiveHistory(history: SearchHistoryRecord): boolean {
  return (
    history.completedAt === null ||
    history.status === "queued" ||
    history.status === "running"
  );
}

function isAnalysisDeferralNote(message: string): boolean {
  return PENDING_ANALYSIS_NOTES.some((note) => message.includes(note));
}

async function alertForQueueHealth(input: {
  store: DataStore;
  userId: string;
  now: Date;
}): Promise<void> {
  const { store, userId, now } = input;
  try {
    await reconcileRecurringReplyErrorAlert(store, userId, now.getTime());
    const jobs = await store.listAutomationJobs(userId, { limit: 200 });
    let changed = false;
    for (const job of jobs) {
      if (
        job.status !== "dead_letter" ||
        job.type !== "reply" ||
        !isPermanentThreadsReplyError(job.lastError)
      ) {
        continue;
      }
      // Older permanent reply-target failures were dead-lettered. Retrying
      // cannot fix them, so complete them quietly and clear the stale alert.
      const previousError = job.lastError;
      const completed = await store.completeAutomationJob(userId, job.id);
      if (!completed) continue;
      job.status = "completed";
      job.lastError = null;
      changed = true;
      await recordAutomationEventSafe(store, userId, {
        kind: "auto_reply_blocked",
        level: "warning",
        message:
          previousError ??
          "Skipped a reply to a Threads post that is no longer available.",
        metadata: { jobId: job.id, permanent: true },
      });
    }
    if (changed) {
      const refreshed = await store.listAutomationJobs(userId, { limit: 200 });
      jobs.splice(0, jobs.length, ...refreshed);
    }
    const deadLetter = jobs.filter((job) => job.status === "dead_letter").length;
    const stalePending = jobs.filter(
      (job) =>
        (job.status === "pending" || job.status === "running") &&
        isOrphanedAutomationJob(job, { nowMs: now.getTime() }),
    ).length;
    if (deadLetter > 0) {
      await raiseAutomationAlertSafe(store, userId, {
        alertKey: "automation_jobs_dead_letter",
        severity: "warning",
        title: "Automation jobs need a retry",
        message: `${deadLetter} automation ${deadLetter === 1 ? "job is" : "jobs are"} dead-lettered. Retry them from the Automation page after fixing the cause.`,
        metadata: { count: deadLetter },
      });
    } else {
      await resolveAutomationAlertSafe(
        store,
        userId,
        "automation_jobs_dead_letter",
      );
    }
    if (stalePending > 0) {
      await raiseAutomationAlertSafe(store, userId, {
        alertKey: "automation_jobs_stale_pending",
        severity: "warning",
        title: "Automation jobs are stuck",
        message: `${stalePending} automation ${stalePending === 1 ? "job has" : "jobs have"} been stuck pending or past its lease for more than 5 minutes.`,
        metadata: { count: stalePending },
      });
    } else {
      await resolveAutomationAlertSafe(
        store,
        userId,
        "automation_jobs_stale_pending",
      );
    }
  } catch {
    // Best-effort alerting; never break the queue tick.
  }
}

async function listScheduledHistories(
  store: DataStore,
  userId: string,
): Promise<SearchHistoryRecord[]> {
  const history = await store.listSearchHistory(
    userId,
    RECENT_SCHEDULED_HISTORY_LIMIT,
    0,
  );
  return history.filter((item) => item.parameters.schedule === true);
}

async function drainHistoryAnalysis(
  ctx: ScheduleContext,
  userId: string,
  historyId: string,
  deadlineMs: number,
  automationDeadlineMs: number,
  automationState: AutomationSendState,
): Promise<{ done: boolean; processed: number }> {
  let processed = 0;
  let done = false;
  for (;;) {
    const remaining = deadlineMs - ctx.now().getTime();
    if (remaining <= 0) break;
    const batch = await processSearchAnalysisBatch(userId, historyId, {
      store: ctx.store,
      budgetMs: remaining,
      minItemBudgetMs: MIN_ANALYSIS_ITEM_BUDGET_MS,
      leaseMs: 120_000,
      now: () => ctx.now().getTime(),
      automation: {
        trigger: ctx.trigger,
        allowDisabledSchedule: true,
        deadlineAt: automationDeadlineMs,
        state: automationState,
      },
    });
    if (!batch) {
      done = true;
      break;
    }
    processed += batch.processed;
    if (batch.done) {
      done = true;
      break;
    }
    if (batch.deferred || batch.processed === 0) break;
  }
  if (!done) {
    const refreshed = await ctx.store.getSearchHistory(userId, historyId);
    done = refreshed ? !isActiveHistory(refreshed) : true;
  }
  return { done, processed };
}

function buildScheduleSearchInput(
  schedule: Pick<
    SearchSchedule,
    "goal" | "keywords" | "source" | "language" | "limit" | "communityIds"
  >,
  now: Date,
  communityIds: readonly ThreadsCommunityId[] = schedule.communityIds ?? [],
) {
  const limits = getSearchLimits();
  // Scheduled automation should find current buying signals, not years-old posts
  // that accumulate stale matches. Use the same inclusive WIB 7-day window as
  // the search form's "1 week" preset.
  const freshnessWindow = getQuickSearchDateRange("1w", now);
  return searchSchema.parse({
    goal: schedule.goal || undefined,
    keywords: schedule.keywords,
    source: schedule.source,
    limit: Math.min(schedule.limit, limits.maxResults),
    language: schedule.language,
    dateFrom: freshnessWindow.dateFrom,
    dateTo: freshnessWindow.dateTo,
    analyze: true,
    communityIds: communityIds.length > 0 ? [...communityIds] : undefined,
  });
}

async function resolveScheduleCommunityIds(
  schedule: Pick<SearchSchedule, "source" | "communityIds">,
  ctx: ScheduleContext,
  userId: string,
): Promise<ThreadsCommunityId[]> {
  const explicit = schedule.communityIds ?? [];
  if (explicit.length > 0) return explicit;
  if (schedule.source !== "ckelepel_threads") return [];
  // Legacy/empty owner schedules default to every allowlisted community.
  // Non-owners and failed owner lookups stay fail-closed with no communities.
  try {
    const user = await ctx.store.getUser(userId);
    return isThreadsHomeFeedOwner(user) ? defaultThreadsCommunityIds() : [];
  } catch {
    return [];
  }
}

async function ensureRelevantLeads(
  ctx: ScheduleContext,
  userId: string,
  schedule: Pick<SearchSchedule, "goal" | "keywords">,
  histories: SearchHistoryRecord[],
  deadlineMs: number,
): Promise<{
  newLeads: number;
  errors: string[];
  incomplete: boolean;
}> {
  let newLeads = 0;
  const errors: string[] = [];
  let incomplete = false;
  const knownLeadPostIds = new Set<string>();
  try {
    for (const lead of await ctx.store.listLeads(userId)) {
      knownLeadPostIds.add(lead.postId);
    }
  } catch (error) {
    errors.push(
      safeErrorMessage(error, "Could not load existing leads for the schedule."),
    );
  }
  outer: for (const history of histories) {
    if (ctx.now().getTime() >= deadlineMs) {
      incomplete = true;
      break;
    }
    let items: SearchResultItem[];
    try {
      items = await ctx.store.getSearchHistoryResults(userId, history.id);
    } catch (error) {
      errors.push(
        safeErrorMessage(error, "Could not load scheduled search results."),
      );
      continue;
    }
    for (const item of items) {
      if (ctx.now().getTime() >= deadlineMs) {
        incomplete = true;
        break outer;
      }
      if (!isInScheduleFreshnessWindow(item.post.publishedAt, ctx.now())) {
        continue;
      }
      if (!item.analysis?.isRelevant) continue;
      if (
        !analysisMatchesScheduleGoal(
          item.analysis,
          effectiveGoalForSchedule(schedule),
        )
      ) {
        continue;
      }
      if (knownLeadPostIds.has(item.post.id)) continue;
      try {
        await saveLeadForUser(userId, item.post.id, item.analysis.id, {
          store: ctx.store,
        });
        knownLeadPostIds.add(item.post.id);
        newLeads += 1;
      } catch (error) {
        errors.push(safeErrorMessage(error, "Could not save a scheduled lead."));
      }
    }
  }
  return { newLeads, errors, incomplete };
}

/**
 * Narrows the reply retry sweep to fresh high-score leads that are actually
 * linked to a schedule-scoped history and carry a positive LLM goal verdict
 * for the current saved goal. This keeps manual leads out of auto-send.
 */
async function findPendingAutomationReplyScope(input: {
  store: DataStore;
  schedule: SearchSchedule;
  histories: SearchHistoryRecord[];
  now: Date;
}): Promise<{ histories: SearchHistoryRecord[]; postIds: Set<string> }> {
  const { store, schedule, histories, now } = input;
  if (histories.length === 0) {
    return { histories: [], postIds: new Set<string>() };
  }
  const leads = await store.listLeads(schedule.userId);
  const leadByPost = new Map(leads.map((lead) => [lead.postId, lead]));
  const candidatePostIds: string[] = [];
  for (const lead of leads) {
    if (!isSendableLeadStatus(lead.status)) continue;
    if (!lead.analysis.isRelevant) continue;
    if (
      !analysisMatchesScheduleGoal(
        lead.analysis,
        effectiveGoalForSchedule(schedule),
      )
    ) {
      continue;
    }
    if (lead.analysis.score < AUTO_REPLY_MIN_SCORE) continue;
    if (!isInScheduleFreshnessWindow(lead.post.publishedAt, now)) continue;
    if (!isThreadsReplyTarget(lead.post)) continue;
    candidatePostIds.push(lead.postId);
  }
  if (candidatePostIds.length === 0) {
    return { histories: [], postIds: new Set<string>() };
  }
  const links = await store.findSearchResultHistoryLinks(
    schedule.userId,
    histories.map((history) => history.id),
    candidatePostIds,
  );
  const historyById = new Map(histories.map((history) => [history.id, history]));
  const postIds = new Set<string>();
  const historyIds = new Set<string>();
  for (const link of links) {
    const history = historyById.get(link.historyId);
    const lead = leadByPost.get(link.postId);
    if (!history || !lead) continue;
    postIds.add(link.postId);
    historyIds.add(link.historyId);
  }
  return {
    histories: histories.filter((history) => historyIds.has(history.id)),
    postIds,
  };
}

async function sendScheduledReplies(
  ctx: ScheduleContext,
  schedule: SearchSchedule,
  histories: SearchHistoryRecord[],
  deadlineMs: number,
  state: AutomationSendState,
  candidatePostIds?: ReadonlySet<string>,
): Promise<{ blockedReasons: string[] }> {
  if (!schedule.autoReply) {
    return { blockedReasons: [] };
  }
  if (!isThreadsConfigured()) {
    return {
      blockedReasons: [
        "Auto-send is enabled, but sending replies is currently unavailable, so replies were not sent.",
      ],
    };
  }
  const remainingCandidates =
    candidatePostIds === undefined ? null : new Set(candidatePostIds);
  if (remainingCandidates && remainingCandidates.size === 0) {
    return { blockedReasons: [] };
  }

  outer: for (const history of histories) {
    if (state.replied >= state.maxReplies || state.halted) break;
    if (remainingCandidates && remainingCandidates.size === 0) break;
    if (ctx.now().getTime() >= deadlineMs) {
      state.incomplete = true;
      break;
    }
    let items: SearchResultItem[];
    try {
      items = await ctx.store.getSearchHistoryResults(
        schedule.userId,
        history.id,
      );
    } catch (error) {
      state.errors.push(
        safeErrorMessage(error, "Could not load scheduled search results."),
      );
      continue;
    }
    for (const item of items) {
      if (state.replied >= state.maxReplies) break outer;
      if (state.halted) break outer;
      if (remainingCandidates && remainingCandidates.size === 0) break outer;
      if (ctx.now().getTime() >= deadlineMs) {
        state.incomplete = true;
        break outer;
      }
      if (remainingCandidates && !remainingCandidates.has(item.post.id)) {
        continue;
      }
      // A running item is being analyzed and immediately auto-sent by the
      // batch worker; skip it here to avoid a duplicate concurrent send.
      if (
        item.analysisStatus === "running" ||
        item.analysisStatus === "pending"
      ) {
        continue;
      }
      if (!isInScheduleFreshnessWindow(item.post.publishedAt, ctx.now())) {
        continue;
      }
      if (!item.analysis?.isRelevant) continue;
      if (
        !analysisMatchesScheduleGoal(
          item.analysis,
          effectiveGoalForSchedule(schedule),
        )
      ) {
        continue;
      }
      // Auto-send is reserved for High priority leads (score 75+). Lower-scoring
      // relevant posts still become leads for manual review and follow-up.
      if (item.analysis.score < AUTO_REPLY_MIN_SCORE) continue;

      const outcome = await sendAutomatedReplyForScheduledItem({
        store: ctx.store,
        userId: schedule.userId,
        history,
        item,
        schedule,
        trigger: ctx.trigger,
        allowDisabledSchedule: true,
        now: ctx.now,
        deadlineAt: deadlineMs,
      });
      recordAutomationOutcome(state, outcome);
      if (
        remainingCandidates &&
        outcome.kind !== "incomplete" &&
        outcome.kind !== "global_error"
      ) {
        remainingCandidates.delete(item.post.id);
      }
      if (outcome.kind === "incomplete" || outcome.kind === "global_error") {
        break outer;
      }
    }
  }

  return { blockedReasons: [] };
}

async function runOneSchedule(
  input: SearchSchedule,
  ctx: ScheduleContext,
  budgetMs = ctx.scheduleBudgetMs,
): Promise<ScheduleRunResult> {
  const schedule = searchScheduleSchema.parse({
    enabled: input.enabled,
    goal: input.goal,
    keywords: input.keywords,
    source: input.source,
    language: input.language,
    limit: input.limit,
    autoReply: input.autoReply,
    maxRepliesPerRun: input.maxRepliesPerRun,
    communityIds: input.communityIds ?? [],
  });
  const userId = input.userId;
  const scheduleForRun: SearchSchedule = { ...input, ...schedule };
  const effectiveCommunityIds = await resolveScheduleCommunityIds(
    scheduleForRun,
    ctx,
    userId,
  );
  const automationState = createAutomationSendState(
    schedule.maxRepliesPerRun,
  );
  const startedAt = ctx.now();
  const deadlineMs = startedAt.getTime() + budgetMs;
  const analysisDeadlineMs =
    deadlineMs - (schedule.autoReply ? REPLY_RESERVE_MS : 0);
  let fetchedCount = 0;
  let leadsSavedCount = 0;
  let repliedCount = 0;
  let analysisPending = false;
  let searchHistoryId: string | null = null;
  const errors: string[] = [];

  let discoveryJobId: string | null = null;
  try {
    const queued = await ctx.store.enqueueAutomationJob({
      userId,
      type: "discovery",
      dedupeKey: `discovery:${userId}:${scheduleForRun.updatedAt || "default"}:${Math.floor(startedAt.getTime() / AUTOMATION_INTERVAL_MS)}`,
      maxAttempts: 3,
      availableAt: startedAt.toISOString(),
      payload: { trigger: ctx.trigger },
    });
    if (queued.status === "pending" || queued.status === "running") {
      const claimed = await ctx.store.claimAutomationJob({
        userId,
        types: ["discovery"],
        jobId: queued.id,
        nowIso: startedAt.toISOString(),
        leaseExpiresAt: new Date(
          startedAt.getTime() + Math.max(budgetMs, 60_000) + 60_000,
        ).toISOString(),
      });
      if (claimed) discoveryJobId = claimed.id;
    }
  } catch {
    // Durable job bookkeeping is best effort and must not block the sweep.
  }
  const finishDiscoveryJob = async (errorMessage: string | null) => {
    if (!discoveryJobId) return;
    try {
      if (errorMessage) {
        await ctx.store.failAutomationJob(userId, discoveryJobId, {
          error: errorMessage,
        });
      } else {
        await ctx.store.completeAutomationJob(userId, discoveryJobId);
      }
    } catch {
      // Best effort.
    }
  };

  try {
    await recoverOrphanedAutomationJobsForUser({
      store: ctx.store,
      userId,
      now: ctx.now,
      deadlineAt: analysisDeadlineMs,
      trigger: ctx.trigger,
      state: automationState,
    });
    let histories = await listScheduledHistories(ctx.store, userId);
    const active = histories.find(isActiveHistory);

    if (active) {
      searchHistoryId = active.id;
      const drained = await drainHistoryAnalysis(
        ctx,
        userId,
        active.id,
        analysisDeadlineMs,
        deadlineMs,
        automationState,
      );
      if (!drained.done) analysisPending = true;
    }

    // Discovery is decoupled from the analysis backlog: drain what fits in the
    // budget, then still start a new search when enough time remains so queued
    // analyses never stop fresh posts from being discovered. Leave at least one
    // analysis slot after discovery so fresh top posts can be classified (and
    // replied to) inside this run instead of always deferring to the queue.
    let queuedNewHistoryId: string | null = null;
    const searchDeadlineMs = Math.min(
      schedule.autoReply
        ? deadlineMs - SEARCH_REPLY_RESERVE_MS
        : deadlineMs,
      analysisDeadlineMs - SEARCH_ANALYSIS_RESERVE_MS,
    );
    if (
      ctx.now().getTime() < deadlineMs - MIN_SEARCH_START_BUDGET_MS &&
      ctx.now().getTime() < searchDeadlineMs
    ) {
      const searchStart = ctx.now();
      const rotationSeed = Math.floor(searchStart.getTime() / AUTOMATION_INTERVAL_MS);
      // runSearch and connectors compare deadlines against the real clock, so
      // translate the scheduler's remaining budget onto Date.now(). Reserve
      // time after discovery for saving leads and sending pending replies.
      const searchDeadlineAt =
        Date.now() + Math.max(0, searchDeadlineMs - searchStart.getTime());
      const outcome = await runSearch(
        userId,
        buildScheduleSearchInput(
          schedule,
          searchStart,
          effectiveCommunityIds,
        ),
        {
          store: ctx.store,
          connector: ctx.connector,
          homeFeedConnector: ctx.homeFeedConnector,
          communityConnector: ctx.communityConnector,
          scheduled: true,
          rotationSeed,
          deadlineAt: searchDeadlineAt,
        },
      );
      fetchedCount = outcome.items.length;
      searchHistoryId = outcome.history.id;
      histories = [
        outcome.history,
        ...histories.filter((item) => item.id !== outcome.history.id),
      ];
      if (outcome.status === "queued" || outcome.status === "running") {
        queuedNewHistoryId = outcome.history.id;
      }
    }

    histories = await listScheduledHistories(ctx.store, userId);
    const scopedHistories = histories.filter((history) =>
      historyMatchesScheduleScope(schedule, history),
    );
    const leadDeadlineMs = schedule.autoReply
      ? deadlineMs - MIN_REPLY_SEND_BUDGET_MS
      : deadlineMs;
    const leadResult = await ensureRelevantLeads(
      ctx,
      userId,
      schedule,
      scopedHistories,
      leadDeadlineMs,
    );
    errors.push(...leadResult.errors);
    if (leadResult.incomplete) {
      errors.push(
        "Some leads will be saved automatically as analysis continues.",
      );
    }

    // Send replies for already-analyzed leads before draining the freshly
    // queued analysis. The new analysis would otherwise consume the AI quota
    // and leave no budget to reply to the saved backlog.
    const replyResult = await sendScheduledReplies(
      ctx,
      scheduleForRun,
      scopedHistories,
      deadlineMs,
      automationState,
    );

    if (queuedNewHistoryId) {
      if (ctx.now().getTime() < analysisDeadlineMs) {
        const drained = await drainHistoryAnalysis(
          ctx,
          userId,
          queuedNewHistoryId,
          analysisDeadlineMs,
          deadlineMs,
          automationState,
        );
        if (!drained.done) analysisPending = true;
      } else {
        analysisPending = true;
      }
    }

    leadsSavedCount = automationState.leadsSaved + leadResult.newLeads;
    repliedCount = automationState.replied;
    errors.push(...automationState.errors);
    if (automationState.incomplete) {
      errors.push(
        "Auto-reply continues automatically as more posts finish analyzing.",
      );
    }
    if (
      automationState.replied === 0 &&
      automationState.errors.length === 0
    ) {
      const firstBlocked =
        replyResult.blockedReasons[0] ??
        [...automationState.blockedReasons][0];
      if (firstBlocked) errors.push(firstBlocked);
    }
    if (analysisPending) {
      errors.push(
        "Some analyses are still queued and will continue automatically in the background.",
      );
    }

    const status: SearchScheduleRunStatus =
      errors.length > 0 ? "partial" : "success";
    const errorMessage = joinErrors(errors);
    const analysisOnlyDeferral =
      status === "partial" && errors.every(isAnalysisDeferralNote);
    let analysisProgress: AnalysisProgressSnapshot | null = null;
    if (searchHistoryId) {
      try {
        analysisProgress = summarizeAnalysisProgress(
          await ctx.store.getSearchHistoryResults(userId, searchHistoryId),
        );
      } catch {
        analysisProgress = null;
      }
    }
    const backlogRemaining = analysisProgress
      ? Math.max(0, analysisProgress.total - analysisProgress.completed)
      : 0;
    const backlogEtaMs =
      analysisPending && backlogRemaining > 0
        ? estimateAnalysisBacklogEtaMs(backlogRemaining)
        : null;
    const finishedAt = ctx.now();
    await ctx.store.updateSearchScheduleRun(userId, {
      lastRunAt: finishedAt.toISOString(),
      lastRunStatus: status,
      lastRunError: errorMessage,
      lastFetchedCount: fetchedCount,
      lastRepliedCount: repliedCount,
    });
    await saveScheduleRun(ctx, { ...schedule, userId }, {
      status,
      startedAt,
      finishedAt,
      fetchedCount,
      leadsSavedCount,
      repliedCount,
      analysisPending,
      searchHistoryId,
      errorMessage,
    });
    await finishDiscoveryJob(null);
    await recordAutomationEventSafe(ctx.store, userId, {
      kind: "scheduled_search_run",
      level: analysisOnlyDeferral
        ? "info"
        : status === "partial"
          ? "warning"
          : "info",
      message: analysisOnlyDeferral
        ? `Background analysis continues (${analysisProgress?.completed ?? 0}/${analysisProgress?.total ?? 0} analyzed${
            backlogEtaMs !== null
              ? `, about ${formatBacklogEta(backlogEtaMs)} remaining`
              : ""
          }).`
        : errorMessage
          ? `Automation run finished with notes: ${errorMessage}`
          : "Scheduled automation run completed.",
      metadata: {
        trigger: ctx.trigger,
        status,
        fetchedCount,
        leadsSavedCount,
        repliedCount,
        analysisPending,
        analysisOnlyDeferral,
        ...(analysisProgress
          ? {
              completed: analysisProgress.completed,
              total: analysisProgress.total,
            }
          : {}),
        ...(backlogEtaMs !== null
          ? { backlogRemaining, backlogEtaMs }
          : {}),
      },
    });
    await resolveAutomationAlertSafe(
      ctx.store,
      userId,
      "scheduled_search_failed",
    );
    return {
      userId,
      status,
      fetchedCount,
      leadsSavedCount,
      repliedCount,
      analysisPending,
      errorMessage: errorMessage ?? undefined,
    };
  } catch (error) {
    const message = safeErrorMessage(error, "Scheduled search failed.");
    const finishedAt = ctx.now();
    try {
      await ctx.store.updateSearchScheduleRun(userId, {
        lastRunAt: finishedAt.toISOString(),
        lastRunStatus: "failed",
        lastRunError: message,
        lastFetchedCount: fetchedCount,
        lastRepliedCount: repliedCount,
      });
    } catch {
      // Best-effort persistence; the summary below still reports the failure.
    }
    await saveScheduleRun(ctx, { ...schedule, userId }, {
      status: "failed",
      startedAt,
      finishedAt,
      fetchedCount,
      leadsSavedCount,
      repliedCount,
      analysisPending,
      searchHistoryId,
      errorMessage: message,
    });
    await finishDiscoveryJob(message);
    await recordAutomationEventSafe(ctx.store, userId, {
      kind: "scheduled_search_run",
      level: "error",
      message,
      metadata: { trigger: ctx.trigger, status: "failed" },
    });
    await raiseAutomationAlertSafe(ctx.store, userId, {
      alertKey: "scheduled_search_failed",
      severity: "error",
      title: "Automation run failed",
      message,
      metadata: { trigger: ctx.trigger },
    });
    return {
      userId,
      status: "failed",
      fetchedCount,
      leadsSavedCount,
      repliedCount,
      analysisPending,
      errorMessage: message,
    };
  }
}

export async function runSearchSchedule(
  schedule: SearchSchedule,
  options: RunScheduleOptions = {},
): Promise<ScheduleRunResult> {
  const store = options.store ?? (await getAdminStore());
  const budgetMs = Math.max(
    1_000,
    options.budgetMs ?? DEFAULT_SCHEDULE_RUN_BUDGET_MS,
  );
  return runOneSchedule(
    schedule,
    {
      store,
      connector: options.connector,
      homeFeedConnector: options.homeFeedConnector,
      communityConnector: options.communityConnector,
      now: options.now ?? (() => new Date()),
      scheduleBudgetMs: budgetMs,
      trigger: options.trigger ?? "hourly",
    },
    budgetMs,
  );
}

/**
 * Scheduled automation sweep: each enabled schedule runs its goal/keywords
 * search every 20 minutes, analyzes fresh posts, saves relevant leads, and optionally sends
 * reply drafts to eligible live Threads posts scoring 75 or higher using the
 * connected account.
 */
export async function runScheduledSearches(
  options: RunScheduledSearchesOptions = {},
): Promise<ScheduledSearchSummary> {
  const store = options.store ?? (await getAdminStore());
  const schedules =
    options.schedules ?? (await store.listEnabledSearchSchedules());
  const sweepBudgetMs = Math.max(
    1_000,
    options.budgetMs ?? DEFAULT_SCHEDULE_RUN_BUDGET_MS,
  );
  const ctx: ScheduleContext = {
    store,
    connector: options.connector,
    homeFeedConnector: options.homeFeedConnector,
    communityConnector: options.communityConnector,
    now: options.now ?? (() => new Date()),
    scheduleBudgetMs: sweepBudgetMs,
    trigger: "hourly",
  };
  const sweepDeadlineMs = ctx.now().getTime() + sweepBudgetMs;
  const results: ScheduleRunResult[] = [];
  for (const schedule of schedules) {
    const remainingMs = sweepDeadlineMs - ctx.now().getTime();
    if (remainingMs < 1_000) {
      const message =
        "Skipped because the automation time budget was reached. This schedule will retry on the next scheduled run.";
      const startedAt = ctx.now();
      try {
        await store.updateSearchScheduleRun(schedule.userId, {
          lastRunAt: startedAt.toISOString(),
          lastRunStatus: "failed",
          lastRunError: message,
          lastFetchedCount: 0,
          lastRepliedCount: 0,
        });
      } catch {
        // Best-effort persistence; the sweep still reports the skipped run.
      }
      await saveScheduleRun(ctx, schedule, {
        status: "failed",
        startedAt,
        finishedAt: ctx.now(),
        fetchedCount: 0,
        leadsSavedCount: 0,
        repliedCount: 0,
        analysisPending: false,
        searchHistoryId: null,
        errorMessage: message,
      });
      results.push({
        userId: schedule.userId,
        status: "failed",
        fetchedCount: 0,
        leadsSavedCount: 0,
        repliedCount: 0,
        analysisPending: false,
        errorMessage: message,
      });
      continue;
    }
    try {
      results.push(
        await runOneSchedule(
          schedule,
          ctx,
          Math.min(sweepBudgetMs, remainingMs),
        ),
      );
    } catch (error) {
      const message = safeErrorMessage(
        error,
        "Scheduled search failed for this user.",
      );
      const startedAt = ctx.now();
      await saveScheduleRun(ctx, schedule, {
        status: "failed",
        startedAt,
        finishedAt: ctx.now(),
        fetchedCount: 0,
        leadsSavedCount: 0,
        repliedCount: 0,
        analysisPending: false,
        searchHistoryId: null,
        errorMessage: message,
      });
      results.push({
        userId: schedule.userId,
        status: "failed",
        fetchedCount: 0,
        leadsSavedCount: 0,
        repliedCount: 0,
        analysisPending: false,
        errorMessage: message,
      });
    }
  }
  return {
    schedulesChecked: schedules.length,
    schedulesSucceeded: results.filter((item) => item.status === "success")
      .length,
    schedulesPartial: results.filter((item) => item.status === "partial")
      .length,
    schedulesFailed: results.filter((item) => item.status === "failed").length,
    totalFetched: results.reduce((sum, item) => sum + item.fetchedCount, 0),
    totalReplied: results.reduce((sum, item) => sum + item.repliedCount, 0),
    results,
  };
}

/**
 * Frequent queue worker (wired every minute through pg_cron) that drains
 * pending scheduled analyses between scheduled sweeps. It uses the same
 * lease-protected batch path as the scheduled sweep, so qualifying leads are
 * auto-replied the moment their classification completes instead of waiting
 * for the next scheduled run. The schedule sweep still starts new searches and
 * records run history; this worker only finishes already-queued analyses.
 */
export async function runScheduledAnalysisQueue(
  options: RunScheduledQueueOptions = {},
): Promise<ScheduledQueueSummary> {
  const store = options.store ?? (await getAdminStore());
  const schedules =
    options.schedules ?? (await store.listEnabledSearchSchedules());
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const budgetMs = Math.max(
    1_000,
    options.budgetMs ?? DEFAULT_QUEUE_DRAIN_BUDGET_MS,
  );
  const deadlineMs = startedAt.getTime() + budgetMs;
  const analysisDeadlineMs = deadlineMs - REPLY_RESERVE_MS;
  const results: ScheduledQueueHistoryResult[] = [];
  let totalProcessed = 0;
  let totalPending = 0;
  let totalReplied = 0;

  outer: for (const schedule of schedules) {
    if (now().getTime() >= analysisDeadlineMs) break;
    let repliedBefore = 0;
    if (schedule.autoReply) {
      try {
        repliedBefore = await store.countAutomationSentReplies(
          schedule.userId,
          "hourly",
        );
      } catch {
        repliedBefore = 0;
      }
    }

    // Surface stuck/dead-lettered work before recovery clears stale pending
    // rows so the operator can see that the queue needed intervention.
    await alertForQueueHealth({ store, userId: schedule.userId, now: now() });
    try {
      await recoverOrphanedAutomationJobsForUser({
        store,
        userId: schedule.userId,
        now,
        deadlineAt: analysisDeadlineMs,
        trigger: "hourly",
      });
    } catch {
      // Recovery is best effort; normal queue processing still continues.
    }

    let histories: SearchHistoryRecord[];
    try {
      histories = await listScheduledHistories(store, schedule.userId);
    } catch (error) {
      results.push({
        userId: schedule.userId,
        historyId: "",
        processed: 0,
        remaining: 0,
        done: false,
        replied: 0,
        errors: [
          safeErrorMessage(
            error,
            "Could not load scheduled search histories.",
          ),
        ],
      });
      continue;
    }
    const scopedHistories = histories.filter((history) =>
      historyMatchesScheduleScope(schedule, history),
    );

    // Retry already-analyzed qualifying leads before spending the minute's AI
    // quota on new analyses. This recovers replies whose immediate send ran
    // out of time or was starved by the shared AI rate limiter.
    let skipAnalysesForReplyPriority = false;
    const replyReconciledHistories: SearchHistoryRecord[] = [];
    if (
      schedule.autoReply &&
      isThreadsConfigured() &&
      now().getTime() < analysisDeadlineMs
    ) {
      try {
        const replyState = await loadScheduledAutomationSendState({
          store,
          schedule,
          nowMs: now().getTime(),
        });
        if (
          replyState.maxReplies > 0 &&
          replyState.replied < replyState.maxReplies
        ) {
          const pending = await findPendingAutomationReplyScope({
            store,
            schedule,
            histories: scopedHistories,
            now: now(),
          });
          if (pending.postIds.size > 0) {
            const replyCtx: ScheduleContext = {
              store,
              now,
              scheduleBudgetMs: budgetMs,
              trigger: "hourly",
            };
            const repliedBeforeSend = replyState.replied;
            await sendScheduledReplies(
              replyCtx,
              schedule,
              pending.histories,
              deadlineMs,
              replyState,
              pending.postIds,
            );
            if (replyState.replied > repliedBeforeSend) {
              replyReconciledHistories.push(...pending.histories);
            }
            if (replyState.incomplete || replyState.halted) {
              // Do not let new analysis requests push the shared rate-limit
              // window forward while a reply is still waiting for a slot.
              skipAnalysesForReplyPriority = true;
            }
          }
        }
      } catch {
        // Best effort; the next minute tick will retry pending replies.
      }
    }

    const active = skipAnalysesForReplyPriority
      ? []
      : scopedHistories.filter(isActiveHistory);
    for (const history of active) {
      const remainingMs = analysisDeadlineMs - now().getTime();
      if (remainingMs <= 0) break outer;
      try {
        const batch = await processSearchAnalysisBatch(
          schedule.userId,
          history.id,
          {
            store,
            budgetMs: remainingMs,
            minItemBudgetMs: MIN_ANALYSIS_ITEM_BUDGET_MS,
            leaseMs: 120_000,
            now: () => now().getTime(),
            automation: {
              trigger: "hourly",
              allowDisabledSchedule: true,
              deadlineAt: deadlineMs,
            },
          },
        );
        if (!batch) continue;
        totalProcessed += batch.processed;
        totalPending += batch.remaining;
        results.push({
          userId: schedule.userId,
          historyId: history.id,
          processed: batch.processed,
          remaining: batch.remaining,
          done: batch.done,
          replied: 0,
          errors: [],
        });
        if (batch.done && batch.processed > 0) {
          const progress = summarizeAnalysisProgress(batch.items);
          await recordAutomationEventSafe(store, schedule.userId, {
            kind: "scheduled_analysis_completed",
            level: batch.history.status === "partial" ? "warning" : "info",
            message:
              batch.history.status === "partial"
                ? "Background analysis finished with failed posts. Review the search results to retry them."
                : `Background analysis finished automatically for ${batch.processed} queued ${
                    batch.processed === 1 ? "post" : "posts"
                  }.`,
            metadata: {
              historyId: history.id,
              processed: batch.processed,
              status: batch.history.status,
              completed: progress.completed,
              total: progress.total,
              ...(batch.backlogEtaMs !== null
                ? { backlogEtaMs: batch.backlogEtaMs }
                : {}),
            },
          });
        }
      } catch (error) {
        results.push({
          userId: schedule.userId,
          historyId: history.id,
          processed: 0,
          remaining: 0,
          done: false,
          replied: 0,
          errors: [
            safeErrorMessage(
              error,
              "Could not continue the queued scheduled analysis.",
            ),
          ],
        });
      }
    }

    if (schedule.autoReply) {
      let repliedAfter = repliedBefore;
      try {
        repliedAfter = await store.countAutomationSentReplies(
          schedule.userId,
          "hourly",
        );
      } catch {
        repliedAfter = repliedBefore;
      }
      const replied = Math.max(0, repliedAfter - repliedBefore);
      if (replied > 0) {
        totalReplied += replied;
        // Attribute this invocation's sends to the first history processed for
        // this schedule; the per-history breakdown is informational only.
        const target = results.find(
          (item) => item.userId === schedule.userId && item.errors.length === 0,
        );
        if (target) target.replied = replied;
      }
    }

    // Background analyses and retry replies performed here belong to the
    // schedule run that queued them, so refresh that run's stored metrics.
    for (const history of replyReconciledHistories) {
      await reconcileScheduleRunsForHistory({
        store,
        userId: schedule.userId,
        history,
        includeResolved: true,
      });
    }
    await reconcilePendingScheduleRunsForUser({
      store,
      userId: schedule.userId,
    });
  }

  return {
    schedulesChecked: schedules.length,
    historiesProcessed: results.filter((item) => item.processed > 0).length,
    totalProcessed,
    totalPending,
    totalReplied,
    results,
  };
}
