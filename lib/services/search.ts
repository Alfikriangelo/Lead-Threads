import "server-only";
import { analyzePost } from "@/lib/ai";
import { ConnectorError, getConnector } from "@/lib/connectors";
import type { ConnectorDiagnostic } from "@/lib/connectors/types";
import { decryptSecret } from "@/lib/crypto";
import {
  ApiError,
  connectorErrorResponse,
} from "@/lib/api";
import type {
  LeadAnalysisRecord,
  PostRecord,
  SearchHistoryRecord,
  SearchParameters,
  SearchSource,
  SearchStatus,
} from "@/lib/domain";
import { getThreadsConfig, isThreadsConfigured } from "@/lib/env";
import { getStore } from "@/lib/store";
import type { SearchInput } from "@/lib/validation";

export type SearchResultItem = {
  post: PostRecord;
  analysis: LeadAnalysisRecord | null;
  /** Safe per-post AI error message when analysis failed or was skipped. */
  analysisError?: string | null;
  leadId: string | null;
};

export type SearchOutcome = {
  history: SearchHistoryRecord;
  source: SearchSource;
  status: SearchStatus;
  items: SearchResultItem[];
  hasMore: boolean;
  note: string | null;
  diagnostics: ConnectorDiagnostic[];
};

const MAX_RESULTS_TO_ANALYZE = 25;
const AI_CONCURRENCY = 3;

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
    { length: Math.min(limit, items.length) },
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

/**
 * Runs a keyword search against an authorized source, saves posts, optionally
 * analyzes each post with the configured AI provider, and records the history
 * entry (including failed and rate-limited attempts). Partial AI failures keep
 * the source result and mark only that item's analysis as unavailable.
 */
export async function runSearch(
  userId: string,
  input: SearchInput,
): Promise<SearchOutcome> {
  const store = await getStore();

  const parameters: SearchParameters = {
    keywords: input.keywords,
    limit: input.limit,
    analyze: input.analyze,
  };
  if (input.dateFrom) parameters.dateFrom = input.dateFrom;
  if (input.dateTo) parameters.dateTo = input.dateTo;
  if (input.category) parameters.category = input.category;
  if (input.analysisStatus && input.analysisStatus !== "all") {
    parameters.analysisStatus = input.analysisStatus;
  }
  const summary = input.keywords.join(", ");

  const recordHistory = (
    status: SearchStatus,
    resultCount: number,
    message: string | null,
    code: string | null,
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
      completedAt: new Date().toISOString(),
    });

  const connector = getConnector(input.source);
  if (input.source === "threads" && !isThreadsConfigured()) {
    const message =
      "The Meta Threads API source is not enabled on this deployment. Use Threads (ckelepel) instead.";
    await recordHistory("failed", 0, message, "SOURCE_DISABLED");
    throw new ConnectorError("disabled", message);
  }
  if (
    (input.dateFrom || input.dateTo) &&
    !connector.capabilities.dateFilters
  ) {
    const message =
      "Date filters are not supported by the selected source. Remove the date filter and try again.";
    await recordHistory("failed", 0, message, "UNSUPPORTED_FILTER");
    throw new ApiError("UNSUPPORTED_FILTER", message, 422);
  }
  if (input.keywords.length > 1 && !connector.capabilities.multiKeyword) {
    const message =
      "This source does not support multiple keywords in one search.";
    await recordHistory("failed", 0, message, "UNSUPPORTED_FILTER");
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
      throw error;
    }
    const { encryptionKey } = getThreadsConfig();
    if (!encryptionKey) {
      const error = new ConnectorError(
        "not_configured",
        "Threads token encryption is not configured on this deployment.",
      );
      await recordHistory("failed", 0, error.message, "SOURCE_DISABLED");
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
      throw error;
    }
  }

  let connectorResult;
  try {
    connectorResult = await connector.search({
      keywords: input.keywords,
      limit: input.limit,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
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
    throw error;
  }

  try {
    const sourcePosts = connectorResult.posts.slice(0, input.limit);
    const retrievedFallback = new Date().toISOString();
    let analysisFailures = 0;

    const items = await mapWithConcurrency(
      sourcePosts,
      AI_CONCURRENCY,
      async (sourcePost, index): Promise<SearchResultItem> => {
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

        if (!input.analyze || index >= MAX_RESULTS_TO_ANALYZE) {
          return {
            post: savedPost,
            analysis: null,
            analysisError: null,
            leadId: null,
          };
        }

        try {
          const { analysis, modelProvider, modelName, promptVersion } =
            await analyzePost({
              content: sourcePost.content,
              authorIdentifier: sourcePost.authorIdentifier,
              publishedAt: sourcePost.publishedAt,
            });
          const savedAnalysis = await store.upsertAnalysis({
            userId,
            postId: savedPost.id,
            isRelevant: analysis.isRelevant,
            classification: analysis.classification,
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
          return {
            post: savedPost,
            analysis: savedAnalysis,
            analysisError: null,
            leadId: null,
          };
        } catch (error) {
          analysisFailures += 1;
          return {
            post: savedPost,
            analysis: null,
            analysisError: errorMessage(
              error,
              "AI analysis failed for this post.",
            ),
            leadId: null,
          };
        }
      },
    );

    let results = items;
    if (input.category) {
      results = results.filter(
        (item) => item.analysis?.classification === input.category,
      );
    }
    if (input.analysisStatus === "relevant") {
      results = results.filter((item) => item.analysis?.isRelevant === true);
    } else if (input.analysisStatus === "not_relevant") {
      results = results.filter((item) => item.analysis?.isRelevant === false);
    }

    const leadList = await store.listLeads(userId);
    const leadByPost = new Map(leadList.map((lead) => [lead.postId, lead.id]));
    results = results.map((item) => ({
      ...item,
      leadId: leadByPost.get(item.post.id) ?? null,
    }));

    const partial = analysisFailures > 0;
    const status: SearchStatus =
      results.length === 0 ? "empty" : partial ? "partial" : "completed";

    let note = connectorResult.note ?? null;
    if (input.analyze && sourcePosts.length > MAX_RESULTS_TO_ANALYZE) {
      const capNote = `AI analysis was limited to the first ${MAX_RESULTS_TO_ANALYZE} results.`;
      note = note ? `${note} ${capNote}` : capNote;
    }

    const history = await recordHistory(status, results.length, null, null);

    return {
      history,
      source: input.source,
      status,
      items: results,
      hasMore: connectorResult.hasMore,
      note,
      diagnostics: connectorResult.diagnostics ?? [],
    };
  } catch (error) {
    await recordHistory(
      "failed",
      0,
      errorMessage(error, "The search could not be completed."),
      errorCode(error),
    );
    throw error;
  }
}
