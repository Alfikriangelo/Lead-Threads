import "server-only";
import { AiError, analyzePost, planSearch } from "@/lib/ai";
import { ConnectorError, getConnector } from "@/lib/connectors";
import type { ConnectorDiagnostic } from "@/lib/connectors/types";
import { decryptSecret } from "@/lib/crypto";
import {
  ApiError,
  connectorErrorResponse,
} from "@/lib/api";
import {
  sortByPublishedAtDesc,
  summarizeSearchAnalysis,
  type AnalysisStatus,
  type SearchAnalysisMetrics,
  type SearchHistoryRecord,
  type SearchParameters,
  type SearchResultItem,
  type SearchSource,
  type SearchStatus,
} from "@/lib/domain";
import {
  getAiAnalysisCapPerSearch,
  getAiMaxConcurrency,
  getSearchLimits,
  getThreadsConfig,
  isThreadsConfigured,
} from "@/lib/env";
import { recordMetric } from "@/lib/observability";
import { filterSearchResultsByCriteria } from "@/lib/search-plan";
import { getStore } from "@/lib/store";
import type { SearchHistoryResultInput } from "@/lib/store/types";
import type { SearchInput } from "@/lib/validation";

export type SearchOutcome = {
  history: SearchHistoryRecord;
  source: SearchSource;
  status: SearchStatus;
  items: SearchResultItem[];
  hasMore: boolean;
  note: string | null;
  diagnostics: ConnectorDiagnostic[];
  metrics: SearchAnalysisMetrics;
};

export type SearchAnalysisSummary = {
  history: SearchHistoryRecord;
  items: SearchResultItem[];
  metrics: SearchAnalysisMetrics;
};

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  async function run() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await worker(items[index], index);
    }
  }
  const workers = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    () => run(),
  );
  await Promise.all(workers);
  return results;
}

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
  if (parameters.plan) {
    results = filterSearchResultsByCriteria(results, parameters.plan.criteria);
  }
  return results;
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

const globalForAnalysis = globalThis as unknown as {
  __tlfAnalysisRuns?: Set<string>;
};

function activeAnalysisRuns(): Set<string> {
  if (!globalForAnalysis.__tlfAnalysisRuns) {
    globalForAnalysis.__tlfAnalysisRuns = new Set<string>();
  }
  return globalForAnalysis.__tlfAnalysisRuns;
}

function analysisRunKey(userId: string, historyId: string): string {
  return `${userId}:${historyId}`;
}

export function isSearchAnalysisActive(
  userId: string,
  historyId: string,
): boolean {
  return activeAnalysisRuns().has(analysisRunKey(userId, historyId));
}

async function processResultItem(
  store: Awaited<ReturnType<typeof getStore>>,
  userId: string,
  historyId: string,
  item: SearchResultItem,
): Promise<void> {
  const post = item.post;
  const previousAttempts = item.analysisAttempts ?? 0;
  const existing = await store.getAnalysisByPost(userId, post.id);
  if (existing) {
    await store.updateSearchResultStatus(userId, historyId, post.id, {
      analysisStatus: "completed",
      analysisErrorCode: null,
      analysisErrorMessage: null,
      analysisAttempts: previousAttempts,
    });
    return;
  }

  const attempts = previousAttempts + 1;
  await store.updateSearchResultStatus(userId, historyId, post.id, {
    analysisStatus: "running",
    analysisErrorCode: null,
    analysisErrorMessage: null,
    analysisAttempts: attempts,
  });
  recordMetric("analysis_attempts_total");

  try {
    const { analysis, modelProvider, modelName, promptVersion } =
      await analyzePost({
        content: post.content,
        authorIdentifier: post.authorIdentifier,
        publishedAt: post.publishedAt,
      });
    await store.upsertAnalysis({
      userId,
      postId: post.id,
      isRelevant: analysis.isRelevant,
      classification: analysis.classification,
      postIntent: analysis.postIntent,
      topics: analysis.topics,
      intent: analysis.intent,
      businessContext: analysis.businessContext,
      requirements: analysis.requirements,
      intentScore: analysis.intentScore,
      relevanceScore: analysis.relevanceScore,
      specificityScore: analysis.specificityScore,
      opportunityScore: analysis.opportunityScore,
      score: analysis.score,
      priority: analysis.priority,
      explanation: analysis.explanation,
      suggestedReply: analysis.suggestedReply,
      modelProvider,
      modelName,
      promptVersion,
    });
    await store.updateSearchResultStatus(userId, historyId, post.id, {
      analysisStatus: "completed",
      analysisErrorCode: null,
      analysisErrorMessage: null,
      analysisAttempts: attempts,
    });
    recordMetric("analysis_completed_total");
  } catch (error) {
    const code = analysisFailureCode(error);
    const message = errorMessage(error, "AI analysis failed for this post.");
    await store.updateSearchResultStatus(userId, historyId, post.id, {
      analysisStatus: "failed",
      analysisErrorCode: code,
      analysisErrorMessage: message,
      analysisAttempts: attempts,
    });
    recordMetric("analysis_failed_total");
    recordMetric(`analysis_failed_${code.toLowerCase()}_total`);
  }
}

