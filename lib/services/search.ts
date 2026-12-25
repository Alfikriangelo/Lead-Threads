import "server-only";
import { AiError, AI_PROMPT_VERSION, analyzePost, planSearch } from "@/lib/ai";
import {
  applyContentAwareGuards,
  prefilterNonRelevant,
} from "@/lib/ai/heuristic";
import {
  ConnectorError,
  getConnector,
  type AuthorizedDataConnector,
} from "@/lib/connectors";
import type {
  ConnectorDiagnostic,
  ConnectorPost,
  ConnectorSearchResult,
} from "@/lib/connectors/types";
import { decryptSecret } from "@/lib/crypto";
import {
  ApiError,
  connectorErrorResponse,
} from "@/lib/api";
import {
  sortByPublishedAtDesc,
  summarizeSearchAnalysis,
  type AnalysisStatus,
  type LearnedPreferences,
  type SearchAnalysisMetrics,
  type SearchHistoryRecord,
  type SearchParameters,
  type SearchResultItem,
  type SearchSource,
  type SearchStatus,
} from "@/lib/domain";
import {
  getAiAnalysisCapPerSearch,
  getAiRequestTimeoutMs,
  getSearchCandidateLimit,
  getSearchLimits,
  getThreadsConfig,
  isThreadsConfigured,
} from "@/lib/env";
import {
  calibrateAnalysisWithLearning,
  partitionSuppressedPosts,
} from "@/lib/learning";
import { recordMetric } from "@/lib/observability";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { filterSearchResultsByCriteria } from "@/lib/search-plan";
import { getStore } from "@/lib/store";
import type {
  ClaimedSearchResultAnalysis,
  DataStore,
  SearchHistoryResultInput,
} from "@/lib/store/types";
import type { SearchInput } from "@/lib/validation";
import { savePostAnalysis } from "./analysis";
import {
  createAutomationSendState,
  handleScheduledAnalysisItem,
  historyMatchesScheduleScope,
  type ImmediateAutomationContext,
  type ScheduledAutomationOptions,
} from "./automation-reply";
import { loadThreadsHomeFeedCookieForSearch } from "./threads-home-feed";

export type SearchOutcome = {
  history: SearchHistoryRecord;
  source: SearchSource;
  status: SearchStatus;
  items: SearchResultItem[];
  hasMore: boolean;
  nextCursor: string | null;
  note: string | null;
  diagnostics: ConnectorDiagnostic[];
  metrics: SearchAnalysisMetrics;
};

export type SearchAnalysisSummary = {
  history: SearchHistoryRecord;
  items: SearchResultItem[];
  metrics: SearchAnalysisMetrics;
};

/** Upper bound for one analysis batch endpoint invocation (Vercel route maxDuration 60s). */
export const ANALYSIS_BATCH_MAX_DURATION_SECONDS = 60;
/** Leaves headroom under maxDuration so a response is always flushed. */
export const DEFAULT_ANALYSIS_BATCH_BUDGET_MS = 45_000;
/** A running item can be reclaimed after this lease expires. */
const ANALYSIS_ITEM_LEASE_MS = 120_000;
/** Floor for the default minimum remaining budget before claiming an item. */
const ANALYSIS_MIN_ITEM_BUDGET_FLOOR_MS = 10_000;
/** Extra room for an immediate auto-reply within the route's 60s maxDuration. */
const AUTOMATION_SEND_DEADLINE_HEADROOM_MS = 12_000;

export type ProcessSearchAnalysisOptions = {
  /** Wall-clock budget for this invocation; defaults to 45s. */
  budgetMs?: number;
  /** Minimum remaining budget required before claiming another item. */
  minItemBudgetMs?: number;
  /** Lease duration for a claimed item. */
  leaseMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Storage override for trusted scheduled jobs. */
  store?: DataStore;
  /** Scheduler-provided context for immediate auto-send after classification. */
  automation?: ScheduledAutomationOptions;
};

export type SearchAnalysisBatchResult = SearchAnalysisSummary & {
  /** Items claimed and processed during this invocation. */
  processed: number;
  /** Items still pending or running after this invocation. */
  remaining: number;
  /** True when no pending or running items remain. */
  done: boolean;
  /** True when an item was released back to pending to respect the budget. */
  deferred: boolean;
};

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message.replace(/\s+/g, " ").trim().slice(0, 300);
  }
  return fallback;
}

function errorCode(error: unknown): string {
  if (error instanceof ConnectorError) {
    return connectorErrorResponse(error.code).code;
  }
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  if (error instanceof ApiError) return error.code;
  return "SEARCH_FAILED";
}

function analysisFailureCode(error: unknown): string {
  if (error instanceof AiError) {
    return `AI_${error.code.toUpperCase()}`;
  }
  return "AI_ANALYSIS_FAILED";
}

function effectiveAnalysisStatus(item: SearchResultItem): AnalysisStatus {
  return (
    item.analysisStatus ??
    (item.analysis ? "completed" : item.analysisError ? "failed" : "pending")
  );
}

function applyAnalysisFilters(
  items: SearchResultItem[],
  parameters: SearchParameters,
): SearchResultItem[] {
  let results = items;
  if (parameters.category) {
    results = results.filter(
      (item) => item.analysis?.classification === parameters.category,
    );
  }
  if (parameters.analysisStatus === "relevant") {
    results = results.filter((item) => item.analysis?.isRelevant === true);
  } else if (parameters.analysisStatus === "not_relevant") {
    results = results.filter((item) => item.analysis?.isRelevant === false);
  }
  // Manual searches keep every analyzed post visible (looser goal filtering)
  // while scheduled searches stay strictly filtered to the saved goal so
  // auto-send only targets matching posts.
  if (parameters.plan && parameters.schedule === true) {
    results = filterSearchResultsByCriteria(results, parameters.plan.criteria);
  }
  return results;
}

/**
 * Ranks fresh candidate posts so the limited AI analysis budget is spent on
 * the most promising posts first instead of merely the first N returned.
 */
