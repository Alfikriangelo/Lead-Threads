import "server-only";
import { AiError, AI_PROMPT_VERSION, analyzePost, planSearch } from "@/lib/ai";
import {
  applyContentAwareGuards,
  prefilterNonRelevant,
} from "@/lib/ai/heuristic";
import {
  ConnectorError,
  getConnector,
  ThreadsCommunityConnector,
  type AuthorizedDataConnector,
} from "@/lib/connectors";
import type {
  ConnectorDiagnostic,
  ConnectorPost,
  ConnectorSearchResult,
} from "@/lib/connectors/types";
import { scoreQueryRelevance } from "@/lib/connectors/query-terms";
import { decryptSecret } from "@/lib/crypto";
import {
  ApiError,
  connectorErrorResponse,
} from "@/lib/api";
import {
  normalizeThreadsCommunityIds,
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
  type ThreadsCommunityId,
} from "@/lib/domain";
import {
  MAX_SEARCH_CANDIDATE_LIMIT,
  getAiAnalysisCapPerSearch,
  getAiRateLimitConfig,
  getAiRequestTimeoutMs,
  getSearchCandidateLimit,
  getSearchLimits,
  getThreadsConfig,
  isThreadsConfigured,
} from "@/lib/env";
import {
  calibrateAnalysisWithLearning,
  partitionSuppressedPosts,
  scoreLearnedPreferenceText,
} from "@/lib/learning";
import { recordMetric } from "@/lib/observability";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { getStore } from "@/lib/store";
import { buildSearchResultPage } from "@/lib/search-results-page";
import type {
  ClaimedSearchResultAnalysis,
  DataStore,
  SearchHistoryResultInput,
  SearchResultListQuery,
  SearchResultPageResult,
} from "@/lib/store/types";
import type { SearchInput } from "@/lib/validation";
import {
  analysisNeedsReanalysisForGoal,
  goalContextForParameters,
  type GoalAnalysisContext,
} from "@/lib/ai/goal";
import { savePostAnalysis } from "./analysis";
import {
  handleScheduledAnalysisItem,
  historyMatchesScheduleScope,
  loadScheduledAutomationSendState,
  type ImmediateAutomationContext,
  type ScheduledAutomationOptions,
} from "./automation-reply";
import { reconcileScheduleRunsForHistory } from "./automation-run-reconcile";
import { estimateAnalysisBacklogEtaMs } from "./automation-run-status";
import { getReplyQualityPromptContextForUser } from "./reply-quality";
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

/** Loads one history and its stored results with a single paged-store request. */
export async function getSearchHistoryDetailForUser(
  userId: string,
  historyId: string,
  options: { store?: DataStore } = {},
): Promise<{
  history: SearchHistoryRecord;
  items: SearchResultItem[];
} | null> {
  const store = options.store ?? (await getStore());
  if (store.getSearchHistoryDetail) {
    return store.getSearchHistoryDetail(userId, historyId);
  }
  const history = await store.getSearchHistory(userId, historyId);
  if (!history) return null;
  const items = await store.getSearchHistoryResults(userId, historyId);
  return { history, items };
}

export async function getSearchHistoryResultsPageForUser(
  userId: string,
  historyId: string,
  query: SearchResultListQuery,
  options: { store?: DataStore } = {},
): Promise<{
  history: SearchHistoryRecord;
  result: SearchResultPageResult;
} | null> {
  const store = options.store ?? (await getStore());
  if (store.listSearchHistoryResultsPage) {
    const result = await store.listSearchHistoryResultsPage(
      userId,
      historyId,
      query,
    );
    if (!result) return null;
    const history = await store.getSearchHistory(userId, historyId);
    if (!history) return null;
    return { history, result };
  }
  const history = await store.getSearchHistory(userId, historyId);
  if (!history) return null;
  const items = await store.getSearchHistoryResults(userId, historyId);
  return { history, result: buildSearchResultPage(items, query) };
}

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
/**
 * Bounded per-invocation analysis concurrency. AI requests are still paced by
 * the shared AiRequestLimiter, while local prefilters and persistence work can
 * overlap. Scheduled immediate-send batches stay sequential so their shared
 * reply budget state cannot race.
 */
export const DEFAULT_ANALYSIS_BATCH_CONCURRENCY = 3;
const MAX_ANALYSIS_BATCH_CONCURRENCY = 8;
/**
 * Consecutive rate-limited items that trip the batch circuit breaker. When the
 * provider keeps returning 429, further claims stop and the remaining queue is
 * deferred to the next run instead of burning more retries inside this batch.
 */