/**
 * Runs queued AI analysis for a stored search in the background. Only posts
 * without a successful analysis are processed; existing analyses are never
 * overwritten. Failed posts are only retried when `retry` is requested.
 */
export async function runSearchAnalysis(
  userId: string,
  historyId: string,
  options: { retry?: boolean } = {},
): Promise<SearchAnalysisSummary | null> {
  const store = await getStore();
  const history = await store.getSearchHistory(userId, historyId);
  if (!history) return null;

  if (history.parameters.analyze === false) {
    const items = await store.getSearchHistoryResults(userId, historyId);
    return { history, items, metrics: summarizeSearchAnalysis(items) };
  }

  const key = analysisRunKey(userId, historyId);
  const runs = activeAnalysisRuns();
  if (runs.has(key)) {
    const items = await store.getSearchHistoryResults(userId, historyId);
    const latest = await store.getSearchHistory(userId, historyId);
    return {
      history: latest ?? history,
      items,
      metrics: summarizeSearchAnalysis(items),
    };
  }

  runs.add(key);
  try {
    await store.updateSearchHistory(userId, historyId, {
      status: "running",
      errorMessage: null,
      errorCode: null,
      completedAt: null,
    });
    const current = await store.getSearchHistoryResults(userId, historyId);
    let reconciled = false;
    for (const item of current) {
      if (item.analysis && effectiveAnalysisStatus(item) !== "completed") {
        await store.updateSearchResultStatus(userId, historyId, item.post.id, {
          analysisStatus: "completed",
          analysisErrorCode: null,
          analysisErrorMessage: null,
          analysisAttempts: item.analysisAttempts ?? 0,
        });
        reconciled = true;
      }
    }
    const source = reconciled
      ? await store.getSearchHistoryResults(userId, historyId)
      : current;
    const retry = options.retry === true;
    const queue = source.filter((item) => {
      if (item.analysis) return false;
      const status = effectiveAnalysisStatus(item);
      if (status === "pending" || status === "running") return true;
      return retry && status === "failed";
    });
    if (queue.length > 0) {
      recordMetric("analysis_queue_items_total", queue.length);
      await mapWithConcurrency(queue, getAiMaxConcurrency(), (item) =>
        processResultItem(store, userId, historyId, item),
      );
    }

    const refreshed = await store.getSearchHistoryResults(userId, historyId);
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
    const pendingCount = filtered.filter((item) => {
      const status = effectiveAnalysisStatus(item);
      return status === "pending" || status === "running";
    }).length;
    let status: SearchStatus;
    if (filtered.length === 0) {
      status = "empty";
    } else if (failures.length > 0 || pendingCount > 0) {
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
      const parts: string[] = [];
      if (failures.length > 0) {
        parts.push(
          `AI analysis failed for ${failures.length} of ${filtered.length} ${
            filtered.length === 1 ? "post" : "posts"
          }`,
        );
      }
      if (pendingCount > 0) {
        parts.push(
          `${pendingCount} ${
            pendingCount === 1 ? "analysis is" : "analyses are"
          } still pending`,
        );
      }
      const reason = rateLimited
        ? " because the AI provider is rate limiting requests"
        : "";
      errorMessage = `${parts.join("; ")}${reason}. Retry failed analyses to try again.`;
    }

    const updated = await store.updateSearchHistory(userId, historyId, {
      status,
      resultCount: filtered.length,
      errorMessage,
      errorCode,
      completedAt: new Date().toISOString(),
    });
    recordMetric(`search_analysis_${status}_total`);
    return {
      history: updated ?? history,
      items: filtered,
      metrics: summarizeSearchAnalysis(filtered),
    };
  } catch (error) {
    recordMetric("search_analysis_fatal_total");
    const message = errorMessage(error, "AI analysis could not be completed.");
    const updated = await store
      .updateSearchHistory(userId, historyId, {
        status: "partial",
        errorMessage: `AI analysis was interrupted: ${message}`,
        errorCode: "AI_ANALYSIS_ERROR",
        completedAt: new Date().toISOString(),
      })
      .catch(() => null);
    const items = await store
      .getSearchHistoryResults(userId, historyId)
      .catch(() => []);
    return {
      history: updated ?? history,
      items,
      metrics: summarizeSearchAnalysis(items),
    };
  } finally {
    runs.delete(key);
  }
}

