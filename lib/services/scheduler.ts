import "server-only";
import { randomUUID } from "node:crypto";
import { AiError } from "@/lib/ai";
import type { AuthorizedDataConnector } from "@/lib/connectors";
import { ConnectorError } from "@/lib/connectors/types";
import {
  AUTO_REPLY_MIN_SCORE,
  type SearchHistoryRecord,
  type SearchResultItem,
  type SearchSchedule,
  type SearchScheduleRunStatus,
  type SearchScheduleRunTrigger,
} from "@/lib/domain";
import { getSearchLimits, isThreadsConfigured } from "@/lib/env";
import {
  getQuickSearchDateRange,
  isWithinWibDateRange,
} from "@/lib/search-date-range";
import { matchesSearchItemCriteria } from "@/lib/search-plan";
import { getAdminStore } from "@/lib/store";
import type { DataStore } from "@/lib/store/types";
import { searchScheduleSchema, searchSchema } from "@/lib/validation";
import {
  generateDraftReplyForLead,
  getReplySendReadinessForUser,
  saveLeadForUser,
  sendReplyForUser,
} from "./leads";
import { processSearchAnalysisBatch, runSearch } from "./search";

/** Stay safely inside the route's 60 second max duration. */
export const DEFAULT_SCHEDULE_RUN_BUDGET_MS = 40_000;
const MIN_SEARCH_START_BUDGET_MS = 20_000;
const REPLY_RESERVE_MS = 12_000;
const RECENT_SCHEDULED_HISTORY_LIMIT = 100;
const GLOBAL_REPLY_ERROR_CODES = new Set<ConnectorError["code"]>([
  "rate_limited",
  "token_expired",
  "not_connected",
  "not_authorized",
  "not_configured",
  "disabled",
]);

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
  now?: () => Date;
  budgetMs?: number;
  /** Whether the execution came from the hourly sweep or a manual run. */
  trigger?: SearchScheduleRunTrigger;
};

export type RunScheduledSearchesOptions = RunScheduleOptions & {
  schedules?: SearchSchedule[];
};