export const ANALYSIS_RATE_LIMIT_BREAK_THRESHOLD = 2;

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
  /** Bounded number of items processed concurrently in one batch. */
  concurrency?: number;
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
  /** Approximate wait for remaining queued analyses under AI pacing. */
  backlogEtaMs: number | null;
};

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    // 600 chars keeps the provider's rate-limit diagnostics (limit kind,
    // remaining tokens, reset window) that are appended to 429 messages.
    return error.message.replace(/\s+/g, " ").trim().slice(0, 600);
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
  return results;
}

/**
 * Ranks fresh candidate posts so the limited AI priority window is spent on
 * the most promising posts first while the rest stay queued for background
 * batches instead of being permanently skipped.
 */
function scoreCandidatePost(
  post: ConnectorPost,
  parameters: SearchParameters,
  preferences?: LearnedPreferences | null,
): number {
  const content = post.content.toLowerCase();
  const include = parameters.plan?.criteria.includeKeywords ?? [];
  const exclude = parameters.plan?.criteria.excludeKeywords ?? [];
  const targetIntents = new Set(parameters.plan?.criteria.intents ?? []);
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
  } else if (prefiltered.postIntent && targetIntents.has(prefiltered.postIntent)) {
    score += 60;
  } else if (
    prefiltered.postIntent &&
    targetIntents.size > 0 &&
    !targetIntents.has(prefiltered.postIntent)
  ) {
    score -= 30;
  }
  // For goal plans, stronger query matches (multiple planned query phrases or
  // fuller phrase coverage) should outrank weak single-token matches from the
  // candidate pool. Manual keyword-only searches keep their date-ordered pool.
  if (parameters.plan) {
    score += scoreQueryRelevance(post.content, parameters.keywords ?? []) * 15;
  }
  let includeMatches = 0;
  for (const keyword of include) {
    const normalized = keyword.toLowerCase();
    if (normalized && content.includes(normalized)) includeMatches += 1;
  }
  score += Math.min(40, includeMatches * 10);
  for (const keyword of exclude) {
    const normalized = keyword.toLowerCase();
    if (normalized && content.includes(normalized)) score -= 30;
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
  // Learned Relevant / Not relevant signals personalize ordering without
  // overriding the buyer-intent and non-buyer guards above.
  score += scoreLearnedPreferenceText(post.content, preferences);
  return score;
}

function rankPostsForAnalysis(
  posts: ConnectorPost[],
  parameters: SearchParameters,
  preferences?: LearnedPreferences | null,
): number[] {
  const scored = posts.map((post, index) => ({
    index,
    score: scoreCandidatePost(post, parameters, preferences),
  }));
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.index);
}

function parseNumericCursor(cursor: string | undefined): number | null {
  if (cursor === undefined) return 0;
  const trimmed = cursor.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

const COMBINED_CURSOR_PREFIX = "ct1.";

type SplitCursors = {
  publicCursor: string | null | undefined;
  homeCursor: string | null | undefined;
  communityCursor: string | null | undefined;
};

type CombinedCursorContext = {
  publicResult: ConnectorSearchResult | null;
  homeResult: ConnectorSearchResult | null;
  communityResult: ConnectorSearchResult | null;
  publicCursor: string | null | undefined;
  homeCursor: string | null | undefined;
  communityCursor: string | null | undefined;
  publicExhausted: boolean;
  homeExhausted: boolean;
  communityExhausted: boolean;
  publicFailed: boolean;
  homeFailed: boolean;
  communityFailed: boolean;
  communityActive: boolean;
};

function invalidPaginationError(message = "Search pagination is invalid."): never {
  throw new ConnectorError("invalid_request", message);
}

function validateCursorValue(
  value: unknown,
  fieldName: "p" | "h" | "c",
): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    invalidPaginationError();
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
    void fieldName;
    invalidPaginationError();
  }
  const parsed = Number(trimmed);
  if (parsed < 0 || parsed >= MAX_SEARCH_CANDIDATE_LIMIT) {
    invalidPaginationError("Search pagination is out of range.");
  }
  return trimmed;
}

/**
 * Combined live search carries independent public, home-feed, and owner-only
 * community offsets in a single opaque cursor. A missing field starts that
 * source from offset 0, and null means that source is exhausted for this
 * paging session.
 */