function prioritizePostsForAnalysis(
  posts: ConnectorPost[],
  parameters: SearchParameters,
): Set<number> {
  const include = (parameters.plan?.criteria.includeKeywords ?? []).map(
    (keyword) => keyword.toLowerCase(),
  );
  const exclude = (parameters.plan?.criteria.excludeKeywords ?? []).map(
    (keyword) => keyword.toLowerCase(),
  );
  const targetIntents = new Set(parameters.plan?.criteria.intents ?? []);
  const scored = posts.map((post, index) => {
    const content = post.content.toLowerCase();
    const prefiltered = prefilterNonRelevant({
      content: post.content,
      authorIdentifier: post.authorIdentifier,
      publishedAt: post.publishedAt,
    });
    // A null prefilter result means the post is a potential lead candidate.
    // Clearly non-leads only stay competitive when their detected intent is
    // exactly what this plan is looking for (e.g. hiring posts for a job goal).
    let score = 0;
    if (!prefiltered) {
      score += 60;
    } else if (
      prefiltered.postIntent &&
      targetIntents.has(prefiltered.postIntent)
    ) {
      score += 60;
    }
    let includeMatches = 0;
    for (const keyword of include) {
      if (keyword && content.includes(keyword)) includeMatches += 1;
    }
    score += Math.min(40, includeMatches * 10);
    for (const keyword of exclude) {
      if (keyword && content.includes(keyword)) score -= 30;
    }
    const engagement = post.engagement;
    if (engagement) {
      score += Math.min(
        10,
        Math.floor(
          ((engagement.likes ?? 0) +
            (engagement.replies ?? 0) * 2 +
            (engagement.reposts ?? 0) * 2) /
            5,
        ),
      );
    }
    return { index, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const cap = getAiAnalysisCapPerSearch();
  return new Set(scored.slice(0, cap).map((entry) => entry.index));
}

function parseNumericCursor(cursor: string | undefined): number | null {
  if (cursor === undefined) return 0;
  const trimmed = cursor.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function resolveNextCursor(options: {
  connectorResult: {
    posts: ConnectorPost[];
    hasMore: boolean;
    nextCursor?: string;
  };
  supportsPagination: boolean;
  inputCursor: string | undefined;
  sourcePosts: ConnectorPost[];
  candidateLimit: number;
}): string | null {
  const {
    connectorResult,
    supportsPagination,
    inputCursor,
    sourcePosts,
    candidateLimit,
  } = options;
  if (!supportsPagination) return null;
  const connectorPosts = connectorResult.posts;
  if (connectorPosts.length === 0) {
    return connectorResult.hasMore ? (connectorResult.nextCursor ?? null) : null;
  }
  const startOffset = parseNumericCursor(inputCursor);
  if (startOffset === null) {
    // Opaque connector cursors can only be advanced as a whole page.
    return connectorResult.nextCursor ?? null;
  }
  if (sourcePosts.length > 0) {
    // Advance from the last consumed post in the connector's own order. The
    // connector cursor is an offset into that order, while stored results are
    // sorted by publish date; using the raw connector index avoids skipping
    // unconsumed candidates that share the fetched batch.
    const consumedIds = new Set(
      sourcePosts.map((post) => post.externalPostId),
    );
    let lastConsumedIndex = -1;
    for (let index = 0; index < connectorPosts.length; index += 1) {
      const post = connectorPosts[index];
      if (consumedIds.has(post.externalPostId)) lastConsumedIndex = index;
    }
    if (lastConsumedIndex >= 0) {
      const hasUnconsumed = lastConsumedIndex + 1 < connectorPosts.length;
      if (
        hasUnconsumed ||
        connectorResult.hasMore ||
        connectorResult.nextCursor !== undefined
      ) {
        return String(startOffset + lastConsumedIndex + 1);
      }
      return null;
    }
  }
  const nextOffset = startOffset + connectorPosts.length;
  if (connectorResult.hasMore || connectorPosts.length >= candidateLimit) {
    return String(nextOffset);
  }
  return null;
}

function toResultInput(item: SearchResultItem): SearchHistoryResultInput {
  return {
    postId: item.post.id,
    analysisStatus: effectiveAnalysisStatus(item),
    analysisErrorCode: item.analysisErrorCode ?? null,
    analysisErrorMessage: item.analysisError ?? null,
    analysisAttempts: item.analysisAttempts ?? 0,
  };
}

export function isSearchAnalysisActive(
  userId: string,
  historyId: string,
): boolean {
  // Leases in the database are the source of truth; this helper only remains
  // for backwards compatibility with callers that expect the old export.
  void userId;
  void historyId;
  return false;
}

async function resetRetryableResults(
  store: DataStore,
  userId: string,
  historyId: string,
  nowIso: string,
): Promise<number> {
  const items = await store.getSearchHistoryResults(userId, historyId);
  let reset = 0;
  for (const item of items) {
    if (item.analysis) continue;
    const status = effectiveAnalysisStatus(item);
    const lease = item.analysisLeaseExpiresAt;
    const staleRunning = status === "running" && (!lease || lease <= nowIso);
    if (status === "failed" || staleRunning) {
      await store.updateSearchResultStatus(userId, historyId, item.post.id, {
        analysisStatus: "pending",
        analysisErrorCode: null,
        analysisErrorMessage: null,
        leaseExpiresAt: null,
      });
      reset += 1;
    }
  }
  return reset;
}

async function processClaimedItem(
  store: DataStore,
  userId: string,
  historyId: string,
  claimed: ClaimedSearchResultAnalysis,
  deadlineAt: number,
  learningPreferences: LearnedPreferences | null,
  automation: ImmediateAutomationContext | null,
): Promise<boolean> {
  const { item, attempts } = claimed;
  const post = item.post;
  try {
    const existing = await store.getAnalysisByPost(userId, post.id);
    if (existing) {
      if (automation) {
        try {
          await handleScheduledAnalysisItem({
            store,
            userId,
            item: { ...item, analysis: existing },
            context: automation,
          });
        } catch {
          recordMetric("automation_immediate_send_failed_total");
        }
      }
      await store.updateSearchResultStatus(userId, historyId, post.id, {
        analysisStatus: "completed",
        analysisErrorCode: null,
        analysisErrorMessage: null,
        analysisAttempts: attempts,
        leaseExpiresAt: null,
      });
      return false;
    }

    recordMetric("analysis_attempts_total");
    const analysisInput = {
      content: post.content,
      authorIdentifier: post.authorIdentifier,
      publishedAt: post.publishedAt,
    };
    // Save provider quota for posts that might be leads: obvious non-leads are
    // classified locally with the deterministic heuristic before any AI call.
    const prefiltered = prefilterNonRelevant(analysisInput);
    if (prefiltered) {
      const calibrated = applyContentAwareGuards(
        calibrateAnalysisWithLearning(
          prefiltered,
          post.content,
          learningPreferences,
        ),
        post.content,
      );
      if (!calibrated.isRelevant) {
        await savePostAnalysis(store, userId, post.id, calibrated, {
          modelProvider: "demo-heuristic",
          modelName: "heuristic",
          promptVersion: AI_PROMPT_VERSION,
        });
        await store.updateSearchResultStatus(userId, historyId, post.id, {
          analysisStatus: "completed",
          analysisErrorCode: null,
          analysisErrorMessage: null,
          analysisAttempts: attempts,
          leaseExpiresAt: null,
        });
        recordMetric("analysis_prefilter_local_total");
        recordMetric("analysis_completed_total");
        return false;
      }
    }

    const { analysis, modelProvider, modelName, promptVersion } =
      await analyzePost(analysisInput, {
        groqDeps: { deadlineAt },
        learningPreferences,
      });
    const savedAnalysis = await savePostAnalysis(store, userId, post.id, analysis, {
      modelProvider,
      modelName,
      promptVersion,
    });
    if (automation) {
      try {
        await handleScheduledAnalysisItem({
          store,
          userId,
          item: { ...item, analysis: savedAnalysis },
          context: automation,
        });
      } catch {
        recordMetric("automation_immediate_send_failed_total");
      }
    }
    await store.updateSearchResultStatus(userId, historyId, post.id, {
      analysisStatus: "completed",
      analysisErrorCode: null,
      analysisErrorMessage: null,
      analysisAttempts: attempts,
      leaseExpiresAt: null,
    });
    recordMetric("analysis_completed_total");
    return false;
  } catch (error) {
    const code = analysisFailureCode(error);
    const message = errorMessage(error, "AI analysis failed for this post.");
    // A timeout caused by this invocation's own budget is not a real provider
    // failure. Release the item back to pending so the next batch resumes it
    // without forcing the user to click Retry.
    const budgetExhausted =
      code === "AI_TIMEOUT" &&
      ((error instanceof AiError && error.deadlineExhausted) ||
        Date.now() >= deadlineAt - 2_000);
    await store.updateSearchResultStatus(userId, historyId, post.id, {
      analysisStatus: budgetExhausted ? "pending" : "failed",
      analysisErrorCode: budgetExhausted ? null : code,
      analysisErrorMessage: budgetExhausted ? null : message,
      analysisAttempts: attempts,
      leaseExpiresAt: null,
    });
    if (budgetExhausted) {
      recordMetric("analysis_deferred_total");
      return true;
    }
    recordMetric("analysis_failed_total");
    recordMetric(`analysis_failed_${code.toLowerCase()}_total`);
    return false;
  }
}

async function buildImmediateAutomationContext(input: {
  store: DataStore;
  userId: string;
  history: SearchHistoryRecord;
  automation?: ScheduledAutomationOptions;
  now: () => number;
  analysisDeadlineAt: number;
}): Promise<ImmediateAutomationContext | null> {
  if (input.history.parameters.schedule !== true) return null;
  const schedule = await input.store.getSearchSchedule(input.userId);
  if (!schedule) return null;
  if (!historyMatchesScheduleScope(schedule, input.history)) return null;

  const trigger = input.automation?.trigger ?? "hourly";
  let state = input.automation?.state;
  if (!state) {
    state = createAutomationSendState(schedule.maxRepliesPerRun);
    const nowMs = input.now();
    const lastRunMs = schedule.lastRunAt
      ? Date.parse(schedule.lastRunAt)
      : Number.NaN;
    let alreadySent = 0;
    if (Number.isFinite(lastRunMs) && lastRunMs <= nowMs && schedule.lastRunAt) {
      alreadySent =
        Math.max(0, schedule.lastRepliedCount) +
        (await input.store.countAutomationSentRepliesSince(
          input.userId,
          schedule.lastRunAt,
        ));
    } else {
      alreadySent = await input.store.countAutomationSentRepliesSince(
        input.userId,
        new Date(nowMs - 60 * 60_000).toISOString(),
      );
    }
    state.replied = Math.min(state.maxReplies, alreadySent);
  }

  return {
    history: input.history,
    schedule,
    trigger,
    allowDisabledSchedule: input.automation?.allowDisabledSchedule ?? false,
    now: () => new Date(input.now()),
    deadlineAt:
      input.automation?.deadlineAt ??
      input.analysisDeadlineAt + AUTOMATION_SEND_DEADLINE_HEADROOM_MS,
    state,
  };
}

/**
 * Processes one bounded batch of queued AI analyses. Each item is claimed
 * atomically with a lease in the database, so overlapping invocations never
 * analyze the same post twice and interrupted requests are reclaimed after
 * their lease expires. Stop before the route's maxDuration and resume with the
 * next call until `done` is true.
 */
export async function processSearchAnalysisBatch(
  userId: string,
  historyId: string,
  options: ProcessSearchAnalysisOptions = {},
): Promise<SearchAnalysisBatchResult | null> {
  const store = options.store ?? (await getStore());
  const history = await store.getSearchHistory(userId, historyId);
  if (!history) return null;

  if (history.parameters.analyze === false) {
    const items = await store.getSearchHistoryResults(userId, historyId);
    const filtered = applyAnalysisFilters(items, history.parameters);
    if (filtered.length !== items.length) {
      await store.setSearchHistoryResults(
        userId,
        historyId,
        filtered.map(toResultInput),
      );
    }
    const status: SearchStatus = filtered.length === 0 ? "empty" : "completed";
    let updated = history;
    if (
      history.status === "queued" ||
      history.status === "running" ||
      history.completedAt === null
    ) {
      updated =
        (await store.updateSearchHistory(userId, historyId, {
          status,
          resultCount: filtered.length,
          errorMessage: null,
          errorCode: null,
          completedAt: new Date().toISOString(),
        })) ?? history;
    }
    return {
      history: updated,
      items: filtered,
      metrics: summarizeSearchAnalysis(filtered),
      processed: 0,
      remaining: 0,
      done: true,
      deferred: false,
    };
  }

  const learningPreferences =
    (await store.getUserLearningProfile(userId))?.preferences ?? null;
  const now = options.now ?? Date.now;
  const budgetMs = Math.max(
    0,
    options.budgetMs ?? DEFAULT_ANALYSIS_BATCH_BUDGET_MS,
  );
  const leaseMs = Math.max(1_000, options.leaseMs ?? ANALYSIS_ITEM_LEASE_MS);
  // Only start an item when enough budget remains for a full provider attempt
  // (the configured AI timeout), clamped so small test budgets never claim.
  const defaultMinItemBudgetMs = Math.min(
    getAiRequestTimeoutMs(),
    Math.max(ANALYSIS_MIN_ITEM_BUDGET_FLOOR_MS, budgetMs),
  );
  const minItemBudgetMs = Math.max(
    0,
    options.minItemBudgetMs ?? defaultMinItemBudgetMs,
  );
  const deadlineAt = now() + budgetMs;
  let automationContext: ImmediateAutomationContext | null = null;
  try {
    automationContext = await buildImmediateAutomationContext({
      store,
      userId,
      history,
      automation: options.automation,
      now,
      analysisDeadlineAt: deadlineAt,
    });
  } catch {
    recordMetric("automation_immediate_context_failed_total");
  }

  const current = await store.getSearchHistoryResults(userId, historyId);
  let reconciled = false;
  for (const item of current) {
    if (item.analysis && effectiveAnalysisStatus(item) !== "completed") {
      await store.updateSearchResultStatus(userId, historyId, item.post.id, {
        analysisStatus: "completed",
        analysisErrorCode: null,
        analysisErrorMessage: null,
        analysisAttempts: item.analysisAttempts ?? 0,
        leaseExpiresAt: null,
      });
      reconciled = true;
    }
  }
  const initial = reconciled
    ? await store.getSearchHistoryResults(userId, historyId)
    : current;
  const queuedCount = initial.filter((item) => {
    if (item.analysis) return false;
    const status = effectiveAnalysisStatus(item);
    return status === "pending" || status === "running";
  }).length;
  if (queuedCount > 0 && history.status === "queued") {
    recordMetric("analysis_queue_items_total", queuedCount);
  }

  let processed = 0;
  let deferred = false;
  while (deadlineAt - now() >= minItemBudgetMs) {
    const claimedAt = now();
    const nowIso = new Date(claimedAt).toISOString();
    const leaseExpiresAt = new Date(claimedAt + leaseMs).toISOString();
    const claimed = await store.claimNextSearchResultAnalysis(
      userId,
      historyId,
      leaseExpiresAt,
      nowIso,
    );
    if (!claimed) break;
    processed += 1;
    const itemDeferred = await processClaimedItem(
      store,
      userId,
      historyId,
      claimed,
      deadlineAt,
      learningPreferences,
      automationContext,
    );
    if (itemDeferred) {
      deferred = true;
      break;
    }
  }

  const refreshed = await store.getSearchHistoryResults(userId, historyId);
  const remaining = refreshed.filter((item) => {
    const status = effectiveAnalysisStatus(item);
    return status === "pending" || status === "running";
  }).length;
  const done = remaining === 0;

  if (!done) {
    let updated = history;
    const nextStatus: SearchStatus = processed > 0 ? "running" : history.status;
    if (
      history.status !== nextStatus ||
      history.errorMessage !== null ||
      (history.errorCode ?? null) !== null ||
      (history.completedAt ?? null) !== null
    ) {
      updated =
        (await store.updateSearchHistory(userId, historyId, {
          status: nextStatus,
          errorMessage: null,
          errorCode: null,
          completedAt: null,
        })) ?? history;
    }
    return {
      history: updated,
      items: refreshed,
      metrics: summarizeSearchAnalysis(refreshed),
      processed,
      remaining,
      done: false,
      deferred,
    };
  }

  const filtered = applyAnalysisFilters(refreshed, history.parameters);
  if (filtered.length !== refreshed.length) {
    await store.setSearchHistoryResults(
      userId,
      historyId,
      filtered.map(toResultInput),
    );
  }

  const failures = filtered.filter(
    (item) => effectiveAnalysisStatus(item) === "failed",
  );
  let status: SearchStatus;
  if (filtered.length === 0) {
    status = "empty";
  } else if (failures.length > 0) {
    status = "partial";
  } else {
    status = "completed";
  }

  let errorMessage: string | null = null;
  let errorCode: string | null = null;
  if (status === "partial") {
    const rateLimited = failures.some(
      (item) => item.analysisErrorCode === "AI_RATE_LIMIT",
    );
    errorCode = rateLimited ? "AI_RATE_LIMIT" : "AI_ANALYSIS_PARTIAL";
    const reason = rateLimited
      ? " because the AI provider is rate limiting requests"
      : "";
    errorMessage = `AI analysis failed for ${failures.length} of ${filtered.length} ${
      filtered.length === 1 ? "post" : "posts"
    }${reason}. Retry failed analyses to try again.`;
  }

  const updated = await store.updateSearchHistory(userId, historyId, {
    status,
    resultCount: filtered.length,
    errorMessage,
    errorCode,
    completedAt: new Date(now()).toISOString(),
  });
  recordMetric(`search_analysis_${status}_total`);
  return {
    history: updated ?? history,
    items: filtered,
    metrics: summarizeSearchAnalysis(filtered),
    processed,
    remaining: 0,
    done: true,
    deferred,
  };
}

export type ProcessNextSearchAnalysisOptions = ProcessSearchAnalysisOptions & {
  /** Skip the history currently open in SearchResultsSection. */
  excludeHistoryId?: string;
};

export type NextSearchAnalysisBatchResult = {
  history: SearchHistoryRecord | null;
  processed: number;
  remaining: number;
  done: boolean;
  /** True when another queued/running history remains after this batch. */
  hasActive: boolean;
};

/**
 * Resumes the newest queued/running search history that is not currently being
 * watched in the results view. Used by the workspace background resumer so
 * searches abandoned mid-analysis no longer stay stuck on "Analyzing...".
 */
export async function processNextSearchAnalysisBatch(
  userId: string,
  options: ProcessNextSearchAnalysisOptions = {},
): Promise<NextSearchAnalysisBatchResult> {
  // `deferred` is internal to the batch loop above; callers only care about
  // progress, remaining work, and whether another active history exists.
  const { excludeHistoryId, ...batchOptions } = options;
  const store = await getStore();
  const active = await store.findLatestActiveSearchHistory(
    userId,
    excludeHistoryId,
  );
  if (!active) {
    return {
      history: null,
      processed: 0,
      remaining: 0,
      done: true,
      hasActive: false,
    };
  }

  const batch = await processSearchAnalysisBatch(
    userId,
    active.id,
    batchOptions,
  );
  if (!batch) {
    return {
      history: null,
      processed: 0,
      remaining: 0,
      done: true,
      hasActive: false,
    };
  }
  const next = await store.findLatestActiveSearchHistory(
    userId,
    excludeHistoryId,
  );
  return {
    history: batch.history,
    processed: batch.processed,
    remaining: batch.remaining,
    done: batch.done,
    hasActive: Boolean(next),
  };
}

/**
 * Convenience wrapper that processes the whole queue in one call. Route
 * handlers must use `processSearchAnalysisBatch` instead so each serverless
 * invocation stays inside the platform timeout.
 */
export async function runSearchAnalysis(
  userId: string,
  historyId: string,
  options: { retry?: boolean; store?: DataStore } = {},
): Promise<SearchAnalysisSummary | null> {
  const store = options.store ?? (await getStore());
  const history = await store.getSearchHistory(userId, historyId);
  if (!history) return null;
  if (options.retry === true && history.parameters.analyze !== false) {
    await resetRetryableResults(store, userId, historyId, new Date().toISOString());
  }
  for (let guard = 0; guard < 1_000; guard += 1) {
    const batch = await processSearchAnalysisBatch(userId, historyId, {
      budgetMs: 30 * 60_000,
      minItemBudgetMs: 0,
      leaseMs: 10 * 60_000,
      store,
    });
    if (!batch) return null;
    if (batch.done || batch.deferred || batch.processed === 0) {
      return {
        history: batch.history,
        items: batch.items,
        metrics: batch.metrics,
      };
    }
  }
  const last = await processSearchAnalysisBatch(userId, historyId, { store });
  if (!last) return null;
  return { history: last.history, items: last.items, metrics: last.metrics };
}

/**
 * Marks failed or stale-running analyses ready for retrying. The caller (or
 * the next process batch) drains them; nothing runs in `after()`.
 */
export async function requestSearchAnalysisRetry(
  userId: string,
  historyId: string,
): Promise<{
  history: SearchHistoryRecord;
  eligible: number;
  queued: boolean;
  alreadyRunning: boolean;
}> {
  const store = await getStore();
  const history = await store.getSearchHistory(userId, historyId);
  if (!history) {
    throw new ApiError(
      "NOT_FOUND",
      "Search history record not found.",
      404,
    );
  }
  if (history.parameters.analyze === false) {
    throw new ApiError(
      "ANALYSIS_DISABLED",
      "AI analysis was turned off for this search.",
      409,
    );
  }

  const items = await store.getSearchHistoryResults(userId, historyId);
  const nowIso = new Date().toISOString();
  const activeRunning = items.some(
    (item) =>
      !item.analysis &&
      effectiveAnalysisStatus(item) === "running" &&
      Boolean(item.analysisLeaseExpiresAt) &&
      (item.analysisLeaseExpiresAt as string) > nowIso,
  );
  if (activeRunning) {
    return {
      history,
      eligible: 0,
      queued: true,
      alreadyRunning: true,
    };
  }

  const eligible = items.filter((item) => {
    if (item.analysis) return false;
    const status = effectiveAnalysisStatus(item);
    if (status === "pending" || status === "failed") return true;
    if (status === "running") {
      return (
        !item.analysisLeaseExpiresAt || item.analysisLeaseExpiresAt <= nowIso
      );
    }
    return false;
  }).length;
  if (eligible === 0) {
    return { history, eligible: 0, queued: false, alreadyRunning: false };
  }

  await resetRetryableResults(store, userId, historyId, nowIso);
  const updated = await store.updateSearchHistory(userId, historyId, {
    status: "queued",
    errorMessage: null,
    errorCode: null,
    completedAt: null,
  });
  return {
    history: updated ?? history,
    eligible,
    queued: true,
    alreadyRunning: false,
  };
}

/**
 * Runs a keyword search against an authorized source, stores the returned
 * posts and ordered history results quickly, then queues AI analysis. Posts
 * that already have a successful analysis are reused without calling AI.
 */
export type RunSearchOptions = {
  /** Storage override for trusted scheduled jobs and tests. */
  store?: DataStore;
  /** Connector override for tests and scheduled runs. */
  connector?: AuthorizedDataConnector;
  /** Home-feed connector merged into the combined live Threads source. */
  homeFeedConnector?: AuthorizedDataConnector;
  /** Marks the search as created by the hourly automation schedule. */
  scheduled?: boolean;
  /** Deterministic seed (e.g. current hour) for rotating planner queries. */
  rotationSeed?: number;
  /** Absolute epoch-ms deadline for planning and connector calls. */
  deadlineAt?: number;
};

export async function runSearch(
  userId: string,
  input: SearchInput,
  options: RunSearchOptions = {},
): Promise<SearchOutcome> {
  const store = options.store ?? (await getStore());
  // Live Threads search is unified: public Threads search always runs, and the
  // owner's saved home-feed cookie adds home-feed posts to the same search.
  // Legacy threads_home_feed inputs behave exactly like the combined source.
  const isLiveThreadsSource =
    input.source === "ckelepel_threads" ||
    input.source === "threads_home_feed";
  const normalizedSource: SearchSource = isLiveThreadsSource
    ? "ckelepel_threads"
    : input.source;
  const connector =
    options.connector ??
    getConnector(isLiveThreadsSource ? "ckelepel_threads" : input.source);
  const homeFeedConnector = isLiveThreadsSource
    ? options.homeFeedConnector ?? getConnector("threads_home_feed")
    : null;

  const parameters: SearchParameters = {
    keywords: input.keywords,
    limit: input.limit,
    analyze: input.analyze,
    language: input.language,
  };
  if (options.scheduled) parameters.schedule = true;
  if (input.goal) parameters.goal = input.goal;
  if (input.dateFrom) parameters.dateFrom = input.dateFrom;
  if (input.dateTo) parameters.dateTo = input.dateTo;
  if (input.category) parameters.category = input.category;
  if (input.analysisStatus && input.analysisStatus !== "all") {
    parameters.analysisStatus = input.analysisStatus;
  }
  if (input.cursor) parameters.cursor = input.cursor;
  const summary = input.goal ?? input.keywords.join(", ");
  let effectiveKeywords = input.keywords;

  const recordHistory = (
    status: SearchStatus,
    resultCount: number,
    message: string | null,
    code: string | null,
    completedAt: string | null = new Date().toISOString(),
  ) =>
    store.createSearchHistory({
      userId,
      dataSource: normalizedSource,
      keyword: summary,
      parameters,
      status,
      resultCount,
      errorMessage: message,
      errorCode: code,
      completedAt,
    });

  let homeFeedCookie: string | undefined;
  let homeFeedSkippedNote: string | null = null;
  if (isLiveThreadsSource && homeFeedConnector) {
    const user = await store.getUser(userId);
    if (isThreadsHomeFeedOwner(user)) {
      try {
        homeFeedCookie = (
          await loadThreadsHomeFeedCookieForSearch({ userId, store })
        ).cookie;
      } catch (error) {
        // The home feed is supplemental. Missing or unreadable cookies must
        // not block public Threads discovery or scheduled runs.
        homeFeedSkippedNote =
          error instanceof ConnectorError && error.code === "not_connected"
            ? "Save your Threads session cookie in Settings to include home-feed posts in this search."
            : `Home-feed posts were skipped: ${errorMessage(
                error,
                "The home feed could not be loaded.",
              )}`;
      }
    }
  }

  if (input.source === "threads" && !isThreadsConfigured()) {
    const message =
      "Threads account connection is unavailable right now. Use Live Threads search instead.";
    await recordHistory("failed", 0, message, "SOURCE_DISABLED");
    recordMetric("search_status_failed_total");
    throw new ConnectorError("disabled", message);
  }
  if (
    (input.dateFrom || input.dateTo) &&
    !connector.capabilities.dateFilters
  ) {
    const message =
      "Date filters are not supported by the selected source. Remove the date filter and try again.";
    await recordHistory("failed", 0, message, "UNSUPPORTED_FILTER");
    recordMetric("search_status_failed_total");
    throw new ApiError("UNSUPPORTED_FILTER", message, 422);
  }
  if (input.cursor && !connector.capabilities.pagination) {
    const message =
      "Pagination is not supported by the selected source. Start a new search instead.";
    await recordHistory("failed", 0, message, "UNSUPPORTED_FILTER");
    recordMetric("search_status_failed_total");
    throw new ApiError("UNSUPPORTED_FILTER", message, 422);
  }
  if (
    !input.goal &&
    input.keywords.length > 1 &&
    !connector.capabilities.multiKeyword
  ) {
    const message =
      "This source does not support multiple keywords in one search.";
    await recordHistory("failed", 0, message, "UNSUPPORTED_FILTER");
    recordMetric("search_status_failed_total");
    throw new ApiError("UNSUPPORTED_FILTER", message, 422);
  }

  let accessToken: string | undefined;

  if (input.source === "threads") {
    const connection = await store.getConnection(userId, "threads");
    if (!connection || connection.connectionStatus === "disconnected") {
      const error = new ConnectorError(
        "not_connected",
        "Connect your Threads account in Settings before searching Threads.",
      );
      await recordHistory("failed", 0, error.message, "SOURCE_NOT_AUTHORIZED");
      recordMetric("search_status_failed_total");
      throw error;
    }
    if (
      connection.connectionStatus === "expired" ||
      (connection.tokenExpiresAt &&
        Date.parse(connection.tokenExpiresAt) <= Date.now())
    ) {
      if (connection.connectionStatus !== "expired") {
        await store.setConnectionStatus(userId, "threads", "expired");
      }
      const error = new ConnectorError(
        "token_expired",
        "Your Threads connection has expired. Reconnect Threads in Settings.",
      );
      await recordHistory("failed", 0, error.message, "SOURCE_NOT_AUTHORIZED");
      recordMetric("search_status_failed_total");
      throw error;
    }
    const { encryptionKey } = getThreadsConfig();
    if (!encryptionKey) {
      const error = new ConnectorError(
        "not_configured",
        "Threads connection is not available right now. Reconnect Threads in Settings and try again.",
      );
      await recordHistory("failed", 0, error.message, "SOURCE_DISABLED");
      recordMetric("search_status_failed_total");
      throw error;
    }
    try {
      accessToken = decryptSecret(connection.accessTokenEncrypted, encryptionKey);
    } catch {
      const error = new ConnectorError(
        "token_expired",
        "Your Threads connection could not be read. Reconnect Threads in Settings.",
      );
      await recordHistory("failed", 0, error.message, "SOURCE_NOT_AUTHORIZED");
      recordMetric("search_status_failed_total");
      throw error;
    }
  }

  if (input.goal) {
    const limits = getSearchLimits();
    const maxQueries = connector.capabilities.multiKeyword
      ? limits.maxKeywords
      : 1;
    const plan = await planSearch(
      {
        goal: input.goal,
        keywords: input.keywords.length > 0 ? input.keywords : undefined,
        maxQueries,
        language: input.language,
        rotationSeed: options.rotationSeed,
      },
      options.deadlineAt === undefined
        ? {}
        : { groqDeps: { deadlineAt: options.deadlineAt } },
    );
    parameters.plan = plan;
    parameters.keywords = plan.queries;
    effectiveKeywords = plan.queries;
    recordMetric("search_with_goal_total");
    if (plan.source === "rules") recordMetric("search_plan_rules_used_total");
  }

  // Fetch a larger candidate pool than the requested result limit so seen and
  // learned-suppressed posts can be skipped without leaving the search short.
  const candidateLimit = getSearchCandidateLimit(input.limit);
  type SourceTaggedPost = ConnectorPost & { originSource: SearchSource };
  type SourceTaggedResult = Omit<ConnectorSearchResult, "posts"> & {
    posts: SourceTaggedPost[];
  };
  let connectorResult: SourceTaggedResult;
  try {
    if (
      options.deadlineAt !== undefined &&
      Date.now() >= options.deadlineAt
    ) {
      throw new ConnectorError(
        "timeout",
        "The search ran out of time. It will continue on the next run.",
      );
    }
    const baseInput = {
      keywords: effectiveKeywords,
      limit: candidateLimit,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      language: input.language,
      cursor: input.cursor,
      deadlineAt: options.deadlineAt,
    };
    if (isLiveThreadsSource && homeFeedConnector && homeFeedCookie) {
      // Combined live Threads search: public Threads search and the owner's
      // home feed run together and merge per-post origin sources.
      const [publicSettled, homeSettled] = await Promise.allSettled([
        connector.search({
          ...baseInput,
          cookie: homeFeedCookie,
        }),
        homeFeedConnector.search({
          ...baseInput,
          cookie: homeFeedCookie,
          ownerAuthorized: true,
        }),
      ]);
      const publicResult =
        publicSettled.status === "fulfilled" ? publicSettled.value : null;
      const homeResult =
        homeSettled.status === "fulfilled" ? homeSettled.value : null;
      if (!publicResult && !homeResult) {
        throw homeSettled.status === "rejected"
          ? homeSettled.reason
          : publicSettled.status === "rejected"
            ? publicSettled.reason
            : new ConnectorError(
                "provider_error",
                "The search could not be completed.",
              );
      }

      const notes: string[] = [];
      const diagnostics: ConnectorDiagnostic[] = [];
      if (!publicResult) {
        notes.push(
          `Public Threads search was unavailable: ${errorMessage(
            publicSettled.status === "rejected"
              ? publicSettled.reason
              : null,
            "The public search could not be completed.",
          )}`,
        );
      } else {
        if (publicResult.note) notes.push(publicResult.note);
        diagnostics.push(...(publicResult.diagnostics ?? []));
      }
      if (!homeResult) {
        notes.push(
          `Home-feed posts were skipped: ${errorMessage(
            homeSettled.status === "rejected" ? homeSettled.reason : null,
            "The home feed could not be loaded.",
          )}`,
        );
      } else {
        if (homeResult.note) notes.push(homeResult.note);
        diagnostics.push(...(homeResult.diagnostics ?? []));
      }

      const tagPosts = (
        result: ConnectorSearchResult | null,
        source: SearchSource,
      ): SourceTaggedPost[] =>
        result
          ? sortByPublishedAtDesc(result.posts, (post) => post.publishedAt).map(
              (post) => ({ ...post, originSource: source }),
            )
          : [];
      // Public results come first so a post returned by both sources keeps the
      // verified public origin and only one stored identity.
      const publicOriginSource: SearchSource =
        connector.source === "threads" ? "threads" : "ckelepel_threads";
      const publicPosts = tagPosts(publicResult, publicOriginSource);
      const homePosts = tagPosts(homeResult, "threads_home_feed");
      const mergedSeen = new Set<string>();
      const merged: SourceTaggedPost[] = [];
      let duplicates = 0;
      for (const post of [...publicPosts, ...homePosts]) {
        if (mergedSeen.has(post.externalPostId)) {
          duplicates += 1;
          continue;
        }
        mergedSeen.add(post.externalPostId);
        merged.push(post);
      }
      if (duplicates > 0) {
        const message = `Merged ${duplicates} duplicate record${
          duplicates === 1 ? "" : "s"
        } across public Threads search and the home feed.`;
        notes.push(message);
        diagnostics.push({ code: "duplicate_record", message });
      }
      connectorResult = {
        posts: sortByPublishedAtDesc(merged, (post) => post.publishedAt),
        hasMore: Boolean(publicResult?.hasMore || homeResult?.hasMore),
        note: notes.length > 0 ? notes.join(" ") : undefined,
        diagnostics:
          diagnostics.length > 0 ? diagnostics.slice(0, 20) : undefined,
      };
    } else {
      const result = await connector.search({
        ...baseInput,
        accessToken,
      });
      connectorResult = {
        ...result,
        posts: result.posts.map((post) => ({
          ...post,
          originSource: normalizedSource,
        })),
      };
      if (homeFeedSkippedNote) {
        connectorResult.note = connectorResult.note
          ? `${connectorResult.note} ${homeFeedSkippedNote}`
          : homeFeedSkippedNote;
      }
    }
  } catch (error) {
    const status: SearchStatus =
      error instanceof ConnectorError && error.code === "rate_limited"
        ? "rate_limited"
        : "failed";
    await recordHistory(
      status,
      0,
      errorMessage(error, "The search could not be completed."),
      errorCode(error),
    );
    recordMetric(`search_status_${status}_total`);
    throw error;
  }

  try {
    const sortedSourcePosts = sortByPublishedAtDesc(
      connectorResult.posts,
      (post) => post.publishedAt,
    );
    // Never show a post twice across searches for the same user: dedupe the
    // connector batch first, then drop posts that already appeared in any
    // previous stored search result. This saves DB writes, scraping follow-up
    // work, and AI inference.
    const batchSeen = new Set<string>();
    const uniqueSourcePosts = sortedSourcePosts.filter((post) => {
      if (batchSeen.has(post.externalPostId)) return false;
      batchSeen.add(post.externalPostId);
      return true;
    });
    const uniqueExternalIds = uniqueSourcePosts.map(
      (post) => post.externalPostId,
    );
    let previouslySeen: Set<string>;
    if (isLiveThreadsSource) {
      // Cross-source dedupe: a post seen under public Threads search (either
      // the live scraper or the Meta keyword API) or the home feed must not
      // reappear under another source.
      const seenSourceSets = await Promise.all(
        (
          [
            "ckelepel_threads",
            "threads",
            "threads_home_feed",
          ] as const satisfies readonly SearchSource[]
        ).map((source) =>
          store.findSeenExternalPostIds(userId, source, uniqueExternalIds),
        ),
      );
      previouslySeen = new Set(seenSourceSets.flatMap((set) => [...set]));
    } else {
      previouslySeen = await store.findSeenExternalPostIds(
        userId,
        normalizedSource,
        uniqueExternalIds,
      );
    }
    const freshSourcePosts = uniqueSourcePosts.filter(
      (post) => !previouslySeen.has(post.externalPostId),
    );
    const skippedSeenCount = uniqueSourcePosts.length - freshSourcePosts.length;
    // Learned negative feedback: suppress new posts similar to examples the
    // user marked not relevant before they are stored or analyzed.
    const learningProfile = await store.getUserLearningProfile(userId);
    const { allowed: allowedSourcePosts, suppressed: suppressedSourcePosts } =
      partitionSuppressedPosts(freshSourcePosts, learningProfile?.preferences);
    const skippedSuppressedCount = suppressedSourcePosts.length;
    const sourcePosts = allowedSourcePosts.slice(0, input.limit);
    const nextCursor = resolveNextCursor({
      connectorResult,
      supportsPagination: connector.capabilities.pagination,
      inputCursor: input.cursor,
      sourcePosts,
      candidateLimit,
    });
    // Fresh allowed candidates beyond the requested limit, unconsumed
    // candidates in the fetched pool, or more raw candidates from the
    // connector mean the user can load another page.
    const hasMore =
      allowedSourcePosts.length > input.limit ||
      connectorResult.hasMore ||
      nextCursor !== null;
    parameters.nextCursor = nextCursor;
    const retrievedFallback = new Date().toISOString();
    const analysisCap = getAiAnalysisCapPerSearch();
    const prioritizedForAnalysis: Set<number> = input.analyze
      ? prioritizePostsForAnalysis(sourcePosts, parameters)
      : new Set<number>();
    const entries: SearchResultItem[] = [];
    let queuedCount = 0;

    for (let index = 0; index < sourcePosts.length; index += 1) {
      const sourcePost = sourcePosts[index];
      const savedPost = await store.upsertPost({
        userId,
        source: sourcePost.originSource,
        externalPostId: sourcePost.externalPostId,
        authorIdentifier: sourcePost.authorIdentifier,
        content: sourcePost.content,
        permalink: sourcePost.permalink,
        publishedAt: sourcePost.publishedAt,
        retrievedAt: sourcePost.retrievedAt || retrievedFallback,
      });

      if (!input.analyze) {
        entries.push({
          post: savedPost,
          analysis: null,
          analysisError: null,
          analysisErrorCode: null,
          analysisStatus: "skipped",
          analysisAttempts: 0,
          leadId: null,
        });
        continue;
      }

      const existing = await store.getAnalysisByPost(userId, savedPost.id);
      if (existing) {
        entries.push({
          post: savedPost,
          analysis: existing,
          analysisError: null,
          analysisErrorCode: null,
          analysisStatus: "completed",
          analysisAttempts: 0,
          leadId: null,
        });
      } else if (!prioritizedForAnalysis.has(index)) {
        entries.push({
          post: savedPost,
          analysis: null,
          analysisError: `AI analysis covers up to ${analysisCap} posts per search.`,
          analysisErrorCode: "ANALYSIS_LIMIT",
          analysisStatus: "skipped",
          analysisAttempts: 0,
          leadId: null,
        });
      } else {
        queuedCount += 1;
        entries.push({
          post: savedPost,
          analysis: null,
          analysisError: null,
          analysisErrorCode: null,
          analysisStatus: "pending",
          analysisAttempts: 0,
          leadId: null,
        });
      }
    }

    const leadList = await store.listLeads(userId);
    const leadByPost = new Map(leadList.map((lead) => [lead.postId, lead.id]));
    const withLeads = (items: SearchResultItem[]): SearchResultItem[] =>
      items.map((item) => ({
        ...item,
        leadId: leadByPost.get(item.post.id) ?? null,
      }));

    let note = connectorResult.note ?? null;
    const appendNote = (text: string) => {
      note = note ? `${note} ${text}` : text;
    };
    if (skippedSeenCount > 0) {
      appendNote(
        `${skippedSeenCount} previously seen ${
          skippedSeenCount === 1 ? "post was" : "posts were"
        } skipped.`,
      );
    }
    if (uniqueSourcePosts.length > 0 && freshSourcePosts.length === 0) {
      appendNote("All matching posts were already returned in earlier searches.");
    }
    if (skippedSuppressedCount > 0) {
      appendNote(
        `${skippedSuppressedCount} ${
          skippedSuppressedCount === 1 ? "post" : "posts"
        } similar to posts you marked not relevant ${
          skippedSuppressedCount === 1 ? "was" : "were"
        } skipped.`,
      );
      if (allowedSourcePosts.length === 0) {
        appendNote(
          "All matching new posts were similar to posts you marked not relevant.",
        );
      }
    }
    if (input.analyze && sourcePosts.length > analysisCap) {
      appendNote(
        `AI analysis was limited to the top ${analysisCap} prioritized results.`,
      );
    }

    if (!input.analyze || queuedCount === 0) {
      const results = withLeads(
        applyAnalysisFilters(entries, parameters),
      );
      const status: SearchStatus =
        results.length === 0 ? "empty" : "completed";
      const history = await recordHistory(status, results.length, null, null);
      await store.setSearchHistoryResults(
        userId,
        history.id,
        results.map(toResultInput),
      );
      recordMetric(`search_status_${status}_total`);
      return {
        history,
        source: normalizedSource,
        status,
        items: results,
        hasMore,
        nextCursor,
        note,
        diagnostics: connectorResult.diagnostics ?? [],
        metrics: summarizeSearchAnalysis(results),
      };
    }

    // Auto-send stays strict to the goal while manual searches keep every
    // analyzed post visible for the user to review.
    const visibleEntries =
      parameters.plan && parameters.schedule === true
        ? filterSearchResultsByCriteria(entries, parameters.plan.criteria)
        : entries;
    const items = withLeads(visibleEntries);
    const history = await recordHistory(
      "queued",
      items.length,
      null,
      null,
      null,
    );
    await store.setSearchHistoryResults(
      userId,
      history.id,
      items.map(toResultInput),
    );
    recordMetric("search_status_queued_total");

    return {
      history,
      source: normalizedSource,
      status: "queued",
      items,
      hasMore,
      nextCursor,
      note,
      diagnostics: connectorResult.diagnostics ?? [],
      metrics: summarizeSearchAnalysis(items),
    };
  } catch (error) {
    await recordHistory(
      "failed",
      0,
      errorMessage(error, "The search could not be completed."),
      errorCode(error),
    );
    recordMetric("search_status_failed_total");
    throw error;
  }
}