/**
 * Marks a search ready for retrying only its failed/pending analyses. The
 * caller schedules `runSearchAnalysis(..., { retry: true })` after responding.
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
  if (isSearchAnalysisActive(userId, historyId)) {
    return {
      history,
      eligible: 0,
      queued: true,
      alreadyRunning: true,
    };
  }

  const items = await store.getSearchHistoryResults(userId, historyId);
  const eligible = items.filter((item) => {
    if (item.analysis) return false;
    const status = effectiveAnalysisStatus(item);
    return status === "pending" || status === "running" || status === "failed";
  }).length;
  if (eligible === 0) {
    return { history, eligible: 0, queued: false, alreadyRunning: false };
  }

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
export async function runSearch(
  userId: string,
  input: SearchInput,
): Promise<SearchOutcome> {
  const store = await getStore();
  const connector = getConnector(input.source);

  const parameters: SearchParameters = {
    keywords: input.keywords,
    limit: input.limit,
    analyze: input.analyze,
    language: input.language,
  };
  if (input.goal) parameters.goal = input.goal;
  if (input.dateFrom) parameters.dateFrom = input.dateFrom;
  if (input.dateTo) parameters.dateTo = input.dateTo;
  if (input.category) parameters.category = input.category;
  if (input.analysisStatus && input.analysisStatus !== "all") {
    parameters.analysisStatus = input.analysisStatus;
  }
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
      dataSource: input.source,
      keyword: summary,
      parameters,
      status,
      resultCount,
      errorMessage: message,
      errorCode: code,
      completedAt,
    });

  if (input.source === "threads" && !isThreadsConfigured()) {
    const message =
      "The Meta Threads API source is not enabled on this deployment. Use Threads (ckelepel) instead.";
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
        "Threads token encryption is not configured on this deployment.",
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
        "Your stored Threads token could not be read. Reconnect Threads in Settings.",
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
    const plan = await planSearch({
      goal: input.goal,
      keywords: input.keywords.length > 0 ? input.keywords : undefined,
      maxQueries,
      language: input.language,
    });
    parameters.plan = plan;
    parameters.keywords = plan.queries;
    effectiveKeywords = plan.queries;
    recordMetric("search_with_goal_total");
    if (plan.source === "rules") recordMetric("search_plan_rules_used_total");
  }

  let connectorResult;
  try {
    connectorResult = await connector.search({
      keywords: effectiveKeywords,
      limit: input.limit,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      language: input.language,
      accessToken,
    });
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
    const sourcePosts = sortByPublishedAtDesc(
      connectorResult.posts,
      (post) => post.publishedAt,
    ).slice(0, input.limit);
    const retrievedFallback = new Date().toISOString();
    const analysisCap = getAiAnalysisCapPerSearch();
    const entries: SearchResultItem[] = [];
    let queuedCount = 0;

    for (let index = 0; index < sourcePosts.length; index += 1) {
      const sourcePost = sourcePosts[index];
      const savedPost = await store.upsertPost({
        userId,
        source: input.source,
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
      } else if (index >= analysisCap) {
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
    if (input.analyze && sourcePosts.length > analysisCap) {
      const capNote = `AI analysis was limited to the first ${analysisCap} results.`;
      note = note ? `${note} ${capNote}` : capNote;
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
        source: input.source,
        status,
        items: results,
        hasMore: connectorResult.hasMore,
        note,
        diagnostics: connectorResult.diagnostics ?? [],
        metrics: summarizeSearchAnalysis(results),
      };
    }

    const visibleEntries = parameters.plan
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
      source: input.source,
      status: "queued",
      items,
      hasMore: connectorResult.hasMore,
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