function parseCombinedCursor(cursor: string | undefined): SplitCursors {
  if (cursor === undefined) {
    return {
      publicCursor: undefined,
      homeCursor: undefined,
      communityCursor: undefined,
    };
  }
  const trimmed = cursor.trim();
  if (!trimmed) invalidPaginationError();
  if (!trimmed.startsWith(COMBINED_CURSOR_PREFIX)) {
    if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(Number(trimmed))) {
      invalidPaginationError();
    }
    const parsed = Number(trimmed);
    if (parsed < 0 || parsed >= MAX_SEARCH_CANDIDATE_LIMIT) {
      invalidPaginationError("Search pagination is out of range.");
    }
    // Legacy numeric cursors advanced every source by the same offset.
    return {
      publicCursor: String(parsed),
      homeCursor: String(parsed),
      communityCursor: String(parsed),
    };
  }
  const encoded = trimmed.slice(COMBINED_CURSOR_PREFIX.length);
  if (!encoded || !/^[A-Za-z0-9_-]+$/.test(encoded)) {
    invalidPaginationError();
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    invalidPaginationError();
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    invalidPaginationError();
  }
  const record = payload as Record<string, unknown>;
  const keys = Object.keys(record);
  if (
    keys.length === 0 ||
    keys.some((key) => key !== "p" && key !== "h" && key !== "c")
  ) {
    invalidPaginationError();
  }
  const allNull = keys.every((key) => record[key] === null);
  if (allNull) {
    invalidPaginationError();
  }
  const publicCursor =
    "p" in record ? validateCursorValue(record.p, "p") : undefined;
  const homeCursor =
    "h" in record ? validateCursorValue(record.h, "h") : undefined;
  const communityCursor =
    "c" in record ? validateCursorValue(record.c, "c") : undefined;
  return { publicCursor, homeCursor, communityCursor };
}

function encodeCombinedCursor(
  publicCursor: string | null | undefined,
  homeCursor: string | null | undefined,
  communityCursor?: string | null,
): string | null {
  const payload: { p?: string | null; h?: string | null; c?: string | null } =
    {};
  if (publicCursor !== undefined) payload.p = publicCursor;
  if (homeCursor !== undefined) payload.h = homeCursor;
  if (communityCursor !== undefined) payload.c = communityCursor;
  if (Object.keys(payload).length === 0) return null;
  if (Object.values(payload).every((value) => value === null)) {
    return null;
  }
  return `${COMBINED_CURSOR_PREFIX}${Buffer.from(
    JSON.stringify(payload),
    "utf8",
  ).toString("base64url")}`;
}

