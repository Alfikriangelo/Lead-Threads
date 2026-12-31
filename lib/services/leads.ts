import "server-only";
import { randomUUID } from "node:crypto";
import { AI_PROMPT_VERSION, analyzePost, generateReply } from "@/lib/ai";
import {
  analyzeHeuristic,
  applyContentAwareGuards,
} from "@/lib/ai/heuristic";
import { ApiError } from "@/lib/api";
import { checkCkelepelPostForOwnReply } from "@/lib/connectors/ckelepel";
import {
  canResolveThreadsReplyTargetFromPermalink,
  hasOwnThreadsReplyInConversation,
  publishThreadsReply,
  requiresThreadsPermalinkResolution,
  resolveThreadsReplyTargetId,
} from "@/lib/connectors/threads";
import { ConnectorError } from "@/lib/connectors/types";
import { decryptSecret } from "@/lib/crypto";
import {
  applyLeadFilters,
  isThreadsReplyTarget,
  type ConnectedAccount,
  type LeadAnalysisRecord,
  type LeadDetail,
  type LeadListItem,
  type LeadRecord,
  type PostRecord,
  type ReplySendSource,
  type ReplySuggestionRecord,
} from "@/lib/domain";
import {
  getThreadsConfig,
  isThreadsConfigured,
  isEngineMode,
} from "@/lib/env";
import { calibrateAnalysisWithLearning } from "@/lib/learning";
import { THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import { getStore, type DataStore } from "@/lib/store";
import { engineData } from "@/lib/engine-api";
import type {
  ImportInput,
  LeadListQuery,
  UpdateLeadInput,
} from "@/lib/validation";
import { savePostAnalysis } from "./analysis";
import { getReplyQualityPromptContextForUser } from "./reply-quality";
import { loadThreadsHomeFeedCookieForSearch } from "./threads-home-feed";

export type LeadListResult = {
  items: LeadListItem[];
  page: number;
  limit: number;
  total: number;
  allTotal?: number;
  hasMore: boolean;
};

export async function listLeadsForUser(
  userId: string,
  query: LeadListQuery,
): Promise<LeadListResult> {
  const store = await getStore();
  if (store.listLeadsPage) {
    const page = await store.listLeadsPage(userId, {
      status: query.status,
      priority: query.priority,
      category: query.category,
      source: query.source,
      query: query.q,
      page: query.page,
      limit: query.limit,
    });
    return {
      items: page.items,
      page: page.page,
      limit: page.limit,
      total: page.total,
      allTotal: page.allTotal,
      hasMore: page.hasMore,
    };
  }
  const all = await store.listLeads(userId);
  const filtered = applyLeadFilters(all, {
    status: query.status,
    priority: query.priority,
    category: query.category,
    source: query.source,
    query: query.q,
  });
  const start = (query.page - 1) * query.limit;
  const items = filtered.slice(start, start + query.limit);
  return {
    items,
    page: query.page,
    limit: query.limit,
    total: filtered.length,
    allTotal: all.length,
    hasMore: start + items.length < filtered.length,
  };
}

export async function getLeadForUser(
  userId: string,
  leadId: string,
): Promise<LeadDetail> {
  const store = await getStore();
  const lead = await store.getLeadDetail(userId, leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  return lead;
}

export async function saveLeadForUser(
  userId: string,
  postId: string,
  analysisId?: string,
  options: { store?: DataStore } = {},
): Promise<LeadRecord> {
  const store = options.store ?? (await getStore());
  const post = await store.getPost(userId, postId);
  if (!post) {
    throw new ApiError(
      "NOT_FOUND",
      "That post could not be found. Run the search again.",
      404,
    );
  }

  let analysis: LeadAnalysisRecord | null = null;
  if (analysisId) {
    analysis = await store.getAnalysis(userId, analysisId);
    if (!analysis || analysis.postId !== postId) {
      throw new ApiError(
        "NOT_FOUND",
        "That post or analysis could not be found. Run the search again.",
        404,
      );
    }
  } else {
    analysis = await store.getAnalysisByPost(userId, postId);
    if (!analysis) {
      // Failed or skipped posts stay saveable: attach a deterministic local
      // relevant/not-relevant classification before creating the lead.
      const learningProfile = await store.getUserLearningProfile(userId);
      const heuristic = applyContentAwareGuards(
        calibrateAnalysisWithLearning(
          analyzeHeuristic({
            content: post.content,
            authorIdentifier: post.authorIdentifier,
            publishedAt: post.publishedAt,
          }),
          post.content,
          learningProfile?.preferences,
        ),
        post.content,
      );
      analysis = await savePostAnalysis(store, userId, postId, heuristic, {
        modelProvider: "demo-heuristic",
        modelName: "heuristic",
        promptVersion: AI_PROMPT_VERSION,
      });
    }
  }
  return store.createLead(userId, postId, analysis.id);
}

export async function updateLeadForUser(
  userId: string,
  leadId: string,
  patch: UpdateLeadInput,
): Promise<LeadRecord> {
  const store = await getStore();
  const updated = await store.updateLead(userId, leadId, {
    status: patch.status,
    notes: patch.notes,
  });
  if (!updated) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  return updated;
}

export async function deleteLeadForUser(
  userId: string,
  leadId: string,
): Promise<void> {
  const store = await getStore();
  const deleted = await store.deleteLead(userId, leadId);
  if (!deleted) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
}

/**
 * Runs or reruns analysis for a saved lead. Updates the analysis record linked
 * to the post and returns the persisted assessment with model metadata.
 */
export async function analyzeLeadForUser(
  userId: string,
  leadId: string,
): Promise<LeadAnalysisRecord> {
  const store = await getStore();
  const lead = await store.getLeadDetail(userId, leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  const learningProfile = await store.getUserLearningProfile(userId);
  const qualityContext = await getReplyQualityPromptContextForUser(userId, {
    store,
  });
  const { analysis, modelProvider, modelName, promptVersion } = await analyzePost(
    {
      content: lead.post.content,
      authorIdentifier: lead.post.authorIdentifier,
      publishedAt: lead.post.publishedAt,
    },
    {
      learningPreferences: learningProfile?.preferences,
      qualityContext,
    },
  );
  return savePostAnalysis(store, userId, lead.postId, analysis, {
    modelProvider,
    modelName,
    promptVersion,
  });
}

/**
 * Manual import: stores the pasted post, analyzes it with the active AI
 * provider, and saves it as a new lead. Missing optional metadata remains null.
 */
export async function importManualLead(
  userId: string,
  input: ImportInput,
): Promise<{ leadId: string; postId: string; analysisId: string }> {
  const store = await getStore();
  const publishedAt = input.publishedAt
    ? `${input.publishedAt}T12:00:00.000Z`
    : null;
  const retrievedAt = new Date().toISOString();

  const post = await store.upsertPost({
    userId,
    source: "manual",
    externalPostId: `manual-${randomUUID()}`,
    authorIdentifier: input.authorIdentifier ?? null,
    content: input.content,
    permalink: input.permalink ?? null,
    publishedAt,
    retrievedAt,
  });

  const learningProfile = await store.getUserLearningProfile(userId);
  const qualityContext = await getReplyQualityPromptContextForUser(userId, {
    store,
  });
  const { analysis, modelProvider, modelName, promptVersion } = await analyzePost(
    {
      content: input.content,
      authorIdentifier: post.authorIdentifier,
      publishedAt: post.publishedAt,
    },
    {
      learningPreferences: learningProfile?.preferences,
      qualityContext,
    },
  );

  const savedAnalysis = await savePostAnalysis(
    store,
    userId,
    post.id,
    analysis,
    {
      modelProvider,
      modelName,
      promptVersion,
    },
  );

  const lead = await store.createLead(userId, post.id, savedAnalysis.id);
  return { leadId: lead.id, postId: post.id, analysisId: savedAnalysis.id };
}

export async function generateDraftReplyForLead(
  userId: string,
  leadId: string,
  options: {
    store?: DataStore;
    now?: () => Date;
    deadlineAt?: number;
  } = {},
): Promise<ReplySuggestionRecord> {
  const store = options.store ?? (await getStore());
  const lead = await store.getLeadDetail(userId, leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  // Callers may inject a simulated clock; translate the remaining budget onto
  // the real clock used by provider timeout/deadline checks.
  const realDeadlineAt =
    options.deadlineAt === undefined
      ? undefined
      : Date.now() +
        Math.max(
          0,
          options.deadlineAt - (options.now?.() ?? new Date()).getTime(),
        );
  const qualityContext = await getReplyQualityPromptContextForUser(userId, {
    store,
  });
  const draft = await generateReply(
    {
      content: lead.post.content,
      authorIdentifier: lead.post.authorIdentifier,
      analysis: lead.analysis,
    },
    {
      ...(qualityContext ? { qualityContext } : {}),
      ...(realDeadlineAt === undefined
        ? {}
        : { groqDeps: { deadlineAt: realDeadlineAt } }),
    },
  );
  return store.createReply({
    userId,
    leadId,
    generatedContent: draft.content,
    modelProvider: draft.modelProvider,
  });
}

export type ReplySendReadiness = {
  ready: boolean;
  postSendable: boolean;
  reason: string | null;
};

function isConnectionExpired(connection: ConnectedAccount): boolean {
  return (
    connection.connectionStatus === "expired" ||
    (connection.tokenExpiresAt
      ? Date.parse(connection.tokenExpiresAt) <= Date.now()
      : false)
  );
}

/** Safe, user-facing readiness for sending a reply through the Meta API. */
export async function getReplySendReadinessForUser(
  userId: string,
  post: Pick<PostRecord, "source" | "externalPostId" | "permalink">,
  options: { store?: DataStore } = {},
): Promise<ReplySendReadiness> {
  if (!isThreadsReplyTarget(post)) {
    return {
      ready: false,
      postSendable: false,
      reason:
        "This post is from demo data or a manual import, so it cannot be sent directly. Copy the reply and post it yourself.",
    };
  }
  if (
    requiresThreadsPermalinkResolution(post.source) &&
    !canResolveThreadsReplyTargetFromPermalink(post.permalink)
  ) {
    return {
      ready: false,
      postSendable: false,
      reason:
        "This Threads post is missing a valid public permalink, so its reply target cannot be verified. Copy the reply and post it yourself.",
    };
  }
  if (isEngineMode()) {
    const data = await engineData<{
      items?: Array<{ source: string; state: string; message?: string }>;
    }>("/api/data-sources");
    const threads = (data.items ?? []).find(
      (item) => item.source === "threads",
    );
    if (!threads || threads.state === "not_configured") {
      return {
        ready: false,
        postSendable: true,
        reason:
          "Direct send is currently unavailable. Copy the reply and post it yourself.",
      };
    }
    if (threads.state === "not_connected") {
      return {
        ready: false,
        postSendable: true,
        reason:
          "Connect your Threads account in Settings to send replies directly from here.",
      };
    }
    if (threads.state === "expired") {
      return {
        ready: false,
        postSendable: true,
        reason:
          "Your Threads connection has expired. Reconnect Threads in Settings to send replies directly.",
      };
    }
    if (threads.state === "connected") {
      return { ready: true, postSendable: true, reason: null };
    }
    return {
      ready: false,
      postSendable: true,
      reason:
        threads.message ??
        "Direct send is currently unavailable. Copy the reply and post it yourself.",
    };
  }
  if (!isThreadsConfigured()) {
    return {
      ready: false,
      postSendable: true,
      reason:
        "Direct send is currently unavailable. Copy the reply and post it yourself.",
    };
  }
  const store = options.store ?? (await getStore());
  const connection = await store.getConnection(userId, "threads");
  if (!connection || connection.connectionStatus === "disconnected") {
    return {
      ready: false,
      postSendable: true,
      reason:
        "Connect your Threads account in Settings to send replies directly from here.",
    };
  }
  if (isConnectionExpired(connection)) {
    return {
      ready: false,
      postSendable: true,
      reason:
        "Your Threads connection has expired. Reconnect Threads in Settings to send replies directly.",
    };
  }
  return { ready: true, postSendable: true, reason: null };
}

const REPLY_ALREADY_COMMENTED_CODE = "REPLY_ALREADY_COMMENTED";

function alreadyCommentedError(): ApiError {
  return new ApiError(
    REPLY_ALREADY_COMMENTED_CODE,
    "You already commented on this Threads post, so no new reply was sent.",
    409,
  );
}

/** True when sending was skipped because the account already commented there. */
export function isAlreadyCommentedReplyError(error: unknown): boolean {
  return error instanceof ApiError && error.code === REPLY_ALREADY_COMMENTED_CODE;
}

/**
 * Public-page fallback for checking existing comments when the Meta token
 * lacks the reply-read permission. Returns null when verification was not
 * possible so callers can fail closed instead of posting a duplicate comment.
 */
async function tryPublicOwnReplyFallback(input: {
  store: DataStore;
  userId: string;
  post: PostRecord;
  connection: ConnectedAccount;
  deadlineAt?: number;
}): Promise<boolean | null> {
  if (!input.post.permalink) return null;
  const remainingMs =
    input.deadlineAt === undefined
      ? undefined
      : input.deadlineAt - Date.now();
  if (remainingMs !== undefined && remainingMs <= 0) return null;

  let cookie: string | undefined;
  try {
    cookie = (
      await loadThreadsHomeFeedCookieForSearch({
        userId: input.userId,
        store: input.store,
      })
    ).cookie;
  } catch {
    // Only the owner has a saved session cookie; public replies may still work
    // without one.
    cookie = undefined;
  }

  try {
    const result = await checkCkelepelPostForOwnReply(
      {
        permalink: input.post.permalink,
        username: input.connection.username,
        userId: input.connection.providerUserId,
      },
      {
        cookie,
        ...(remainingMs === undefined
          ? {}
          : { timeoutMs: Math.min(12_000, Math.max(1_000, remainingMs)) }),
      },
    );
    return result.hasOwnReply;
  } catch {
    return null;
  }
}

/**
 * Refuses to send when the connected account already replied anywhere in the
 * post's conversation, whether that comment came from an earlier automations
 * run or was written manually in the Threads app.
 */
async function assertNoOwnThreadsComment(input: {
  store: DataStore;
  userId: string;
  post: PostRecord;
  connection: ConnectedAccount;
  accessToken: string;
  mediaId: string;
  deadlineAt?: number;
}): Promise<void> {
  let primaryError: unknown = null;
  try {
    const hasOwnReply = await hasOwnThreadsReplyInConversation({
      mediaId: input.mediaId,
      accessToken: input.accessToken,
      username: input.connection.username,
      deadlineAt: input.deadlineAt,
    });
    if (hasOwnReply) throw alreadyCommentedError();
    return;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    primaryError = error;
  }

  // The Meta token may not have `threads_read_replies` yet (for example an
  // older connection) or the Graph read can fail transiently. Re-check through
  // the gated public page; only send when that check positively completes.
  const fallback = await tryPublicOwnReplyFallback(input);
  if (fallback === true) throw alreadyCommentedError();
  if (fallback === false) return;
  if (
    primaryError instanceof ConnectorError &&
    primaryError.code !== "not_authorized"
  ) {
    throw primaryError;
  }
  throw new ConnectorError(
    "not_authorized",
    "Threads could not verify whether you already commented on this post. Reconnect Threads in Settings and approve reply-reading permission, then try again.",
  );
}

/**
 * Publishes the reply draft to Threads through the Meta Threads API using the
 * user's connected account, then records the sent content and remote reply ID.
 */
export async function sendReplyForUser(
  userId: string,
  replyId: string,
  content: string,
  options: {
    store?: DataStore;
    now?: () => Date;
    deadlineAt?: number;
    sendSource?: ReplySendSource;
  } = {},
): Promise<ReplySuggestionRecord> {
  const store = options.store ?? (await getStore());
  const reply = await store.getReply(userId, replyId);
  if (!reply) {
    throw new ApiError("NOT_FOUND", "Reply draft not found.", 404);
  }
  if (reply.sentAt) {
    throw new ApiError(
      "REPLY_ALREADY_SENT",
      "This reply was already sent to Threads.",
      409,
    );
  }
  const text = content.trim();
  if (!text) {
    throw new ApiError("VALIDATION_ERROR", "Reply cannot be empty.", 400);
  }
  if (text.length > THREADS_REPLY_MAX_CHARS) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Keep the reply under ${THREADS_REPLY_MAX_CHARS} characters.`,
      400,
    );
  }

  const lead = await store.getLeadDetail(userId, reply.leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  if (!isThreadsReplyTarget(lead.post)) {
    throw new ApiError(
      "REPLY_NOT_SENDABLE",
      "Only live Threads posts can be replied to directly. Copy this reply and post it yourself.",
      422,
    );
  }
  if (
    requiresThreadsPermalinkResolution(lead.post.source) &&
    !canResolveThreadsReplyTargetFromPermalink(lead.post.permalink)
  ) {
    throw new ApiError(
      "REPLY_NOT_SENDABLE",
      "This Threads post is missing a valid public permalink, so its reply target cannot be verified. Copy the reply and post it yourself.",
      422,
    );
  }
  if (!isThreadsConfigured()) {
    throw new ConnectorError(
      "not_configured",
      "Sending replies is currently unavailable. Copy the reply and post it yourself.",
    );
  }
  const connection = await store.getConnection(userId, "threads");
  if (!connection || connection.connectionStatus === "disconnected") {
    throw new ConnectorError(
      "not_connected",
      "Connect your Threads account in Settings before sending replies directly.",
    );
  }
  if (isConnectionExpired(connection)) {
    throw new ConnectorError(
      "token_expired",
      "Your Threads connection has expired. Reconnect Threads in Settings.",
    );
  }
  const { encryptionKey } = getThreadsConfig();
  if (!encryptionKey) {
    throw new ConnectorError(
      "not_configured",
      "Sending replies is not available right now. Copy the reply and post it yourself.",
    );
  }
  let accessToken: string;
  try {
    accessToken = decryptSecret(connection.accessTokenEncrypted, encryptionKey);
  } catch {
    throw new ConnectorError(
      "not_authorized",
      "Your Threads connection could not be read. Reconnect Threads in Settings and try again.",
    );
  }

  const nowMs = (options.now?.() ?? new Date()).getTime();
  if (options.deadlineAt !== undefined && nowMs >= options.deadlineAt) {
    throw new ConnectorError(
      "timeout",
      "Sending ran out of time for this run. It will continue on the next run.",
    );
  }
  // Deadlines are expressed in the caller's clock domain (which may be an
  // injected simulated clock in tests), while connector timeouts run on the
  // real clock. Translate the remaining budget exactly once.
  const remainingMs =
    options.deadlineAt === undefined
      ? undefined
      : Math.max(1, options.deadlineAt - nowMs);
  const realDeadlineAt =
    remainingMs === undefined ? undefined : Date.now() + remainingMs;
  const replyToId = await resolveThreadsReplyTargetId(
    {
      source: lead.post.source,
      externalPostId: lead.post.externalPostId,
      permalink: lead.post.permalink,
    },
    realDeadlineAt === undefined ? {} : { timeoutMs: remainingMs },
  );
  await assertNoOwnThreadsComment({
    store,
    userId,
    post: lead.post,
    connection,
    accessToken,
    mediaId: replyToId,
    deadlineAt: realDeadlineAt,
  });
  const { remoteReplyId } = await publishThreadsReply(
    {
      threadsUserId: connection.providerUserId,
      accessToken,
      text,
      replyToId,
    },
    realDeadlineAt === undefined ? {} : { deadlineAt: realDeadlineAt },
  );
  const sent = await store.markReplySent(userId, reply.id, {
    content: text,
    sentAt: (options.now?.() ?? new Date()).toISOString(),
    remoteReplyId,
    sendSource: options.sendSource ?? "manual",
  });
  if (!sent) {
    throw new ApiError(
      "REPLY_ALREADY_SENT",
      "This reply was already sent to Threads.",
      409,
    );
  }
  try {
    await store.upsertReplyOutcome({
      userId,
      replyId: sent.id,
      leadId: lead.id,
      sentAt: sent.sentAt,
      modelProvider: reply.modelProvider,
      promptVersion: lead.analysis.promptVersion ?? null,
      leadScore: lead.analysis.score,
      leadCategory: lead.analysis.classification,
    });
  } catch {
    // Outcome tracking is best effort and must never fail a published reply.
  }
  return sent;
}