type ScheduleContext = {
  store: DataStore;
  connector?: AuthorizedDataConnector;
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

function normalizeScheduleScope(value: string | undefined | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeScopeKeywords(keywords: readonly string[] | undefined): string[] {
  return [
    ...new Set(
      (keywords ?? [])
        .map((keyword) => normalizeScheduleScope(keyword))
        .filter(Boolean),
    ),
  ].sort();
}

/**
 * Scope hourly work to the schedule's current goal (or keywords when no goal
 * is set). Changing the goal must not auto-send replies to older searches
 * that were planned for a different goal.
 */
function historyMatchesScheduleScope(
  schedule: Pick<SearchSchedule, "goal" | "keywords">,
  history: SearchHistoryRecord,
): boolean {
  const scheduleGoal = normalizeScheduleScope(schedule.goal);
  if (scheduleGoal) {
    return normalizeScheduleScope(history.parameters.goal) === scheduleGoal;
  }
  if (normalizeScheduleScope(history.parameters.goal)) return false;
  const scheduleKeywords = normalizeScopeKeywords(schedule.keywords);
  const historyKeywords = normalizeScopeKeywords(history.parameters.keywords);
  return (
    scheduleKeywords.length > 0 &&
    scheduleKeywords.join("\u0000") === historyKeywords.join("\u0000")
  );
}

function isSendableLeadStatus(status: string): boolean {
  return status !== "Contacted" && status !== "Converted" && status !== "Not Interested";
}

/**
 * Older scheduled histories may still contain posts fetched before the fresh
 * 7-day window existed. Never save or auto-send those stale posts.
 */
function isInScheduleFreshnessWindow(
  publishedAt: string | null | undefined,
  now: Date,
): boolean {
  const { dateFrom, dateTo } = getQuickSearchDateRange("1w", now);
  return isWithinWibDateRange(publishedAt, dateFrom, dateTo);
}

/**
 * Auto-send stays strict: a post must satisfy the goal plan criteria even if a
 * historical scheduled search was stored before strict filtering was enforced.
 */
function matchesScheduleGoalStrictly(
  history: SearchHistoryRecord,
  item: SearchResultItem,
): boolean {
  const plan = history.parameters.plan;
  if (!plan) return true;
  return matchesSearchItemCriteria(item, plan.criteria);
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
  schedule: Pick<
    SearchSchedule,
    "userId" | "autoReply" | "maxRepliesPerRun"
  >,
  histories: SearchHistoryRecord[],
  deadlineMs: number,
): Promise<{
  replied: number;
  errors: string[];
  blockedReasons: string[];
  incomplete: boolean;
}> {
  if (!schedule.autoReply) {
    return { replied: 0, errors: [], blockedReasons: [], incomplete: false };
  }
  if (!isThreadsConfigured()) {
    return {
      replied: 0,
      errors: [],
      blockedReasons: [
        "Auto-send is enabled, but sending replies is currently unavailable, so replies were not sent.",
      ],
      incomplete: false,
    };
  }

  let replied = 0;
  const errors: string[] = [];
  const blockedReasons = new Set<string>();
  let incomplete = false;

  outer: for (const history of histories) {
    let items: SearchResultItem[];
    try {
      items = await ctx.store.getSearchHistoryResults(schedule.userId, history.id);
    } catch (error) {
      errors.push(
        safeErrorMessage(error, "Could not load scheduled search results."),
      );
      continue;
    }
    for (const item of items) {
      if (!isInScheduleFreshnessWindow(item.post.publishedAt, ctx.now())) {
        continue;
      }
      if (!item.analysis?.isRelevant) continue;
      if (!matchesScheduleGoalStrictly(history, item)) continue;
      // Auto-send is reserved for High priority leads (score 75+). Lower-scoring
      // relevant posts still become leads for manual review and follow-up.
      if (item.analysis.score < AUTO_REPLY_MIN_SCORE) continue;
      if (replied >= schedule.maxRepliesPerRun) break outer;
      if (ctx.now().getTime() >= deadlineMs) {
        incomplete = true;
        break outer;
      }

      const lead = await ctx.store.findLeadByPost(schedule.userId, item.post.id);
      if (!lead) continue;
      const detail = await ctx.store.getLeadDetail(schedule.userId, lead.id);
      if (!detail) continue;
      if (detail.replies.some((reply) => Boolean(reply.sentAt))) continue;
      if (!isSendableLeadStatus(detail.status)) continue;

      const readiness = await getReplySendReadinessForUser(
        schedule.userId,
        item.post,
        { store: ctx.store },
      );
      if (!readiness.ready) {
        if (readiness.postSendable && readiness.reason) {
          blockedReasons.add(readiness.reason);
        }
        continue;
      }

      try {
        const draft =
          detail.replies.find((reply) => !reply.sentAt) ??
          (await generateDraftReplyForLead(schedule.userId, lead.id, {
            store: ctx.store,
            deadlineAt: deadlineMs,
          }));
        if (ctx.now().getTime() >= deadlineMs) {
          incomplete = true;
          break outer;
        }
        await sendReplyForUser(
          schedule.userId,
          draft.id,
          draft.generatedContent,
          {
            store: ctx.store,
            now: ctx.now,
            deadlineAt: deadlineMs,
            sendSource:
              ctx.trigger === "hourly"
                ? "hourly_automation"
                : "manual_automation",
          },
        );
        replied += 1;
        try {
          await ctx.store.updateLead(schedule.userId, lead.id, {
            status: "Contacted",
          });
        } catch {
          // The reply was already published; a failed status update must not
          // trigger a duplicate send on the next run.
        }
      } catch (error) {
        if (
          ctx.now().getTime() >= deadlineMs ||
          (error instanceof AiError && error.deadlineExhausted)
        ) {
          incomplete = true;
          break outer;
        }
        errors.push(
          safeErrorMessage(error, "Could not send an automated reply."),
        );
        if (
          error instanceof ConnectorError &&
          GLOBAL_REPLY_ERROR_CODES.has(error.code)
        ) {
          break outer;
        }
      }
    }
  }

  return {
    replied,
    errors,
    blockedReasons: [...blockedReasons],
    incomplete,
  };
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
      );
      if (!drained.done) analysisPending = true;
    }

    if (
      !analysisPending &&
      ctx.now().getTime() < deadlineMs - MIN_SEARCH_START_BUDGET_MS
    ) {
      const searchStart = ctx.now();
      const rotationSeed = Math.floor(searchStart.getTime() / 3_600_000);
      const outcome = await runSearch(
        userId,
        buildScheduleSearchInput(schedule, searchStart),
        {
          store: ctx.store,
          connector: ctx.connector,
          scheduled: true,
          rotationSeed,
          deadlineAt: deadlineMs,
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
    leadsSavedCount = leadResult.newLeads;
    errors.push(...leadResult.errors);
    if (leadResult.incomplete) {
      errors.push("Some leads will be saved on the next hourly run.");
    }

    const replyResult = await sendScheduledReplies(
      ctx,
      { ...input, ...schedule },
      scopedHistories,
      deadlineMs,
    );
    repliedCount = replyResult.replied;
    errors.push(...replyResult.errors);
    if (replyResult.incomplete) {
      errors.push("Auto-reply continues on the next hourly run.");
    }
    if (
      replyResult.replied === 0 &&
      replyResult.errors.length === 0 &&
      replyResult.blockedReasons.length > 0
    ) {
      errors.push(replyResult.blockedReasons[0]);
    }
    if (analysisPending) {
      errors.push(
        "Some analyses are still queued and will continue on the next hourly run.",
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