function resolveCombinedSidePagination(options: {
  result: ConnectorSearchResult | null;
  supportsPagination: boolean;
  priorCursor: string | null | undefined;
  exhausted: boolean;
  failed: boolean;
  consumedPosts: ConnectorPost[];
  candidateLimit: number;
}): { nextCursor: string | null | undefined; hasMore: boolean } {
  const {
    result,
    supportsPagination,
    priorCursor,
    exhausted,
    failed,
    consumedPosts,
    candidateLimit,
  } = options;
  if (exhausted) return { nextCursor: null, hasMore: false };
  if (failed || !result) {
    // Preserve the prior offset when this side failed so a later page can
    // retry it without disturbing the other source's progress.
    return {
      nextCursor: priorCursor === null ? null : priorCursor,
      hasMore: priorCursor !== null,
    };
  }
  if (!supportsPagination) {
    return { nextCursor: null, hasMore: result.hasMore };
  }
  if (consumedPosts.length === 0) {
    if (result.posts.length === 0) {
      const next = result.hasMore ? (result.nextCursor ?? null) : null;
      return { nextCursor: next, hasMore: next !== null };
    }
    // Nothing from this side was consumed on this page (for example the
    // requested limit was filled by the other source). Keep the same offset
    // so these posts are not skipped on the next page.
    return { nextCursor: priorCursor, hasMore: true };
  }
  const next = resolveNextCursor({
    connectorResult: result,
    supportsPagination: true,
    inputCursor: priorCursor ?? undefined,
    sourcePosts: consumedPosts,
    candidateLimit,
  });
  return { nextCursor: next, hasMore: next !== null };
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
  const analysisStatus = effectiveAnalysisStatus(item);
  const deferredPending =
    item.analysisDeferred === true && analysisStatus === "pending";
  return {
    postId: item.post.id,
    analysisStatus,
    analysisErrorCode: item.analysisErrorCode ?? null,
    analysisErrorMessage: item.analysisError ?? null,
    analysisAttempts: item.analysisAttempts ?? 0,
    analysisDeferred: item.analysisDeferred === true,
    seen: !deferredPending,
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
    const legacyCapSkip =
      status === "skipped" && item.analysisErrorCode === "ANALYSIS_LIMIT";
    if (status === "failed" || staleRunning || legacyCapSkip) {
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

/** Outcome of one claimed analysis item, used by the batch circuit breaker. */
type ClaimedItemOutcome = {
  /** True when the item was released back to pending for the next batch. */
  deferred: boolean;
  /** Failure code when the item was marked failed; null otherwise. */
  failureCode: string | null;
};

const completedOutcome: ClaimedItemOutcome = { deferred: false, failureCode: null };

async function processClaimedItem(
  store: DataStore,
  userId: string,
  historyId: string,
  claimed: ClaimedSearchResultAnalysis,
  deadlineAt: number,
  learningPreferences: LearnedPreferences | null,
  qualityContext: string | null,
  automation: ImmediateAutomationContext | null,
  goalContext: GoalAnalysisContext | null,
): Promise<ClaimedItemOutcome> {
  const { item, attempts } = claimed;
  const post = item.post;
  try {
    const existing = await store.getAnalysisByPost(userId, post.id);
    if (
      existing &&
      (!goalContext ||
        !analysisNeedsReanalysisForGoal(existing, goalContext.goal))
    ) {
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
      await store.markPostsSeen(userId, [post.id]);
      return completedOutcome;
    }

    recordMetric("analysis_attempts_total");
    const analysisInput = {
      content: post.content,
      authorIdentifier: post.authorIdentifier,
      publishedAt: post.publishedAt,
    };
    // Save provider quota only for manual searches without a saved goal. Goal
    // and scheduled analyses always ask the LLM for a semantic goal verdict.
    const prefiltered = goalContext ? null : prefilterNonRelevant(analysisInput);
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
        await store.markPostsSeen(userId, [post.id]);
        recordMetric("analysis_prefilter_local_total");
        recordMetric("analysis_completed_total");
        return completedOutcome;
      }
    }

    const { analysis, modelProvider, modelName, promptVersion } =
      await analyzePost(analysisInput, {
        groqDeps: { deadlineAt },
        learningPreferences,
        qualityContext,
        goalContext,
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
    await store.markPostsSeen(userId, [post.id]);
    recordMetric("analysis_completed_total");
    return completedOutcome;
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
      return { deferred: true, failureCode: null };
    }
    recordMetric("analysis_failed_total");
    recordMetric(`analysis_failed_${code.toLowerCase()}_total`);
    return { deferred: false, failureCode: code };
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
  const state =
    input.automation?.state ??
    (await loadScheduledAutomationSendState({
      store: input.store,
      schedule,
      nowMs: input.now(),
    }));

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
    if (history.parameters.schedule === true) {
      await reconcileScheduleRunsForHistory({
        store,
        userId,
        history: updated,
      });
    }
    return {
      history: updated,
      items: filtered,
      metrics: summarizeSearchAnalysis(filtered),
      processed: 0,
      remaining: 0,
      done: true,
      deferred: false,
      backlogEtaMs: null,
    };
  }

  const learningPreferences =
    (await store.getUserLearningProfile(userId))?.preferences ?? null;
  const qualityContext = await getReplyQualityPromptContextForUser(userId, {
    store,
  }).catch(() => null);
  const goalContext = goalContextForParameters(history.parameters);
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
  const reconciledPostIds: string[] = [];
  for (const item of current) {
    if (item.analysis) {
      if (
        goalContext &&
        analysisNeedsReanalysisForGoal(item.analysis, goalContext.goal)
      ) {
        await store.updateSearchResultStatus(userId, historyId, item.post.id, {
          analysisStatus: "pending",
          analysisErrorCode: null,
          analysisErrorMessage: null,
          analysisAttempts: item.analysisAttempts ?? 0,
          leaseExpiresAt: null,
        });
        reconciled = true;
        continue;
      }
      if (effectiveAnalysisStatus(item) !== "completed") {
        await store.updateSearchResultStatus(userId, historyId, item.post.id, {
          analysisStatus: "completed",
          analysisErrorCode: null,
          analysisErrorMessage: null,
          analysisAttempts: item.analysisAttempts ?? 0,
          leaseExpiresAt: null,
        });
        reconciledPostIds.push(item.post.id);
        reconciled = true;
      }
    }
  }
  if (reconciledPostIds.length > 0) {
    await store.markPostsSeen(userId, reconciledPostIds);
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
  let rateLimitStreak = 0;
  const requestedConcurrency = automationContext
    ? 1
    : Math.floor(options.concurrency ?? DEFAULT_ANALYSIS_BATCH_CONCURRENCY);
  const concurrency = Math.min(
    MAX_ANALYSIS_BATCH_CONCURRENCY,
    Math.max(1, requestedConcurrency),
  );
  while (deadlineAt - now() >= minItemBudgetMs) {
    const claimedItems: ClaimedSearchResultAnalysis[] = [];
    for (let slot = 0; slot < concurrency; slot += 1) {
      if (deadlineAt - now() < minItemBudgetMs) break;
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
      claimedItems.push(claimed);
    }
    if (claimedItems.length === 0) break;
    processed += claimedItems.length;
    const outcomes = await Promise.all(
      claimedItems.map((claimed) =>
        processClaimedItem(
          store,
          userId,
          historyId,
          claimed,
          deadlineAt,
          learningPreferences,
          qualityContext,
          automationContext,
          goalContext,
        ),
      ),
    );
    let stopBatch = false;
    for (const outcome of outcomes) {
      if (outcome.deferred) {
        deferred = true;
        stopBatch = true;
        break;
      }
      if (outcome.failureCode === "AI_RATE_LIMIT") {
        rateLimitStreak += 1;
        if (rateLimitStreak >= ANALYSIS_RATE_LIMIT_BREAK_THRESHOLD) {
          // The provider keeps rejecting requests: stop claiming more items and
          // let the next scheduled run resume with a fresh quota window.
          recordMetric("analysis_rate_limit_circuit_break_total");
          deferred = true;
          stopBatch = true;
          break;
        }
      } else {
        rateLimitStreak = 0;
      }
    }
    if (stopBatch) break;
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
    if (history.parameters.schedule === true) {
      await reconcileScheduleRunsForHistory({
        store,
        userId,
        history: updated,
      });
    }
    return {
      history: updated,
      items: refreshed,
      metrics: summarizeSearchAnalysis(refreshed),
      processed,
      remaining,
      done: false,
      deferred,
      backlogEtaMs: estimateAnalysisBacklogEtaMs(
        remaining,
        getAiRateLimitConfig(),
      ),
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
  const finalHistory = updated ?? history;
  if (history.parameters.schedule === true) {
    await reconcileScheduleRunsForHistory({
      store,
      userId,
      history: finalHistory,
    });
  }
  return {
    history: finalHistory,
    items: filtered,
    metrics: summarizeSearchAnalysis(filtered),
    processed,
    remaining: 0,
    done: true,
    deferred,
    backlogEtaMs: null,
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
    if (
      status === "skipped" &&
      item.analysisErrorCode === "ANALYSIS_LIMIT"
    ) {
      return true;
    }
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
  /** Owner-only Threads Communities connector merged into live search. */
  communityConnector?: AuthorizedDataConnector;
  /** Marks the search as created by the scheduled automation. */
  scheduled?: boolean;
  /** Deterministic seed (e.g. current 20-minute interval) for rotating planner queries. */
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
  const communityConnector = isLiveThreadsSource
    ? options.communityConnector ?? new ThreadsCommunityConnector()
    : null;
  const rawCommunityIds = input.communityIds ?? [];
  const requestedCommunityIds: ThreadsCommunityId[] = isLiveThreadsSource
    ? normalizeThreadsCommunityIds(rawCommunityIds)
    : [];
  if (rawCommunityIds.length !== requestedCommunityIds.length) {
    throw new ConnectorError(
      "invalid_request",
      "Threads Community selection is invalid.",
    );
  }

  const parameters: SearchParameters = {
    keywords: input.keywords,
    limit: input.limit,
    analyze: input.analyze,
    language: input.language,
  };
  if (requestedCommunityIds.length > 0) {
    parameters.communityIds = requestedCommunityIds;
  }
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
  // Load the learned profile before planning so new feedback affects the
  // current search plan, candidate ranking, and analysis for this request.
  const learningProfile = await store
    .getUserLearningProfile(userId)
    .catch(() => null);
  const learningPreferences = learningProfile?.preferences ?? null;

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
  if (isLiveThreadsSource) {
    const user = await store.getUser(userId);
    const isOwner = isThreadsHomeFeedOwner(user);
    if (requestedCommunityIds.length > 0 && !isOwner) {
      const message =
        "Threads Communities are only available to the workspace owner.";
      await recordHistory("failed", 0, message, "SOURCE_NOT_AUTHORIZED");
      recordMetric("search_status_failed_total");
      throw new ConnectorError("not_authorized", message);
    }
    if (isOwner && homeFeedConnector) {
      try {
        homeFeedCookie = (
          await loadThreadsHomeFeedCookieForSearch({ userId, store })
        ).cookie;
      } catch (error) {
        // The home feed and communities are supplemental. Missing or unreadable
        // cookies must not block public Threads discovery or scheduled runs.
        const communitiesRequested = requestedCommunityIds.length > 0;
        homeFeedSkippedNote =
          error instanceof ConnectorError && error.code === "not_connected"
            ? communitiesRequested
              ? "Save your Threads session cookie in Settings to include home-feed and Threads Communities posts in this search."
              : "Save your Threads session cookie in Settings to include home-feed posts in this search."
            : communitiesRequested
              ? `Home-feed and Threads Communities posts were skipped: ${errorMessage(
                  error,
                  "The home feed could not be loaded.",
                )}`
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
        preferences: learningPreferences,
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
  let combinedCursorContext: CombinedCursorContext | null = null;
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
      // home feed run together; owner-selected Threads Communities join the
      // same merge. Each source keeps its own pagination cursor inside one
      // opaque combined cursor.
      const communityActive =
        requestedCommunityIds.length > 0 && Boolean(communityConnector);
      const splitCursors = parseCombinedCursor(input.cursor);
      const publicExhausted = splitCursors.publicCursor === null;
      const homeExhausted = splitCursors.homeCursor === null;
      const communityExhausted = communityActive
        ? splitCursors.communityCursor === null
        : false;
      const [publicSettled, homeSettled, communitySettled] =
        await Promise.allSettled([
          publicExhausted
            ? Promise.resolve<ConnectorSearchResult | null>(null)
            : connector.search({
                ...baseInput,
                cursor: splitCursors.publicCursor ?? undefined,
                cookie: homeFeedCookie,
              }),
          homeExhausted
            ? Promise.resolve<ConnectorSearchResult | null>(null)
            : homeFeedConnector.search({
                ...baseInput,
                cursor: splitCursors.homeCursor ?? undefined,
                cookie: homeFeedCookie,
                ownerAuthorized: true,
              }),
          communityActive && !communityExhausted && communityConnector
            ? communityConnector.search({
                ...baseInput,
                cursor: splitCursors.communityCursor ?? undefined,
                cookie: homeFeedCookie,
                ownerAuthorized: true,
                communityIds: requestedCommunityIds,
              })
            : Promise.resolve<ConnectorSearchResult | null>(null),
        ]);
      const publicResult =
        publicSettled.status === "fulfilled" ? publicSettled.value : null;
      const homeResult =
        homeSettled.status === "fulfilled" ? homeSettled.value : null;
      const communityResult =
        communitySettled.status === "fulfilled" ? communitySettled.value : null;
      const publicFailed = !publicExhausted && !publicResult;
      const homeFailed = !homeExhausted && !homeResult;
      const communityFailed =
        communityActive && !communityExhausted && !communityResult;
      if (
        publicFailed &&
        homeFailed &&
        (!communityActive || communityFailed)
      ) {
        throw homeSettled.status === "rejected"
          ? homeSettled.reason
          : publicSettled.status === "rejected"
            ? publicSettled.reason
            : communitySettled.status === "rejected"
              ? communitySettled.reason
              : new ConnectorError(
                  "provider_error",
                  "The search could not be completed.",
                );
      }
      combinedCursorContext = {
        publicResult,
        homeResult,
        communityResult,
        publicCursor: splitCursors.publicCursor,
        homeCursor: splitCursors.homeCursor,
        communityCursor: splitCursors.communityCursor,
        publicExhausted,
        homeExhausted,
        communityExhausted,
        publicFailed,
        homeFailed,
        communityFailed,
        communityActive,
      };

      const notes: string[] = [];
      const diagnostics: ConnectorDiagnostic[] = [];
      if (publicFailed) {
        notes.push(
          `Public Threads search was unavailable: ${errorMessage(
            publicSettled.status === "rejected"
              ? publicSettled.reason
              : null,
            "The public search could not be completed.",
          )}`,
        );
      } else if (publicResult) {
        if (publicResult.note) notes.push(publicResult.note);
        diagnostics.push(...(publicResult.diagnostics ?? []));
      }
      if (homeFailed) {
        notes.push(
          `Home-feed posts were skipped: ${errorMessage(
            homeSettled.status === "rejected" ? homeSettled.reason : null,
            "The home feed could not be loaded.",
          )}`,
        );
      } else if (homeResult) {
        if (homeResult.note) notes.push(homeResult.note);
        diagnostics.push(...(homeResult.diagnostics ?? []));
      }
      if (communityActive) {
        if (communityFailed) {
          notes.push(
            `Threads Communities were skipped: ${errorMessage(
              communitySettled.status === "rejected"
                ? communitySettled.reason
                : null,
              "The community search could not be completed.",
            )}`,
          );
        } else if (communityResult) {
          if (communityResult.note) notes.push(communityResult.note);
          diagnostics.push(...(communityResult.diagnostics ?? []));
        }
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
      // Public results come first so a post returned by multiple sources keeps
      // the verified public origin and only one stored identity. Home-feed
      // posts come next, then community posts tagged with their community.
      const publicOriginSource: SearchSource =
        connector.source === "threads" ? "threads" : "ckelepel_threads";
      const publicPosts = tagPosts(publicResult, publicOriginSource);
      const homePosts = tagPosts(homeResult, "threads_home_feed");
      const communityPosts = tagPosts(communityResult, "ckelepel_threads");
      const mergedById = new Map<string, SourceTaggedPost>();
      const merged: SourceTaggedPost[] = [];
      let duplicates = 0;
      for (const post of [...publicPosts, ...homePosts, ...communityPosts]) {
        const existing = mergedById.get(post.externalPostId);
        if (existing) {
          duplicates += 1;
          // A post returned by both a public/home source and a Threads
          // Community keeps its original identity/source but still carries the
          // community badge and community_id.
          if (!existing.communityId && post.communityId) {
            existing.communityId = post.communityId;
          }
          continue;
        }
        mergedById.set(post.externalPostId, post);
        merged.push(post);
      }
      if (duplicates > 0) {
        const message = `Merged ${duplicates} duplicate record${
          duplicates === 1 ? "" : "s"
        } across public Threads search, the home feed${
          communityActive ? ", and Threads Communities" : ""
        }.`;
        notes.push(message);
        diagnostics.push({ code: "duplicate_record", message });
      }
      connectorResult = {
        posts: sortByPublishedAtDesc(merged, (post) => post.publishedAt),
        hasMore: Boolean(
          publicResult?.hasMore ||
            homeResult?.hasMore ||
            communityResult?.hasMore,
        ),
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
    const { allowed: allowedSourcePosts, suppressed: suppressedSourcePosts } =
      partitionSuppressedPosts(freshSourcePosts, learningPreferences);
    const skippedSuppressedCount = suppressedSourcePosts.length;
    const sourcePosts =
      parameters.plan && parameters.schedule === true
      ? sortByPublishedAtDesc(
          allowedSourcePosts
            .map((post, index) => ({
              post,
              index,
              score: scoreCandidatePost(post, parameters, learningPreferences),
            }))
            .sort((a, b) => b.score - a.score || a.index - b.index)
            .slice(0, input.limit)
            .map((entry) => entry.post),
          (post) => post.publishedAt,
        )
      : allowedSourcePosts.slice(0, input.limit);
    let nextCursor: string | null;
    let hasMore: boolean;
    if (combinedCursorContext) {
      const ctx = combinedCursorContext;
      // A post is consumed for its source when it was displayed or filtered
      // out as already seen/suppressed. Fresh candidates beyond the requested
      // limit stay unconsumed so the next page does not skip them.
      const consumedIds = new Set<string>([
        ...sourcePosts.map((post) => post.externalPostId),
        ...previouslySeen,
        ...suppressedSourcePosts.map((post) => post.externalPostId),
      ]);
      const publicConsumed = (ctx.publicResult?.posts ?? []).filter((post) =>
        consumedIds.has(post.externalPostId),
      );
      const homeConsumed = (ctx.homeResult?.posts ?? []).filter((post) =>
        consumedIds.has(post.externalPostId),
      );
      const communityConsumed = (
        ctx.communityActive ? (ctx.communityResult?.posts ?? []) : []
      ).filter((post) => consumedIds.has(post.externalPostId));
      const publicSide = resolveCombinedSidePagination({
        result: ctx.publicResult,
        supportsPagination: connector.capabilities.pagination,
        priorCursor: ctx.publicCursor,
        exhausted: ctx.publicExhausted,
        failed: ctx.publicFailed,
        consumedPosts: publicConsumed,
        candidateLimit,
      });
      const homeSide = resolveCombinedSidePagination({
        result: ctx.homeResult,
        supportsPagination: homeFeedConnector?.capabilities.pagination ?? false,
        priorCursor: ctx.homeCursor,
        exhausted: ctx.homeExhausted,
        failed: ctx.homeFailed,
        consumedPosts: homeConsumed,
        candidateLimit,
      });
      const communitySide = ctx.communityActive
        ? resolveCombinedSidePagination({
            result: ctx.communityResult,
            supportsPagination:
              communityConnector?.capabilities.pagination ?? false,
            priorCursor: ctx.communityCursor,
            exhausted: ctx.communityExhausted,
            failed: ctx.communityFailed,
            consumedPosts: communityConsumed,
            candidateLimit,
          })
        : { nextCursor: undefined, hasMore: false };
      nextCursor = encodeCombinedCursor(
        publicSide.nextCursor,
        homeSide.nextCursor,
        ctx.communityActive ? communitySide.nextCursor : undefined,
      );
      hasMore =
        allowedSourcePosts.length > input.limit ||
        publicSide.hasMore ||
        homeSide.hasMore ||
        communitySide.hasMore;
    } else {
      nextCursor = resolveNextCursor({
        connectorResult,
        supportsPagination: connector.capabilities.pagination,
        inputCursor: input.cursor,
        sourcePosts,
        candidateLimit,
      });
      // Fresh allowed candidates beyond the requested limit, unconsumed
      // candidates in the fetched pool, or more raw candidates from the
      // connector mean the user can load another page.
      hasMore =
        allowedSourcePosts.length > input.limit ||
        connectorResult.hasMore ||
        nextCursor !== null;
    }
    parameters.nextCursor = nextCursor;
    const retrievedFallback = new Date().toISOString();
    const analysisCap = getAiAnalysisCapPerSearch();
    const rankedForAnalysis = input.analyze
      ? rankPostsForAnalysis(sourcePosts, parameters, learningPreferences)
      : [];
    const prioritizedForAnalysis = new Set(rankedForAnalysis.slice(0, analysisCap));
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
        communityId: sourcePost.communityId ?? null,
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
      } else {
        queuedCount += 1;
        entries.push({
          post: savedPost,
          analysis: null,
          analysisError: null,
          analysisErrorCode: null,
          analysisStatus: "pending",
          analysisAttempts: 0,
          analysisDeferred: !prioritizedForAnalysis.has(index),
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
      const remaining = sourcePosts.length - analysisCap;
      appendNote(
        `AI analysis prioritizes the top ${analysisCap} results first; ${remaining} more ${
          remaining === 1 ? "post stays" : "posts stay"
        } queued for background analysis.`,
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

    // Every analyzed post stays visible for review; auto-send uses the
    // persisted LLM semantic goal verdict instead of plan criteria filtering.
    const items = withLeads(entries);
    const rankByExternalId = new Map<string, number>();
    rankedForAnalysis.forEach((sourceIndex, rank) => {
      const sourcePost = sourcePosts[sourceIndex];
      if (sourcePost) {
        rankByExternalId.set(sourcePost.externalPostId, rank);
      }
    });
    const prioritizedItems: SearchResultItem[] = [];
    const otherItems: SearchResultItem[] = [];
    for (const item of items) {
      const rank = rankByExternalId.get(item.post.externalPostId);
      if (rank !== undefined && rank < analysisCap) {
        prioritizedItems.push(item);
      } else {
        otherItems.push(item);
      }
    }
    prioritizedItems.sort(
      (a, b) =>
        (rankByExternalId.get(a.post.externalPostId) ?? Number.MAX_SAFE_INTEGER) -
        (rankByExternalId.get(b.post.externalPostId) ?? Number.MAX_SAFE_INTEGER),
    );
    const queueOrderedItems = [...prioritizedItems, ...otherItems];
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
      queueOrderedItems.map(toResultInput),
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
