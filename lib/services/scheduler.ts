import "server-only";
import { randomUUID } from "node:crypto";
import type { AuthorizedDataConnector } from "@/lib/connectors";
import {
  AUTO_REPLY_MIN_SCORE,
  type SearchHistoryRecord,
  type SearchResultItem,
  type SearchSchedule,
  type SearchScheduleRunStatus,
  type SearchScheduleRunTrigger,
} from "@/lib/domain";
import { getSearchLimits, isThreadsConfigured } from "@/lib/env";
import { getQuickSearchDateRange } from "@/lib/search-date-range";
import { getAdminStore } from "@/lib/store";
import type { DataStore } from "@/lib/store/types";
import { searchScheduleSchema, searchSchema } from "@/lib/validation";
import {
  createAutomationSendState,
  historyMatchesScheduleScope,
  isInScheduleFreshnessWindow,
  matchesScheduleGoalStrictly,
  recordAutomationOutcome,
  sendAutomatedReplyForScheduledItem,
  type AutomationSendState,
} from "./automation-reply";
import { saveLeadForUser } from "./leads";
import { processSearchAnalysisBatch, runSearch } from "./search";

/** Stay safely inside the route's 60 second max duration. */
export const DEFAULT_SCHEDULE_RUN_BUDGET_MS = 40_000;
/** Background analysis drain budget; leaves headroom under the 60s route limit. */
export const DEFAULT_QUEUE_DRAIN_BUDGET_MS = 45_000;
const MIN_SEARCH_START_BUDGET_MS = 20_000;
const REPLY_RESERVE_MS = 12_000;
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
  now?: () => Date;
  budgetMs?: number;
  /** Whether the execution came from the hourly sweep or a manual run. */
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
    // Run history must never break the hourly sweep or auto-send state.
  }
}

function isActiveHistory(history: SearchHistoryRecord): boolean {
  return (
    history.completedAt === null ||
    history.status === "queued" ||
    history.status === "running"
  );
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
      minItemBudgetMs: 0,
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
    "goal" | "keywords" | "source" | "language" | "limit"
  >,
  now: Date,
) {
  const limits = getSearchLimits();
  // Hourly automation should find current buying signals, not years-old posts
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
  });
}

async function ensureRelevantLeads(
  ctx: ScheduleContext,
  userId: string,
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
      if (!matchesScheduleGoalStrictly(history, item)) continue;
      try {
        const existing = await ctx.store.findLeadByPost(userId, item.post.id);
        if (existing) continue;
        await saveLeadForUser(userId, item.post.id, item.analysis.id, {
          store: ctx.store,
        });
        newLeads += 1;
      } catch (error) {
        errors.push(safeErrorMessage(error, "Could not save a scheduled lead."));
      }
    }
  }
  return { newLeads, errors, incomplete };
}

async function sendScheduledReplies(
  ctx: ScheduleContext,
  schedule: SearchSchedule,
  histories: SearchHistoryRecord[],
  deadlineMs: number,
  state: AutomationSendState,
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

  outer: for (const history of histories) {
    if (state.replied >= state.maxReplies || state.halted) break;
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
      if (ctx.now().getTime() >= deadlineMs) {
        state.incomplete = true;
        break outer;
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
      if (!matchesScheduleGoalStrictly(history, item)) continue;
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
  });
  const userId = input.userId;
  const scheduleForRun: SearchSchedule = { ...input, ...schedule };
  const automationState = createAutomationSendState(
    schedule.maxRepliesPerRun,
  );
  const startedAt = ctx.now();
  const deadlineMs = startedAt.getTime() + budgetMs;
  let fetchedCount = 0;
  let leadsSavedCount = 0;
  let repliedCount = 0;
  let analysisPending = false;
  let searchHistoryId: string | null = null;
  const errors: string[] = [];

  try {
    let histories = await listScheduledHistories(ctx.store, userId);
    const active = histories.find(isActiveHistory);

    if (active) {
      searchHistoryId = active.id;
      const analysisDeadline =
        deadlineMs - (schedule.autoReply ? REPLY_RESERVE_MS : 0);
      const drained = await drainHistoryAnalysis(
        ctx,
        userId,
        active.id,
        analysisDeadline,
        deadlineMs,
        automationState,
      );
      if (!drained.done) analysisPending = true;
    }

    // Discovery is decoupled from the analysis backlog: drain what fits in the
    // budget, then still start a new search when enough time remains so queued
    // analyses never stop fresh posts from being discovered.
    if (ctx.now().getTime() < deadlineMs - MIN_SEARCH_START_BUDGET_MS) {
      const searchStart = ctx.now();
      const rotationSeed = Math.floor(searchStart.getTime() / 3_600_000);
      // runSearch and connectors compare deadlines against the real clock, so
      // translate the scheduler's remaining budget onto Date.now().
      const searchDeadlineAt =
        Date.now() + Math.max(0, deadlineMs - searchStart.getTime());
      const outcome = await runSearch(
        userId,
        buildScheduleSearchInput(schedule, searchStart),
        {
          store: ctx.store,
          connector: ctx.connector,
          homeFeedConnector: ctx.homeFeedConnector,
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
        const analysisDeadline =
          deadlineMs - (schedule.autoReply ? REPLY_RESERVE_MS : 0);
        const drained = await drainHistoryAnalysis(
          ctx,
          userId,
          outcome.history.id,
          analysisDeadline,
          deadlineMs,
          automationState,
        );
        if (!drained.done) analysisPending = true;
      }
    }

    histories = await listScheduledHistories(ctx.store, userId);
    const scopedHistories = histories.filter((history) =>
      historyMatchesScheduleScope(schedule, history),
    );
    const leadResult = await ensureRelevantLeads(
      ctx,
      userId,
      scopedHistories,
      deadlineMs,
    );
    leadsSavedCount = automationState.leadsSaved + leadResult.newLeads;
    errors.push(...leadResult.errors);
    if (leadResult.incomplete) {
      errors.push(
        "Some leads will be saved automatically as analysis continues.",
      );
    }

    const replyResult = await sendScheduledReplies(
      ctx,
      scheduleForRun,
      scopedHistories,
      deadlineMs,
      automationState,
    );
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
      now: options.now ?? (() => new Date()),
      scheduleBudgetMs: budgetMs,
      trigger: options.trigger ?? "hourly",
    },
    budgetMs,
  );
}

/**
 * Hourly automation sweep: each enabled schedule runs its goal/keywords
 * search, analyzes fresh posts, saves relevant leads, and optionally sends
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
        "Skipped because the hourly automation time budget was reached. This schedule will retry on the next hourly run.";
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
 * pending scheduled analyses between hourly sweeps. It uses the same
 * lease-protected batch path as the hourly sweep, so qualifying leads are
 * auto-replied the moment their classification completes instead of waiting
 * for the next hour. The hourly sweep still starts new searches and records
 * run history; this worker only finishes already-queued analyses.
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
    const active = histories.filter(
      (history) =>
        isActiveHistory(history) &&
        historyMatchesScheduleScope(schedule, history),
    );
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
            minItemBudgetMs: 0,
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
