import "server-only";
import {
  isAutomationAlertSeverity,
  isAutomationEventLevel,
  isAutomationJobStatus,
  isAutomationJobType,
  isLeadCategory,
  isLocalLeadConfidence,
  isLocalWebsiteFilter,
  isLocalWebsiteStatus,
  isPostIntent,
  isReplyOutcomeEvaluation,
  isReplyRejectionReason,
  isReplySendSource,
  isScheduleRunStatus,
  isSearchPostLanguage,
  isSearchSource,
  isThreadsCommunityId,
  normalizeThreadsCommunityIds,
  applyLeadFilters,
  replySendSourcesForTrigger,
  sortByPublishedAtDesc,
  type AnalysisFeedback,
  type AutomationAlertRecord,
  type AutomationEventRecord,
  type AutomationJobRecord,
  type AutomationMetadata,
  type AutomationReplyClaim,
  type AutomationSentReply,
  type ConnectedAccount,
  type ConnectionStatus,
  type DataSource,
  type LeadAnalysisRecord,
  type LeadCategory,
  type LeadDetail,
  type LeadListItem,
  type LeadRecord,
  type LeadStatus,
  type LocalBusinessLeadRecord,
  type LocalLeadSearchAreaInput,
  type LocalLeadSearchAreaRecord,
  type LocalLeadUpsertInput,
  type PostRecord,
  type Priority,
  type ReplyOutcomeRecord,
  type ReplySuggestionRecord,
  type SearchHistoryRecord,
  type SearchParameters,
  type SearchResultItem,
  type SearchSchedule,
  type SearchScheduleRun,
  type SearchScheduleRunTrigger,
  type SearchStatus,
  type ThreadsHomeFeedCookie,
  type User,
  type UserLearningProfile,
} from "@/lib/domain";
import { isOrphanedAutomationJob } from "@/lib/automation-jobs";
import {
  sanitizeAutomationMetadata,
  sanitizeAutomationText,
} from "@/lib/observability";
import { normalizeLearnedPreferences } from "@/lib/learning";
import { buildSearchResultPage } from "@/lib/search-results-page";
import type { SupabaseServerClient } from "./supabase/server";
import type {
  ClaimAutomationJobInput,
  ClaimAutomationReplyInput,
  ClaimedSearchResultAnalysis,
  CreateReplyInput,
  CreateSearchHistoryInput,
  DataStore,
  EnqueueAutomationJobInput,
  ListAutomationEventsOptions,
  ListAutomationJobsOptions,
  LeadListPageQuery,
  LeadListPageResult,
  ListAutomationSentRepliesOptions,
  LocalLeadListQuery,
  LocalLeadPageResult,
  MarkReplySentInput,
  RecoverOrphanedAutomationJobsInput,
  RecoverOrphanedAutomationJobsResult,
  RecordAutomationAlertInput,
  RecordAutomationEventInput,
  SaveConnectionInput,
  SearchHistoryAutomationOutcomeCounts,
  SearchHistoryResultInput,
  SearchResultListQuery,
  SearchResultPageResult,
  UpdateSearchHistoryInput,
  UpdateSearchResultStatusInput,
  UpdateSearchScheduleRunInput,
  UpdateSearchScheduleRunRecordInput,
  UpsertAnalysisInput,
  UpsertPostInput,
  UpsertReplyOutcomeInput,
} from "./types";

type Row = Record<string, unknown>;

function asRow(value: unknown): Row {
  return value && typeof value === "object" ? (value as Row) : {};
}

function asRows(value: unknown): Row[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Row => Boolean(item) && typeof item === "object",
      )
    : [];
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

/** Engine rows store nullable booleans as INTEGER 0/1 or TEXT. */
function asNullableBoolean(value: unknown): boolean | null {
  if (value === null || value === undefined || value === "") return null;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "t", "yes"].includes(normalized)) return true;
    if (["false", "0", "f", "no"].includes(normalized)) return false;
  }
  return null;
}

function fail(context: string, error: { message?: string } | null): never {
  throw new Error(`${context}: ${error?.message ?? "unknown database error"}`);
}

function mapUser(row: Row): User {
  return {
    id: asString(row.id),
    email: asString(row.email),
    fullName: asString(row.full_name),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapConnection(row: Row): ConnectedAccount {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    provider: "threads",
    providerUserId: asString(row.provider_user_id),
    username: asString(row.username),
    accessTokenEncrypted: asString(row.access_token_encrypted),
    tokenExpiresAt: asNullableString(row.token_expires_at),
    connectionStatus: (asString(row.connection_status, "connected") ||
      "connected") as ConnectionStatus,
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapThreadsHomeFeedCookie(row: Row): ThreadsHomeFeedCookie {
  return {
    userId: asString(row.user_id),
    cookieEncrypted: asString(row.cookie_encrypted),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapSearchHistory(row: Row): SearchHistoryRecord {
  const parameters =
    row.parameters && typeof row.parameters === "object"
      ? (row.parameters as SearchParameters)
      : {};
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    dataSource: asString(row.data_source, "demo") as DataSource,
    keyword: asString(row.keyword),
    parameters,
    status: asString(row.status, "completed") as SearchStatus,
    resultCount: asNumber(row.result_count),
    errorMessage: asNullableString(row.error_message),
    errorCode: asNullableString(row.error_code),
    completedAt:
      asNullableString(row.completed_at) ?? asString(row.created_at),
    createdAt: asString(row.created_at),
  };
}

function mapPost(row: Row): PostRecord {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    source: asString(row.source, "demo") as DataSource,
    externalPostId: asString(row.external_post_id),
    authorIdentifier: asNullableString(row.author_identifier),
    content: asString(row.content),
    permalink: asNullableString(row.permalink),
    publishedAt: asNullableString(row.published_at),
    retrievedAt: asNullableString(row.retrieved_at),
    communityId: isThreadsCommunityId(row.community_id)
      ? row.community_id
      : null,
    seenInSearchAt: asNullableString(row.seen_in_search_at),
    createdAt: asString(row.created_at),
  };
}

function mapRequirements(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function mapAnalysis(row: Row): LeadAnalysisRecord {
  return {
    id: asString(row.id),
    postId: asString(row.post_id),
    userId: asString(row.user_id),
    isRelevant: asBoolean(row.is_relevant),
    classification: asString(row.classification, "Not Relevant") as LeadCategory,
    intent: asString(row.intent),
    businessContext: asNullableString(row.business_context),
    requirements: mapRequirements(row.requirements),
    intentScore: asNumber(row.intent_score),
    relevanceScore: asNumber(row.relevance_score),
    specificityScore: asNumber(row.specificity_score),
    opportunityScore: asNumber(row.opportunity_score),
    score: asNumber(row.score),
    priority: asString(row.priority, "Low") as Priority,
    explanation: asString(row.explanation),
    suggestedReply: asNullableString(row.suggested_reply),
    modelProvider: asString(row.model_provider),
    modelName: asNullableString(row.model_name),
    promptVersion: asNullableString(row.prompt_version),
    goalMatch: asNullableBoolean(row.goal_match),
    goalMatchReason: asNullableString(row.goal_match_reason),
    goalText: asNullableString(row.goal_text),
    postIntent: isPostIntent(row.post_intent) ? row.post_intent : null,
    topics: mapRequirements(row.topics),
    feedback:
      row.feedback === "relevant" || row.feedback === "irrelevant"
        ? (row.feedback as AnalysisFeedback)
        : null,
    feedbackUpdatedAt: asNullableString(row.feedback_updated_at),
    createdAt: asString(row.created_at),
  };
}

function mapLearningProfile(row: Row): UserLearningProfile {
  return {
    userId: asString(row.user_id),
    feedbackFingerprint: asString(row.feedback_fingerprint),
    feedbackCount: asNumber(row.feedback_count),
    relevantCount: asNumber(row.relevant_count),
    irrelevantCount: asNumber(row.irrelevant_count),
    lastLearnedAt: asString(row.last_learned_at),
    updatedAt: asString(row.updated_at),
    preferences: normalizeLearnedPreferences(row.preferences),
  };
}

function mapSearchSchedule(row: Row): SearchSchedule {
  const keywords = Array.isArray(row.keywords)
    ? row.keywords.filter((item): item is string => typeof item === "string")
    : [];
  const limit = Math.min(200, Math.max(1, Math.floor(asNumber(row.result_limit) || 20)));
  const maxRepliesPerRun = Math.min(
    20,
    Math.max(1, Math.floor(asNumber(row.max_replies_per_run) || 3)),
  );
  return {
    userId: asString(row.user_id),
    enabled: asBoolean(row.enabled),
    goal: asString(row.goal),
    keywords,
    source: isSearchSource(row.source) ? row.source : "ckelepel_threads",
    language: isSearchPostLanguage(row.language) ? row.language : "all",
    limit,
    autoReply: asBoolean(row.auto_reply),
    maxRepliesPerRun,
    communityIds: normalizeThreadsCommunityIds(
      Array.isArray(row.community_ids)
        ? row.community_ids.filter(
            (item): item is string => typeof item === "string",
          )
        : [],
    ),
    lastRunAt: asNullableString(row.last_run_at),
    lastRunStatus: isScheduleRunStatus(row.last_run_status)
      ? row.last_run_status
      : null,
    lastRunError: asNullableString(row.last_run_error),
    lastFetchedCount: Math.max(0, asNumber(row.last_fetched_count)),
    lastRepliedCount: Math.max(0, asNumber(row.last_replied_count)),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapSearchScheduleRun(row: Row): SearchScheduleRun {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    trigger: row.trigger === "manual" ? "manual" : "hourly",
    status: isScheduleRunStatus(row.status) ? row.status : "failed",
    goal: asString(row.goal),
    keywords: Array.isArray(row.keywords)
      ? row.keywords.filter((item): item is string => typeof item === "string")
      : [],
    source: isSearchSource(row.source) ? row.source : "ckelepel_threads",
    autoReply: asBoolean(row.auto_reply),
    startedAt: asString(row.started_at),
    finishedAt: asString(row.finished_at),
    fetchedCount: Math.max(0, asNumber(row.fetched_count)),
    leadsSavedCount: Math.max(0, asNumber(row.leads_saved_count)),
    repliedCount: Math.max(0, asNumber(row.replied_count)),
    analysisPending: asBoolean(row.analysis_pending),
    searchHistoryId: asNullableString(row.search_history_id),
    errorMessage: asNullableString(row.error_message),
  };
}

function mapLead(row: Row): LeadRecord {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    postId: asString(row.post_id),
    analysisId: asString(row.analysis_id),
    status: asString(row.status, "New") as LeadStatus,
    notes: asString(row.notes),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapReply(row: Row): ReplySuggestionRecord {
  return {
    id: asString(row.id),
    leadId: asString(row.lead_id),
    userId: asString(row.user_id),
    generatedContent: asString(row.generated_content),
    modelProvider: asString(row.model_provider),
    sentAt: asNullableString(row.sent_at),
    remoteReplyId: asNullableString(row.remote_reply_id),
    sendSource: isReplySendSource(row.send_source)
      ? row.send_source
      : "manual",
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapLeadJoin(row: Row): LeadListItem | null {
  const postRow = row.post;
  const analysisRow = row.analysis;
  if (
    !postRow ||
    typeof postRow !== "object" ||
    !analysisRow ||
    typeof analysisRow !== "object"
  ) {
    return null;
  }
  return {
    ...mapLead(row),
    post: mapPost(asRow(postRow)),
    analysis: mapAnalysis(asRow(analysisRow)),
  };
}

function mapJobPayload(value: unknown): AutomationMetadata {
  return sanitizeAutomationMetadata(value);
}

function mapAutomationEvent(row: Row): AutomationEventRecord {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    kind: asString(row.kind, "automation"),
    level: isAutomationEventLevel(row.level) ? row.level : "info",
    message: asString(row.message),
    metadata: mapJobPayload(row.metadata),
    createdAt: asString(row.created_at),
  };
}

function mapAutomationAlert(row: Row): AutomationAlertRecord {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    alertKey: asString(row.alert_key),
    severity: isAutomationAlertSeverity(row.severity)
      ? row.severity
      : "warning",
    title: asString(row.title),
    message: asString(row.message),
    metadata: mapJobPayload(row.metadata),
    firstSeenAt: asString(row.first_seen_at),
    lastSeenAt: asString(row.last_seen_at),
    resolvedAt: asNullableString(row.resolved_at),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapAutomationJob(row: Row): AutomationJobRecord {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    type: isAutomationJobType(row.type) ? row.type : "analysis",
    dedupeKey: asString(row.dedupe_key),
    status: isAutomationJobStatus(row.status) ? row.status : "pending",
    attempts: Math.max(0, asNumber(row.attempts)),
    maxAttempts: Math.max(1, asNumber(row.max_attempts) || 3),
    availableAt: asString(row.available_at),
    leaseExpiresAt: asNullableString(row.lease_expires_at),
    lastError: asNullableString(row.last_error),
    payload: mapJobPayload(row.payload),
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
    completedAt: asNullableString(row.completed_at),
  };
}

function mapAutomationReplyClaim(row: Row): AutomationReplyClaim {
  return {
    userId: asString(row.user_id),
    postId: asString(row.post_id),
    leadId: asString(row.lead_id),
    historyId: asString(row.history_id),
    status: row.status === "sent" ? "sent" : "claimed",
    claimedAt: asString(row.claimed_at),
    leaseExpiresAt: asNullableString(row.lease_expires_at),
    replyId: asNullableString(row.reply_id),
    updatedAt: asString(row.updated_at),
  };
}

function mapReplyOutcome(row: Row): ReplyOutcomeRecord {
  const leadScore =
    row.lead_score === null || row.lead_score === undefined
      ? null
      : asNumber(row.lead_score);
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    replyId: asString(row.reply_id),
    leadId: asString(row.lead_id),
    sentAt: asNullableString(row.sent_at),
    evaluation: isReplyOutcomeEvaluation(row.evaluation)
      ? row.evaluation
      : "pending",
    rejectionReason: isReplyRejectionReason(row.rejection_reason)
      ? row.rejection_reason
      : null,
    rejectionNotes: asNullableString(row.rejection_notes),
    modelProvider: asString(row.model_provider, "unknown") || "unknown",
    promptVersion: asNullableString(row.prompt_version),
    leadScore,
    leadCategory: isLeadCategory(row.lead_category) ? row.lead_category : null,
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at),
  };
}

function mapLocalLead(row: Row): LocalBusinessLeadRecord {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    placeId: asString(row.place_id),
    name: asString(row.name),
    category: asNullableString(row.category),
    address: asNullableString(row.address),
    phone: asNullableString(row.phone),
    websiteUrl: asNullableString(row.website_url),
    websiteStatus: isLocalWebsiteStatus(row.website_status)
      ? row.website_status
      : "NO_WEBSITE",
    googleMapsUrl: asNullableString(row.google_maps_url),
    latitude: asNullableNumber(row.latitude),
    longitude: asNullableNumber(row.longitude),
    rating: asNullableNumber(row.rating),
    reviewCount: asNullableNumber(row.review_count),
    businessStatus: asNullableString(row.business_status),
    source: "google_places",
    confidence: isLocalLeadConfidence(row.confidence)
      ? row.confidence
      : "low",
    contacted: row.contacted === true,
    contactedAt:
      row.contacted === true ? asNullableString(row.contacted_at) : null,
    createdAt: asString(row.created_at),
    updatedAt: asString(row.updated_at) || asString(row.created_at),
  };
}

function mapLocalLeadSearchArea(row: Row): LocalLeadSearchAreaRecord {
  return {
    id: asString(row.id),
    userId: asString(row.user_id),
    query: asString(row.query),
    websiteFilter: isLocalWebsiteFilter(row.website_filter)
      ? row.website_filter
      : "all",
    requirePhone: row.require_phone === true,
    bounds: {
      north: asNumber(row.north),
      south: asNumber(row.south),
      east: asNumber(row.east),
      west: asNumber(row.west),
    },
    fetchedAt: asString(row.fetched_at),
  };
}

/** Supabase Postgres implementation. All queries run through RLS as the user. */
export class SupabaseStore implements DataStore {
  constructor(private readonly supabase: SupabaseServerClient) {}

  async getUser(userId: string): Promise<User | null> {
    const { data, error } = await this.supabase
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .maybeSingle();
    if (error) fail("Could not load profile", error);
    return data ? mapUser(asRow(data)) : null;
  }

  async updateUserFullName(
    userId: string,
    fullName: string,
  ): Promise<User | null> {
    const { data, error } = await this.supabase
      .from("profiles")
      .update({ full_name: fullName })
      .eq("id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not update profile", error);
    return data ? mapUser(asRow(data)) : null;
  }

  async getConnection(
    userId: string,
    provider: "threads",
  ): Promise<ConnectedAccount | null> {
    const { data, error } = await this.supabase
      .from("connected_accounts")
      .select("*")
      .eq("user_id", userId)
      .eq("provider", provider)
      .maybeSingle();
    if (error) fail("Could not load connection", error);
    return data ? mapConnection(asRow(data)) : null;
  }

  async saveConnection(input: SaveConnectionInput): Promise<ConnectedAccount> {
    const { data, error } = await this.supabase
      .from("connected_accounts")
      .upsert(
        {
          user_id: input.userId,
          provider: input.provider,
          provider_user_id: input.providerUserId,
          username: input.username,
          access_token_encrypted: input.accessTokenEncrypted,
          token_expires_at: input.tokenExpiresAt,
          connection_status: "connected",
        },
        { onConflict: "user_id,provider" },
      )
      .select("*")
      .single();
    if (error) fail("Could not save connection", error);
    return mapConnection(asRow(data));
  }

  async setConnectionStatus(
    userId: string,
    provider: "threads",
    status: ConnectionStatus,
  ): Promise<void> {
    const { error } = await this.supabase
      .from("connected_accounts")
      .update({ connection_status: status })
      .eq("user_id", userId)
      .eq("provider", provider);
    if (error) fail("Could not update connection", error);
  }

  async deleteConnection(userId: string, provider: "threads"): Promise<void> {
    const { error } = await this.supabase
      .from("connected_accounts")
      .delete()
      .eq("user_id", userId)
      .eq("provider", provider);
    if (error) fail("Could not delete connection", error);
  }

  async getThreadsHomeFeedCookie(
    userId: string,
  ): Promise<ThreadsHomeFeedCookie | null> {
    const { data, error } = await this.supabase
      .from("threads_home_feed_cookies")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load Threads home-feed cookie", error);
    return data ? mapThreadsHomeFeedCookie(asRow(data)) : null;
  }

  async saveThreadsHomeFeedCookie(input: {
    userId: string;
    cookieEncrypted: string;
  }): Promise<ThreadsHomeFeedCookie> {
    const { data, error } = await this.supabase
      .from("threads_home_feed_cookies")
      .upsert(
        {
          user_id: input.userId,
          cookie_encrypted: input.cookieEncrypted,
        },
        { onConflict: "user_id" },
      )
      .select("*")
      .single();
    if (error) fail("Could not save Threads home-feed cookie", error);
    return mapThreadsHomeFeedCookie(asRow(data));
  }

  async deleteThreadsHomeFeedCookie(userId: string): Promise<void> {
    const { error } = await this.supabase
      .from("threads_home_feed_cookies")
      .delete()
      .eq("user_id", userId);
    if (error) fail("Could not delete Threads home-feed cookie", error);
  }

  async createSearchHistory(
    input: CreateSearchHistoryInput,
  ): Promise<SearchHistoryRecord> {
    const completedAt =
      input.completedAt === undefined
        ? new Date().toISOString()
        : input.completedAt;
    const { data, error } = await this.supabase
      .from("search_history")
      .insert({
        user_id: input.userId,
        data_source: input.dataSource,
        keyword: input.keyword,
        parameters: input.parameters,
        status: input.status,
        result_count: input.resultCount,
        error_message: input.errorMessage,
        error_code: input.errorCode ?? null,
        completed_at: completedAt,
      })
      .select("*")
      .single();
    if (error) fail("Could not save search history", error);
    return mapSearchHistory(asRow(data));
  }

  async listSearchHistory(
    userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchHistoryRecord[]> {
    const start = Math.max(0, offset);
    const { data, error } = await this.supabase
      .from("search_history")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .range(start, start + Math.max(1, limit) - 1);
    if (error) fail("Could not load search history", error);
    return asRows(data).map(mapSearchHistory);
  }

  async countSearchHistory(userId: string): Promise<number> {
    const { count, error } = await this.supabase
      .from("search_history")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (error) fail("Could not count search history", error);
    return count ?? 0;
  }

  async getSearchHistory(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryRecord | null> {
    const { data, error } = await this.supabase
      .from("search_history")
      .select("*")
      .eq("id", historyId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load search history record", error);
    return data ? mapSearchHistory(asRow(data)) : null;
  }

  async findLatestActiveSearchHistory(
    userId: string,
    excludeHistoryId?: string,
  ): Promise<SearchHistoryRecord | null> {
    const base = this.supabase
      .from("search_history")
      .select("*")
      .eq("user_id", userId)
      .in("status", ["queued", "running"]);
    const filtered = excludeHistoryId
      ? base.neq("id", excludeHistoryId)
      : base;
    const { data, error } = await filtered
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) fail("Could not load active search history", error);
    return data ? mapSearchHistory(asRow(data)) : null;
  }

  async updateSearchHistory(
    userId: string,
    historyId: string,
    patch: UpdateSearchHistoryInput,
  ): Promise<SearchHistoryRecord | null> {
    const update: Record<string, unknown> = {};
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.resultCount !== undefined) update.result_count = patch.resultCount;
    if (patch.errorMessage !== undefined) {
      update.error_message = patch.errorMessage;
    }
    if (patch.errorCode !== undefined) update.error_code = patch.errorCode;
    if (patch.completedAt !== undefined) update.completed_at = patch.completedAt;
    if (Object.keys(update).length === 0) {
      return this.getSearchHistory(userId, historyId);
    }
    const { data, error } = await this.supabase
      .from("search_history")
      .update(update)
      .eq("id", historyId)
      .eq("user_id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not update search history", error);
    return data ? mapSearchHistory(asRow(data)) : null;
  }

  async setSearchHistoryResults(
    userId: string,
    historyId: string,
    results: Array<string | SearchHistoryResultInput>,
  ): Promise<void> {
    const history = await this.getSearchHistory(userId, historyId);
    if (!history) return;

    const { error: deleteError } = await this.supabase
      .from("search_history_results")
      .delete()
      .eq("search_id", historyId)
      .eq("user_id", userId);
    if (deleteError) {
      fail("Could not replace search history results", deleteError);
    }

    const seen = new Set<string>();
    const entries = results
      .map((entry) =>
        typeof entry === "string" ? { postId: entry } : entry,
      )
      .filter((entry) => {
        if (seen.has(entry.postId)) return false;
        seen.add(entry.postId);
        return true;
      });
    if (entries.length === 0) return;

    const unique = entries.map((entry) => entry.postId);
    const { data: ownedPosts, error: postError } = await this.supabase
      .from("posts")
      .select("id")
      .eq("user_id", userId)
      .in("id", unique);
    if (postError) fail("Could not verify search history posts", postError);
    const owned = new Set(asRows(ownedPosts).map((row) => asString(row.id)));
    const rows = entries
      .filter((entry) => owned.has(entry.postId))
      .map((entry, position) => ({
        search_id: historyId,
        post_id: entry.postId,
        user_id: userId,
        position,
        analysis_status: entry.analysisStatus ?? "pending",
        analysis_error_code: entry.analysisErrorCode ?? null,
        analysis_error_message: entry.analysisErrorMessage ?? null,
        analysis_attempts: entry.analysisAttempts ?? 0,
        analysis_deferred: entry.analysisDeferred === true,
        lease_expires_at: null,
      }));
    if (rows.length === 0) return;

    const { error } = await this.supabase
      .from("search_history_results")
      .insert(rows);
    if (error) fail("Could not save search history results", error);

    // Posts that appeared in a search are never returned by a later search
    // again, even if this history entry is deleted later. Deferred posts stay
    // unseen until their background analysis completes.
    const seenAt = new Date().toISOString();
    const seenPostIds = entries
      .filter((entry) => entry.seen !== false && owned.has(entry.postId))
      .map((entry) => entry.postId);
    for (let index = 0; index < seenPostIds.length; index += 100) {
      const chunk = seenPostIds.slice(index, index + 100);
      const { error: seenError } = await this.supabase
        .from("posts")
        .update({ seen_in_search_at: seenAt })
        .eq("user_id", userId)
        .in("id", chunk)
        .is("seen_in_search_at", null);
      if (seenError) fail("Could not mark search posts as seen", seenError);
    }
  }

  async getSearchHistoryResults(
    userId: string,
    historyId: string,
  ): Promise<SearchResultItem[]> {
    const history = await this.getSearchHistory(userId, historyId);
    if (!history) return [];

    const { data, error } = await this.supabase
      .from("search_history_results")
      .select(
        "position, analysis_status, analysis_error_code, analysis_error_message, analysis_attempts, analysis_deferred, lease_expires_at, post:posts(*)",
      )
      .eq("search_id", historyId)
      .eq("user_id", userId)
      .order("position", { ascending: true });
    if (error) fail("Could not load search history results", error);

    const rows = asRows(data);
    const posts: PostRecord[] = [];
    const statusByPost = new Map<
      string,
      {
        status: SearchResultItem["analysisStatus"];
        errorCode: string | null;
        errorMessage: string | null;
        attempts: number;
        deferred: boolean;
        leaseExpiresAt: string | null;
      }
    >();
    for (const row of rows) {
      const postRow = row.post;
      if (!postRow || typeof postRow !== "object") continue;
      const post = mapPost(asRow(postRow));
      if (post.userId !== userId) continue;
      posts.push(post);
      statusByPost.set(post.id, {
        status: (asString(row.analysis_status, "pending") ||
          "pending") as SearchResultItem["analysisStatus"],
        errorCode: asNullableString(row.analysis_error_code),
        errorMessage: asNullableString(row.analysis_error_message),
        attempts: asNumber(row.analysis_attempts),
        deferred: asBoolean(row.analysis_deferred),
        leaseExpiresAt: asNullableString(row.lease_expires_at),
      });
    }
    if (posts.length === 0) return [];

    const postIds = posts.map((post) => post.id);
    const [analysisResult, leadResult] = await Promise.all([
      this.supabase
        .from("lead_analysis")
        .select("*")
        .eq("user_id", userId)
        .in("post_id", postIds),
      this.supabase
        .from("leads")
        .select("id, post_id")
        .eq("user_id", userId)
        .in("post_id", postIds),
    ]);
    if (analysisResult.error) {
      fail("Could not load search history analyses", analysisResult.error);
    }
    if (leadResult.error) {
      fail("Could not load search history leads", leadResult.error);
    }

    const analysisByPost = new Map<string, LeadAnalysisRecord>();
    for (const row of asRows(analysisResult.data)) {
      const analysis = mapAnalysis(asRow(row));
      analysisByPost.set(analysis.postId, analysis);
    }
    const leadByPost = new Map<string, string>();
    for (const row of asRows(leadResult.data)) {
      const postId = asString(row.post_id);
      const leadId = asString(row.id);
      if (postId && leadId) leadByPost.set(postId, leadId);
    }

    const items = posts.map((post) => {
      const analysis = analysisByPost.get(post.id) ?? null;
      const state = statusByPost.get(post.id);
      return {
        post,
        analysis,
        analysisError: state?.errorMessage ?? null,
        analysisErrorCode: state?.errorCode ?? null,
        analysisStatus:
          state?.status ?? (analysis ? "completed" : "pending"),
        analysisAttempts: state?.attempts ?? 0,
        analysisDeferred: state?.deferred ?? false,
        analysisLeaseExpiresAt: state?.leaseExpiresAt ?? null,
        leadId: leadByPost.get(post.id) ?? null,
      };
    });
    return sortByPublishedAtDesc(items, (item) => item.post.publishedAt);
  }

  async listSearchHistoryResultsPage(
    userId: string,
    historyId: string,
    query: SearchResultListQuery,
  ): Promise<SearchResultPageResult | null> {
    const history = await this.getSearchHistory(userId, historyId);
    if (!history) return null;
    const items = await this.getSearchHistoryResults(userId, historyId);
    return buildSearchResultPage(items, query);
  }

  async findSearchResultHistoryLinks(
    userId: string,
    historyIds: string[],
    postIds: string[],
  ): Promise<Array<{ historyId: string; postId: string }>> {
    const uniqueHistories = [...new Set(historyIds.filter(Boolean))];
    const uniquePosts = [...new Set(postIds.filter(Boolean))];
    if (uniqueHistories.length === 0 || uniquePosts.length === 0) return [];
    const links: Array<{ historyId: string; postId: string }> = [];
    for (let historyIndex = 0; historyIndex < uniqueHistories.length; historyIndex += 50) {
      const historyChunk = uniqueHistories.slice(historyIndex, historyIndex + 50);
      for (let index = 0; index < uniquePosts.length; index += 100) {
        const chunk = uniquePosts.slice(index, index + 100);
        const { data, error } = await this.supabase
          .from("search_history_results")
          .select("search_id, post_id")
          .eq("user_id", userId)
          .in("search_id", historyChunk)
          .in("post_id", chunk);
        if (error) fail("Could not load search result links", error);
        for (const row of asRows(data)) {
          const historyId = asString(row.search_id);
          const postId = asString(row.post_id);
          if (historyId && postId) links.push({ historyId, postId });
        }
      }
    }
    return links;
  }

  async updateSearchResultStatus(
    userId: string,
    historyId: string,
    postId: string,
    patch: UpdateSearchResultStatusInput,
  ): Promise<void> {
    const update: Record<string, unknown> = {
      analysis_status: patch.analysisStatus,
      updated_at: new Date().toISOString(),
    };
    if (patch.analysisErrorCode !== undefined) {
      update.analysis_error_code = patch.analysisErrorCode;
    }
    if (patch.analysisErrorMessage !== undefined) {
      update.analysis_error_message = patch.analysisErrorMessage;
    }
    if (patch.analysisAttempts !== undefined) {
      update.analysis_attempts = patch.analysisAttempts;
    }
    if (patch.leaseExpiresAt !== undefined) {
      update.lease_expires_at = patch.leaseExpiresAt;
    }
    const { error } = await this.supabase
      .from("search_history_results")
      .update(update)
      .eq("search_id", historyId)
      .eq("post_id", postId)
      .eq("user_id", userId);
    if (error) fail("Could not update search result analysis status", error);
  }

  async claimNextSearchResultAnalysis(
    userId: string,
    historyId: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<ClaimedSearchResultAnalysis | null> {
    const { data, error } = await this.supabase
      .from("search_history_results")
      .select(
        "post_id, position, analysis_status, analysis_attempts, analysis_deferred, lease_expires_at, post:posts(*)",
      )
      .eq("search_id", historyId)
      .eq("user_id", userId)
      .in("analysis_status", ["pending", "running"])
      .order("position", { ascending: true });
    if (error) fail("Could not load search analysis queue", error);

    const candidates = asRows(data).filter((row) => {
      const status = asString(row.analysis_status, "pending");
      if (status === "pending") return true;
      const lease = asNullableString(row.lease_expires_at);
      return !lease || lease <= nowIso;
    });

    for (const row of candidates) {
      const postRow = row.post;
      if (!postRow || typeof postRow !== "object") continue;
      const post = mapPost(asRow(postRow));
      if (post.userId !== userId) continue;
      const status = asString(row.analysis_status, "pending");
      const attempts = asNumber(row.analysis_attempts) + 1;
      const update = {
        analysis_status: "running",
        analysis_attempts: attempts,
        analysis_error_code: null,
        analysis_error_message: null,
        lease_expires_at: leaseExpiresAt,
        updated_at: nowIso,
      };
      const base = () =>
        this.supabase
          .from("search_history_results")
          .update(update)
          .eq("search_id", historyId)
          .eq("user_id", userId)
          .eq("post_id", post.id);
      const claim =
        status === "pending"
          ? await base()
              .eq("analysis_status", "pending")
              .select("post_id")
              .maybeSingle()
          : await base()
              .eq("analysis_status", "running")
              .or(`lease_expires_at.is.null,lease_expires_at.lte.${nowIso}`)
              .select("post_id")
              .maybeSingle();
      if (claim.error) fail("Could not claim search result analysis", claim.error);
      if (!claim.data) continue;
      return {
        attempts,
        item: {
          post,
          analysis: null,
          analysisError: null,
          analysisErrorCode: null,
          analysisStatus: "running",
          analysisAttempts: attempts,
          analysisDeferred: asBoolean(row.analysis_deferred),
          analysisLeaseExpiresAt: leaseExpiresAt,
          leadId: null,
        },
      };
    }
    return null;
  }

  async findSeenExternalPostIds(
    userId: string,
    source: DataSource,
    externalPostIds: string[],
  ): Promise<Set<string>> {
    const seen = new Set<string>();
    const unique = Array.from(
      new Set(externalPostIds.filter((id) => id.length > 0)),
    );
    for (let index = 0; index < unique.length; index += 100) {
      const chunk = unique.slice(index, index + 100);
      const { data, error } = await this.supabase
        .from("posts")
        .select("external_post_id")
        .eq("user_id", userId)
        .eq("source", source)
        .not("seen_in_search_at", "is", null)
        .in("external_post_id", chunk);
      if (error) fail("Could not check previously seen posts", error);
      for (const row of asRows(data)) {
        const externalId = asString(row.external_post_id);
        if (externalId) seen.add(externalId);
      }
    }
    return seen;
  }

  async markPostsSeen(userId: string, postIds: string[]): Promise<void> {
    const unique = Array.from(
      new Set(postIds.filter((id) => id.length > 0)),
    );
    if (unique.length === 0) return;
    const seenAt = new Date().toISOString();
    for (let index = 0; index < unique.length; index += 100) {
      const chunk = unique.slice(index, index + 100);
      const { error } = await this.supabase
        .from("posts")
        .update({ seen_in_search_at: seenAt })
        .eq("user_id", userId)
        .in("id", chunk)
        .is("seen_in_search_at", null);
      if (error) fail("Could not mark search posts as seen", error);
    }
  }

  async deleteSearchHistory(
    userId: string,
    historyId: string,
  ): Promise<boolean> {
    const { data, error } = await this.supabase
      .from("search_history")
      .delete()
      .eq("id", historyId)
      .eq("user_id", userId)
      .select("id");
    if (error) fail("Could not delete search history record", error);
    return asRows(data).length > 0;
  }

  async upsertLocalLeads(
    userId: string,
    inputs: LocalLeadUpsertInput[],
  ): Promise<LocalBusinessLeadRecord[]> {
    if (inputs.length === 0) return [];
    const timestamp = new Date().toISOString();
    const rows = inputs.map((input) => ({
      user_id: userId,
      place_id: input.placeId,
      name: input.name,
      category: input.category,
      address: input.address,
      phone: input.phone,
      website_url: input.websiteUrl,
      website_status: input.websiteStatus,
      google_maps_url: input.googleMapsUrl,
      latitude: input.latitude,
      longitude: input.longitude,
      rating: input.rating,
      review_count: input.reviewCount,
      business_status: input.businessStatus,
      source: input.source,
      confidence: input.confidence,
      updated_at: timestamp,
    }));
    const { data, error } = await this.supabase
      .from("local_business_leads")
      .upsert(rows, { onConflict: "user_id,place_id" })
      .select("*");
    if (error) fail("Could not save local business leads", error);
    return asRows(data).map(mapLocalLead);
  }

  async listLocalLeads(userId: string): Promise<LocalBusinessLeadRecord[]> {
    const { data, error } = await this.supabase
      .from("local_business_leads")
      .select("*")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(500);
    if (error) fail("Could not load local business leads", error);
    return asRows(data).map(mapLocalLead);
  }

  async listLocalLeadsPage(
    userId: string,
    query: LocalLeadListQuery,
  ): Promise<LocalLeadPageResult> {
    const page = Math.min(10_000, Math.max(1, Math.floor(query.page || 1)));
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit || 15)));
    const placeIds =
      query.placeIds !== undefined
        ? Array.from(new Set(query.placeIds.filter(Boolean)))
        : null;
    if (placeIds && placeIds.length === 0) {
      return {
        items: [],
        page,
        limit,
        total: 0,
        scopeTotal: 0,
        hasMore: false,
        statusCounts: {
          all: 0,
          NO_WEBSITE: 0,
          SOCIAL_ONLY: 0,
          HAS_WEBSITE: 0,
        },
        contactCounts: { all: 0, contacted: 0, uncontacted: 0 },
      };
    }
    const countLeads = async (options: {
      websiteStatus?: LocalLeadListQuery["websiteStatus"];
      contacted?: boolean;
    } = {}): Promise<number> => {
      let countQuery = this.supabase
        .from("local_business_leads")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId);
      if (placeIds) countQuery = countQuery.in("place_id", placeIds);
      if (options.websiteStatus !== undefined) {
        countQuery = countQuery.eq("website_status", options.websiteStatus);
      }
      if (options.contacted !== undefined) {
        countQuery = countQuery.eq("contacted", options.contacted);
      }
      const { count, error } = await countQuery;
      if (error) fail("Could not count local business leads", error);
      return count ?? 0;
    };

    const [
      scopeTotal,
      noWebsite,
      socialOnly,
      hasWebsite,
      contacted,
      uncontacted,
    ] = await Promise.all([
      countLeads(),
      countLeads({ websiteStatus: "NO_WEBSITE" }),
      countLeads({ websiteStatus: "SOCIAL_ONLY" }),
      countLeads({ websiteStatus: "HAS_WEBSITE" }),
      countLeads({ contacted: true }),
      countLeads({ contacted: false }),
    ]);

    let pageQuery = this.supabase
      .from("local_business_leads")
      .select("*", { count: "exact" })
      .eq("user_id", userId);
    if (placeIds) pageQuery = pageQuery.in("place_id", placeIds);
    if (query.websiteStatus !== undefined) {
      pageQuery = pageQuery.eq("website_status", query.websiteStatus);
    }
    if (query.contact === "contacted") {
      pageQuery = pageQuery.eq("contacted", true);
    } else if (query.contact === "uncontacted") {
      pageQuery = pageQuery.eq("contacted", false);
    }
    const search = query.query?.trim().replace(/[%,()]/g, " ");
    if (search) {
      pageQuery = pageQuery.or(
        [
          `name.ilike.%${search}%`,
          `category.ilike.%${search}%`,
          `address.ilike.%${search}%`,
          `phone.ilike.%${search}%`,
        ].join(","),
      );
    }
    if (query.sort === "contacted") {
      pageQuery = pageQuery
        .order("contacted_at", { ascending: false })
        .order("updated_at", { ascending: false });
    } else {
      pageQuery = pageQuery
        .order("updated_at", { ascending: false })
        .order("created_at", { ascending: false });
    }
    const start = (page - 1) * limit;
    const { data, count, error } = await pageQuery
      .order("id", { ascending: false })
      .range(start, start + limit - 1);
    if (error) fail("Could not load local business leads", error);
    const items = asRows(data).map(mapLocalLead);
    const total = count ?? items.length;
    return {
      items,
      page,
      limit,
      total,
      scopeTotal,
      hasMore: start + items.length < total,
      statusCounts: {
        all: scopeTotal,
        NO_WEBSITE: noWebsite,
        SOCIAL_ONLY: socialOnly,
        HAS_WEBSITE: hasWebsite,
      },
      contactCounts: {
        all: scopeTotal,
        contacted,
        uncontacted,
      },
    };
  }

  async listContactedLocalLeads(
    userId: string,
  ): Promise<LocalBusinessLeadRecord[]> {
    const { data, error } = await this.supabase
      .from("local_business_leads")
      .select("*")
      .eq("user_id", userId)
      .eq("contacted", true)
      .order("contacted_at", { ascending: false })
      .order("updated_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(500);
    if (error) fail("Could not load contacted local business leads", error);
    return asRows(data).map(mapLocalLead);
  }

  async updateLocalLeadContacted(
    userId: string,
    leadId: string,
    contacted: boolean,
  ): Promise<LocalBusinessLeadRecord | null> {
    const { data, error } = await this.supabase
      .from("local_business_leads")
      .update({
        contacted,
        contacted_at: contacted ? new Date().toISOString() : null,
      })
      .eq("id", leadId)
      .eq("user_id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not update local business lead", error);
    return data ? mapLocalLead(asRow(data)) : null;
  }

  async deleteLocalLead(userId: string, leadId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .from("local_business_leads")
      .delete()
      .eq("id", leadId)
      .eq("user_id", userId)
      .select("id");
    if (error) fail("Could not delete local business lead", error);
    return asRows(data).length > 0;
  }

  async listLocalLeadSearchAreas(
    userId: string,
  ): Promise<LocalLeadSearchAreaRecord[]> {
    const { data, error } = await this.supabase
      .from("local_lead_search_areas")
      .select("*")
      .eq("user_id", userId)
      .order("fetched_at", { ascending: false })
      .limit(500);
    if (error) fail("Could not load local search areas", error);
    return asRows(data).map(mapLocalLeadSearchArea);
  }

  async recordLocalLeadSearchArea(
    userId: string,
    input: LocalLeadSearchAreaInput,
  ): Promise<LocalLeadSearchAreaRecord> {
    const { data, error } = await this.supabase
      .from("local_lead_search_areas")
      .insert({
        user_id: userId,
        query: input.query.replace(/\s+/g, " ").trim().toLowerCase(),
        website_filter: input.websiteFilter,
        require_phone: input.requirePhone,
        north: input.bounds.north,
        south: input.bounds.south,
        east: input.bounds.east,
        west: input.bounds.west,
      })
      .select("*")
      .single();
    if (error) fail("Could not save local search area", error);
    return mapLocalLeadSearchArea(asRow(data));
  }

  async upsertPost(input: UpsertPostInput): Promise<PostRecord> {
    const { data, error } = await this.supabase
      .from("posts")
      .upsert(
        {
          user_id: input.userId,
          source: input.source,
          external_post_id: input.externalPostId,
          author_identifier: input.authorIdentifier,
          content: input.content,
          permalink: input.permalink,
          published_at: input.publishedAt,
          retrieved_at: input.retrievedAt,
          community_id: input.communityId ?? null,
        },
        { onConflict: "user_id,source,external_post_id" },
      )
      .select("*")
      .single();
    if (error) fail("Could not save post", error);
    return mapPost(asRow(data));
  }

  async getPost(userId: string, postId: string): Promise<PostRecord | null> {
    const { data, error } = await this.supabase
      .from("posts")
      .select("*")
      .eq("id", postId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load post", error);
    return data ? mapPost(asRow(data)) : null;
  }

  async upsertAnalysis(
    input: UpsertAnalysisInput,
  ): Promise<LeadAnalysisRecord> {
    const { data, error } = await this.supabase
      .from("lead_analysis")
      .upsert(
        {
          user_id: input.userId,
          post_id: input.postId,
          is_relevant: input.isRelevant,
          classification: input.classification,
          intent: input.intent,
          business_context: input.businessContext,
          requirements: input.requirements,
          intent_score: input.intentScore,
          relevance_score: input.relevanceScore,
          specificity_score: input.specificityScore,
          opportunity_score: input.opportunityScore,
          score: input.score,
          priority: input.priority,
          explanation: input.explanation,
          suggested_reply: input.suggestedReply,
          model_provider: input.modelProvider,
          model_name: input.modelName,
          prompt_version: input.promptVersion,
          goal_match: input.goalMatch ?? null,
          goal_match_reason: input.goalMatchReason ?? null,
          goal_text: input.goalText ?? null,
          post_intent: input.postIntent ?? null,
          topics: input.topics ?? [],
          feedback: null,
          feedback_updated_at: null,
        },
        { onConflict: "post_id" },
      )
      .select("*")
      .single();
    if (error) fail("Could not save analysis", error);
    return mapAnalysis(asRow(data));
  }

  async getAnalysis(
    userId: string,
    analysisId: string,
  ): Promise<LeadAnalysisRecord | null> {
    const { data, error } = await this.supabase
      .from("lead_analysis")
      .select("*")
      .eq("id", analysisId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load analysis", error);
    return data ? mapAnalysis(asRow(data)) : null;
  }

  async getAnalysisByPost(
    userId: string,
    postId: string,
  ): Promise<LeadAnalysisRecord | null> {
    const { data, error } = await this.supabase
      .from("lead_analysis")
      .select("*")
      .eq("user_id", userId)
      .eq("post_id", postId)
      .maybeSingle();
    if (error) fail("Could not load analysis", error);
    return data ? mapAnalysis(asRow(data)) : null;
  }

  async setAnalysisFeedback(
    userId: string,
    analysisId: string,
    feedback: AnalysisFeedback,
  ): Promise<LeadAnalysisRecord | null> {
    const { data, error } = await this.supabase
      .from("lead_analysis")
      .update({ feedback, feedback_updated_at: new Date().toISOString() })
      .eq("id", analysisId)
      .eq("user_id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not save feedback", error);
    return data ? mapAnalysis(asRow(data)) : null;
  }

  async listFeedbackExamples(
    userId: string,
  ): Promise<Array<{ analysis: LeadAnalysisRecord; post: PostRecord }>> {
    const { data, error } = await this.supabase
      .from("lead_analysis")
      .select("*")
      .eq("user_id", userId)
      .not("feedback", "is", null);
    if (error) fail("Could not load feedback examples", error);
    const analyses = asRows(data)
      .map(mapAnalysis)
      .filter((analysis) => analysis.feedback !== null);
    if (analyses.length === 0) return [];

    const postIds = Array.from(new Set(analyses.map((item) => item.postId)));
    const postsById = new Map<string, PostRecord>();
    for (let index = 0; index < postIds.length; index += 100) {
      const chunk = postIds.slice(index, index + 100);
      const { data: postData, error: postError } = await this.supabase
        .from("posts")
        .select("*")
        .eq("user_id", userId)
        .in("id", chunk);
      if (postError) fail("Could not load feedback posts", postError);
      for (const row of asRows(postData)) {
        const post = mapPost(row);
        postsById.set(post.id, post);
      }
    }

    const results: Array<{
      analysis: LeadAnalysisRecord;
      post: PostRecord;
    }> = [];
    for (const analysis of analyses) {
      const post = postsById.get(analysis.postId);
      if (post) results.push({ analysis, post });
    }
    return results;
  }

  async getUserLearningProfile(
    userId: string,
  ): Promise<UserLearningProfile | null> {
    const { data, error } = await this.supabase
      .from("user_learning_profiles")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load learning profile", error);
    return data ? mapLearningProfile(asRow(data)) : null;
  }

  async saveUserLearningProfile(
    profile: UserLearningProfile,
  ): Promise<UserLearningProfile> {
    const { data, error } = await this.supabase
      .from("user_learning_profiles")
      .upsert(
        {
          user_id: profile.userId,
          feedback_fingerprint: profile.feedbackFingerprint,
          feedback_count: profile.feedbackCount,
          relevant_count: profile.relevantCount,
          irrelevant_count: profile.irrelevantCount,
          last_learned_at: profile.lastLearnedAt,
          updated_at: profile.updatedAt,
          preferences: normalizeLearnedPreferences(profile.preferences),
        },
        { onConflict: "user_id" },
      )
      .select("*")
      .single();
    if (error) fail("Could not save learning profile", error);
    return mapLearningProfile(asRow(data));
  }

  async listUserIdsWithFeedback(): Promise<string[]> {
    const { data, error } = await this.supabase
      .from("lead_analysis")
      .select("user_id")
      .not("feedback", "is", null);
    if (error) fail("Could not list users with feedback", error);
    const userIds = new Set<string>();
    for (const row of asRows(data)) {
      const userId = asString(row.user_id);
      if (userId) userIds.add(userId);
    }
    return [...userIds].sort();
  }

  async getSearchSchedule(userId: string): Promise<SearchSchedule | null> {
    const { data, error } = await this.supabase
      .from("search_schedules")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load search schedule", error);
    return data ? mapSearchSchedule(asRow(data)) : null;
  }

  async saveSearchSchedule(schedule: SearchSchedule): Promise<SearchSchedule> {
    const timestamp = new Date().toISOString();
    const { data, error } = await this.supabase
      .from("search_schedules")
      .upsert(
        {
          user_id: schedule.userId,
          enabled: schedule.enabled,
          goal: schedule.goal,
          keywords: schedule.keywords,
          source: schedule.source,
          language: schedule.language,
          result_limit: schedule.limit,
          auto_reply: schedule.autoReply,
          max_replies_per_run: schedule.maxRepliesPerRun,
          community_ids: normalizeThreadsCommunityIds(
            schedule.communityIds ?? [],
          ),
          last_run_at: schedule.lastRunAt,
          last_run_status: schedule.lastRunStatus,
          last_run_error: schedule.lastRunError,
          last_fetched_count: schedule.lastFetchedCount,
          last_replied_count: schedule.lastRepliedCount,
          created_at: schedule.createdAt || timestamp,
          updated_at: schedule.updatedAt || timestamp,
        },
        { onConflict: "user_id" },
      )
      .select("*")
      .single();
    if (error) fail("Could not save search schedule", error);
    return mapSearchSchedule(asRow(data));
  }

  async updateSearchScheduleRun(
    userId: string,
    patch: UpdateSearchScheduleRunInput,
  ): Promise<SearchSchedule | null> {
    const { data, error } = await this.supabase
      .from("search_schedules")
      .update({
        last_run_at: patch.lastRunAt,
        last_run_status: patch.lastRunStatus,
        last_run_error: patch.lastRunError,
        last_fetched_count: patch.lastFetchedCount,
        last_replied_count: patch.lastRepliedCount,
      })
      .eq("user_id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not update search schedule", error);
    return data ? mapSearchSchedule(asRow(data)) : null;
  }

  async listEnabledSearchSchedules(): Promise<SearchSchedule[]> {
    const { data, error } = await this.supabase
      .from("search_schedules")
      .select("*")
      .eq("enabled", true)
      .order("created_at", { ascending: true });
    if (error) fail("Could not list search schedules", error);
    return asRows(data).map(mapSearchSchedule);
  }

  async createSearchScheduleRun(
    run: SearchScheduleRun,
  ): Promise<SearchScheduleRun> {
    const { data, error } = await this.supabase
      .from("search_schedule_runs")
      .insert({
        id: run.id,
        user_id: run.userId,
        trigger: run.trigger,
        status: run.status,
        goal: run.goal,
        keywords: run.keywords,
        source: run.source,
        auto_reply: run.autoReply,
        started_at: run.startedAt,
        finished_at: run.finishedAt,
        fetched_count: run.fetchedCount,
        leads_saved_count: run.leadsSavedCount,
        replied_count: run.repliedCount,
        analysis_pending: run.analysisPending,
        search_history_id: run.searchHistoryId,
        error_message: run.errorMessage,
      })
      .select("*")
      .single();
    if (error) fail("Could not save automation run", error);
    return mapSearchScheduleRun(asRow(data));
  }

  async updateSearchScheduleRunRecord(
    userId: string,
    runId: string,
    patch: UpdateSearchScheduleRunRecordInput,
  ): Promise<SearchScheduleRun | null> {
    const update: Record<string, unknown> = {};
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.leadsSavedCount !== undefined) {
      update.leads_saved_count = Math.max(
        0,
        Math.floor(patch.leadsSavedCount),
      );
    }
    if (patch.repliedCount !== undefined) {
      update.replied_count = Math.max(0, Math.floor(patch.repliedCount));
    }
    if (patch.analysisPending !== undefined) {
      update.analysis_pending = patch.analysisPending;
    }
    if (patch.errorMessage !== undefined) {
      update.error_message = patch.errorMessage;
    }
    if (Object.keys(update).length === 0) {
      const { data, error } = await this.supabase
        .from("search_schedule_runs")
        .select("*")
        .eq("id", runId)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) fail("Could not load automation run", error);
      return data ? mapSearchScheduleRun(asRow(data)) : null;
    }
    const { data, error } = await this.supabase
      .from("search_schedule_runs")
      .update(update)
      .eq("id", runId)
      .eq("user_id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not update automation run", error);
    return data ? mapSearchScheduleRun(asRow(data)) : null;
  }

  async listSearchScheduleRuns(
    userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchScheduleRun[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const start = Math.max(0, Math.floor(offset));
    const { data, error } = await this.supabase
      .from("search_schedule_runs")
      .select("*")
      .eq("user_id", userId)
      .order("started_at", { ascending: false })
      .order("finished_at", { ascending: false })
      .order("id", { ascending: false })
      .range(start, start + safeLimit - 1);
    if (error) fail("Could not load automation history", error);
    return asRows(data).map(mapSearchScheduleRun);
  }

  async countSearchScheduleRuns(userId: string): Promise<number> {
    const { count, error } = await this.supabase
      .from("search_schedule_runs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (error) fail("Could not count automation history", error);
    return count ?? 0;
  }

  async countSearchHistoryAutomationOutcomes(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryAutomationOutcomeCounts> {
    const { data: linkData, error: linkError } = await this.supabase
      .from("search_history_results")
      .select("post_id")
      .eq("user_id", userId)
      .eq("search_id", historyId);
    if (linkError) fail("Could not load search history posts", linkError);
    const postIds = [
      ...new Set(
        asRows(linkData)
          .map((row) => asString(row.post_id))
          .filter(Boolean),
      ),
    ];
    if (postIds.length === 0) {
      return { leadsSavedCount: 0, repliedCount: 0 };
    }

    const leadIds: string[] = [];
    for (let index = 0; index < postIds.length; index += 100) {
      const chunk = postIds.slice(index, index + 100);
      const { data, error } = await this.supabase
        .from("leads")
        .select("id")
        .eq("user_id", userId)
        .in("post_id", chunk);
      if (error) fail("Could not load search history leads", error);
      for (const row of asRows(data)) {
        const id = asString(row.id);
        if (id) leadIds.push(id);
      }
    }
    if (leadIds.length === 0) {
      return { leadsSavedCount: 0, repliedCount: 0 };
    }

    const allowedSources = replySendSourcesForTrigger("all");
    let repliedCount = 0;
    for (let index = 0; index < leadIds.length; index += 100) {
      const chunk = leadIds.slice(index, index + 100);
      const { count, error } = await this.supabase
        .from("reply_suggestions")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId)
        .in("lead_id", chunk)
        .not("sent_at", "is", null)
        .in("send_source", allowedSources);
      if (error) fail("Could not count search history auto-sent replies", error);
      repliedCount += count ?? 0;
    }
    return { leadsSavedCount: leadIds.length, repliedCount };
  }

  async listAutomationSentReplies(
    userId: string,
    options: ListAutomationSentRepliesOptions = {},
  ): Promise<AutomationSentReply[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 20)));
    const start = Math.max(0, Math.floor(options.offset ?? 0));
    const { data, error } = await this.supabase
      .from("reply_suggestions")
      .select("*")
      .eq("user_id", userId)
      .not("sent_at", "is", null)
      .in(
        "send_source",
        replySendSourcesForTrigger(options.trigger ?? "all"),
      )
      .order("sent_at", { ascending: false })
      .order("created_at", { ascending: false })
      .range(start, start + safeLimit - 1);
    if (error) fail("Could not load auto-sent replies", error);

    const replies = asRows(data).map(mapReply);
    if (replies.length === 0) return [];
    const leadIds = [...new Set(replies.map((reply) => reply.leadId))];
    const { data: leadData, error: leadError } = await this.supabase
      .from("leads")
      .select("*, post:posts(*), analysis:lead_analysis(*)")
      .eq("user_id", userId)
      .in("id", leadIds);
    if (leadError) fail("Could not load auto-sent leads", leadError);

    const leadById = new Map<string, LeadListItem>();
    for (const row of asRows(leadData)) {
      const mapped = mapLeadJoin(row);
      if (mapped) leadById.set(mapped.id, mapped);
    }

    const items: AutomationSentReply[] = [];
    for (const reply of replies) {
      if (!reply.sentAt) continue;
      const lead = leadById.get(reply.leadId);
      if (!lead) continue;
      items.push({
        replyId: reply.id,
        leadId: lead.id,
        leadStatus: lead.status,
        sendSource: reply.sendSource,
        sentAt: reply.sentAt,
        remoteReplyId: reply.remoteReplyId,
        replyContent: reply.generatedContent,
        post: lead.post,
        analysis: lead.analysis,
      });
    }
    return items;
  }

  async countAutomationSentReplies(
    userId: string,
    trigger: SearchScheduleRunTrigger | "all" = "all",
  ): Promise<number> {
    const { count, error } = await this.supabase
      .from("reply_suggestions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .not("sent_at", "is", null)
      .in("send_source", replySendSourcesForTrigger(trigger));
    if (error) fail("Could not count auto-sent replies", error);
    return count ?? 0;
  }

  async countAutomationSentRepliesSince(
    userId: string,
    sinceIso: string,
    trigger: SearchScheduleRunTrigger | "all" = "all",
  ): Promise<number> {
    const { count, error } = await this.supabase
      .from("reply_suggestions")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .not("sent_at", "is", null)
      .gte("sent_at", sinceIso)
      .in("send_source", replySendSourcesForTrigger(trigger));
    if (error) fail("Could not count auto-sent replies", error);
    return count ?? 0;
  }

  async createLead(
    userId: string,
    postId: string,
    analysisId: string,
  ): Promise<LeadRecord> {
    const { data, error } = await this.supabase
      .from("leads")
      .insert({
        user_id: userId,
        post_id: postId,
        analysis_id: analysisId,
        status: "New",
        notes: "",
      })
      .select("*")
      .single();
    if (!error && data) return mapLead(asRow(data));
    if (error?.code === "23505") {
      const existing = await this.findLeadByPost(userId, postId);
      if (existing) return existing;
    }
    fail("Could not save lead", error);
  }

  async findLeadByPost(
    userId: string,
    postId: string,
  ): Promise<LeadRecord | null> {
    const { data, error } = await this.supabase
      .from("leads")
      .select("*")
      .eq("user_id", userId)
      .eq("post_id", postId)
      .maybeSingle();
    if (error) fail("Could not load lead", error);
    return data ? mapLead(asRow(data)) : null;
  }

  async listLeads(userId: string): Promise<LeadListItem[]> {
    const { data, error } = await this.supabase
      .from("leads")
      .select("*, post:posts(*), analysis:lead_analysis(*)")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (error) fail("Could not load leads", error);
    const items: LeadListItem[] = [];
    for (const row of asRows(data)) {
      const mapped = mapLeadJoin(row);
      if (mapped) items.push(mapped);
    }
    return items;
  }

  async listLeadsPage(
    userId: string,
    query: LeadListPageQuery,
  ): Promise<LeadListPageResult> {
    const page = Math.min(10_000, Math.max(1, Math.floor(query.page || 1)));
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit || 20)));
    const start = (page - 1) * limit;
    const hasFilters = Boolean(
      query.status ||
        query.priority ||
        query.category ||
        query.source ||
        query.query?.trim(),
    );
    const selectColumns = [
      "*, post:posts(*)",
      query.priority || query.category
        ? "analysis:lead_analysis!inner(*)"
        : "analysis:lead_analysis(*)",
    ].join(", ");

    const applyFilters = <
      T extends {
        eq: (column: string, value: unknown) => T;
      },
    >(
      builder: T,
    ): T => {
      let next = builder;
      if (query.status) next = next.eq("status", query.status);
      if (query.priority) next = next.eq("analysis.priority", query.priority);
      if (query.category) {
        next = next.eq("analysis.classification", query.category);
      }
      if (query.source) next = next.eq("post.source", query.source);
      return next;
    };

    let allTotal: number | undefined;
    if (hasFilters) {
      const { count, error } = await this.supabase
        .from("leads")
        .select("id", { count: "exact", head: true })
        .eq("user_id", userId);
      if (error) fail("Could not count leads", error);
      allTotal = count ?? 0;
    }

    const search = query.query?.trim();
    if (search) {
      // Free-text search spans the joined post and analysis fields. Filter the
      // bounded base set in SQL first, then apply the same predicate and page
      // server-side so the browser never receives an unpaged result list.
      const baseQuery = applyFilters(
        this.supabase
          .from("leads")
          .select(selectColumns)
          .eq("user_id", userId),
      );
      const { data, error } = await baseQuery
        .order("created_at", { ascending: false })
        .order("id", { ascending: false });
      if (error) fail("Could not load leads", error);
      const mapped: LeadListItem[] = [];
      for (const row of asRows(data)) {
        const item = mapLeadJoin(row);
        if (item) mapped.push(item);
      }
      const filtered = applyLeadFilters(mapped, { query: search });
      const items = filtered.slice(start, start + limit);
      return {
        items,
        page,
        limit,
        total: filtered.length,
        allTotal: allTotal ?? filtered.length,
        hasMore: start + items.length < filtered.length,
      };
    }

    const pageQuery = applyFilters(
      this.supabase
        .from("leads")
        .select(selectColumns, { count: "exact" })
        .eq("user_id", userId),
    );
    const { data, count, error } = await pageQuery
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(start, start + limit - 1);
    if (error) fail("Could not load leads", error);
    const items: LeadListItem[] = [];
    for (const row of asRows(data)) {
      const item = mapLeadJoin(row);
      if (item) items.push(item);
    }
    const total = count ?? items.length;
    return {
      items,
      page,
      limit,
      total,
      allTotal: allTotal ?? total,
      hasMore: start + items.length < total,
    };
  }

  async getLeadDetail(
    userId: string,
    leadId: string,
  ): Promise<LeadDetail | null> {
    const { data, error } = await this.supabase
      .from("leads")
      .select("*, post:posts(*), analysis:lead_analysis(*)")
      .eq("id", leadId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load lead", error);
    if (!data) return null;
    const base = mapLeadJoin(asRow(data));
    if (!base) return null;

    const { data: replyRows, error: replyError } = await this.supabase
      .from("reply_suggestions")
      .select("*")
      .eq("lead_id", leadId)
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (replyError) fail("Could not load replies", replyError);

    return {
      ...base,
      replies: asRows(replyRows).map(mapReply),
    };
  }

  async updateLead(
    userId: string,
    leadId: string,
    patch: { status?: LeadStatus; notes?: string },
  ): Promise<LeadRecord | null> {
    const update: Record<string, unknown> = {};
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.notes !== undefined) update.notes = patch.notes;
    const { data, error } = await this.supabase
      .from("leads")
      .update(update)
      .eq("id", leadId)
      .eq("user_id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not update lead", error);
    return data ? mapLead(asRow(data)) : null;
  }

  async deleteLead(userId: string, leadId: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .from("leads")
      .delete()
      .eq("id", leadId)
      .eq("user_id", userId)
      .select("id");
    if (error) fail("Could not delete lead", error);
    return asRows(data).length > 0;
  }

  async createReply(input: CreateReplyInput): Promise<ReplySuggestionRecord> {
    const { data, error } = await this.supabase
      .from("reply_suggestions")
      .insert({
        lead_id: input.leadId,
        user_id: input.userId,
        generated_content: input.generatedContent,
        model_provider: input.modelProvider,
      })
      .select("*")
      .single();
    if (error) fail("Could not save reply draft", error);
    return mapReply(asRow(data));
  }

  async updateReply(
    userId: string,
    replyId: string,
    content: string,
  ): Promise<ReplySuggestionRecord | null> {
    const { data, error } = await this.supabase
      .from("reply_suggestions")
      .update({ generated_content: content })
      .eq("id", replyId)
      .eq("user_id", userId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not update reply draft", error);
    return data ? mapReply(asRow(data)) : null;
  }

  async getReply(
    userId: string,
    replyId: string,
  ): Promise<ReplySuggestionRecord | null> {
    const { data, error } = await this.supabase
      .from("reply_suggestions")
      .select("*")
      .eq("id", replyId)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) fail("Could not load reply draft", error);
    return data ? mapReply(asRow(data)) : null;
  }

  async markReplySent(
    userId: string,
    replyId: string,
    input: MarkReplySentInput,
  ): Promise<ReplySuggestionRecord | null> {
    const { data, error } = await this.supabase
      .from("reply_suggestions")
      .update({
        generated_content: input.content,
        sent_at: input.sentAt,
        remote_reply_id: input.remoteReplyId,
        send_source: input.sendSource,
      })
      .eq("id", replyId)
      .eq("user_id", userId)
      .is("sent_at", null)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not mark reply as sent", error);
    return data ? mapReply(asRow(data)) : null;
  }

  async recordAutomationEvent(
    input: RecordAutomationEventInput,
  ): Promise<AutomationEventRecord> {
    const { data, error } = await this.supabase
      .from("automation_events")
      .insert({
        user_id: input.userId,
        kind:
          sanitizeAutomationText(input.kind, 80).replace(/\s+/g, "_") ||
          "automation",
        level: input.level ?? "info",
        message: sanitizeAutomationText(input.message, 240),
        metadata: sanitizeAutomationMetadata(input.metadata),
      })
      .select("*")
      .single();
    if (error) fail("Could not record automation event", error);
    return mapAutomationEvent(asRow(data));
  }

  async listAutomationEvents(
    userId: string,
    options: ListAutomationEventsOptions = {},
  ): Promise<AutomationEventRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    let query = this.supabase
      .from("automation_events")
      .select("*")
      .eq("user_id", userId);
    if (options.level !== undefined) query = query.eq("level", options.level);
    if (options.kind !== undefined) query = query.eq("kind", options.kind);
    const { data, error } = await query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) fail("Could not load automation events", error);
    return asRows(data).map(mapAutomationEvent);
  }

  async countAutomationEvents(
    userId: string,
    options: Pick<ListAutomationEventsOptions, "level" | "kind"> = {},
  ): Promise<number> {
    let query = this.supabase
      .from("automation_events")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (options.level !== undefined) query = query.eq("level", options.level);
    if (options.kind !== undefined) query = query.eq("kind", options.kind);
    const { count, error } = await query;
    if (error) fail("Could not count automation events", error);
    return count ?? 0;
  }

  async recordAutomationAlert(
    input: RecordAutomationAlertInput,
  ): Promise<AutomationAlertRecord> {
    const timestamp = new Date().toISOString();
    const alertKey = sanitizeAutomationText(input.alertKey, 160);
    const payload = {
      severity: input.severity ?? "warning",
      title: sanitizeAutomationText(input.title, 160),
      message: sanitizeAutomationText(input.message, 240),
      metadata: sanitizeAutomationMetadata(input.metadata),
      last_seen_at: timestamp,
      updated_at: timestamp,
      resolved_at: null,
    };
    const existing = await this.supabase
      .from("automation_alerts")
      .select("*")
      .eq("user_id", input.userId)
      .eq("alert_key", alertKey)
      .maybeSingle();
    if (existing.error) fail("Could not load automation alert", existing.error);
    if (existing.data) {
      const { data, error } = await this.supabase
        .from("automation_alerts")
        .update(payload)
        .eq("id", asString(asRow(existing.data).id))
        .eq("user_id", input.userId)
        .select("*")
        .single();
      if (error) fail("Could not update automation alert", error);
      return mapAutomationAlert(asRow(data));
    }
    const { data, error } = await this.supabase
      .from("automation_alerts")
      .insert({
        user_id: input.userId,
        alert_key: alertKey,
        ...payload,
        first_seen_at: timestamp,
        created_at: timestamp,
      })
      .select("*")
      .single();
    if (error) fail("Could not record automation alert", error);
    return mapAutomationAlert(asRow(data));
  }

  async listAutomationAlerts(
    userId: string,
    options: {
      includeResolved?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<AutomationAlertRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    let query = this.supabase
      .from("automation_alerts")
      .select("*")
      .eq("user_id", userId);
    if (options.includeResolved !== true) query = query.is("resolved_at", null);
    const { data, error } = await query
      .order("last_seen_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) fail("Could not load automation alerts", error);
    return asRows(data).map(mapAutomationAlert);
  }

  async countAutomationAlerts(
    userId: string,
    options: { includeResolved?: boolean } = {},
  ): Promise<number> {
    let query = this.supabase
      .from("automation_alerts")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (options.includeResolved !== true) query = query.is("resolved_at", null);
    const { count, error } = await query;
    if (error) fail("Could not count automation alerts", error);
    return count ?? 0;
  }

  async resolveAutomationAlert(
    userId: string,
    alertKey: string,
  ): Promise<boolean> {
    const timestamp = new Date().toISOString();
    const { data, error } = await this.supabase
      .from("automation_alerts")
      .update({ resolved_at: timestamp, updated_at: timestamp })
      .eq("user_id", userId)
      .eq("alert_key", alertKey)
      .is("resolved_at", null)
      .select("id");
    if (error) fail("Could not resolve automation alert", error);
    return asRows(data).length > 0;
  }

  async claimAutomationReply(
    input: ClaimAutomationReplyInput,
  ): Promise<AutomationReplyClaim | null> {
    const { data, error } = await this.supabase.rpc(
      "claim_automation_reply",
      {
        p_user_id: input.userId,
        p_post_id: input.postId,
        p_lead_id: input.leadId,
        p_history_id: input.historyId,
        p_now: input.nowIso,
        p_lease_expires_at: input.leaseExpiresAt,
      },
    );
    if (error) fail("Could not claim automation reply", error);
    const rows = Array.isArray(data) ? data : data ? [data] : [];
    const row = rows[0];
    return row ? mapAutomationReplyClaim(asRow(row)) : null;
  }

  async completeAutomationReply(
    userId: string,
    postId: string,
    input: { replyId?: string | null } = {},
  ): Promise<void> {
    const patch: Record<string, unknown> = {
      status: "sent",
      lease_expires_at: null,
      updated_at: new Date().toISOString(),
    };
    if (input.replyId !== undefined) patch.reply_id = input.replyId;
    const { error } = await this.supabase
      .from("automation_reply_claims")
      .update(patch)
      .eq("user_id", userId)
      .eq("post_id", postId);
    if (error) fail("Could not complete automation reply claim", error);
  }

  async releaseAutomationReply(
    userId: string,
    postId: string,
  ): Promise<void> {
    const { error } = await this.supabase
      .from("automation_reply_claims")
      .delete()
      .eq("user_id", userId)
      .eq("post_id", postId)
      .eq("status", "claimed");
    if (error) fail("Could not release automation reply claim", error);
  }

  async getAutomationReplyClaim(
    userId: string,
    postId: string,
  ): Promise<AutomationReplyClaim | null> {
    const { data, error } = await this.supabase
      .from("automation_reply_claims")
      .select("*")
      .eq("user_id", userId)
      .eq("post_id", postId)
      .maybeSingle();
    if (error) fail("Could not load automation reply claim", error);
    return data ? mapAutomationReplyClaim(asRow(data)) : null;
  }

  async enqueueAutomationJob(
    input: EnqueueAutomationJobInput,
  ): Promise<AutomationJobRecord> {
    const dedupeKey = sanitizeAutomationText(input.dedupeKey, 200);
    const timestamp = new Date().toISOString();
    const { data, error } = await this.supabase
      .from("automation_jobs")
      .upsert(
        {
          user_id: input.userId,
          type: input.type,
          dedupe_key: dedupeKey,
          max_attempts: Math.min(
            20,
            Math.max(1, Math.floor(input.maxAttempts ?? 3)),
          ),
          available_at: input.availableAt ?? timestamp,
          payload: sanitizeAutomationMetadata(input.payload),
        },
        { onConflict: "user_id,dedupe_key", ignoreDuplicates: true },
      )
      .select("*");
    if (error) fail("Could not enqueue automation job", error);
    const inserted = asRows(data)[0];
    if (inserted) return mapAutomationJob(inserted);
    const existing = await this.supabase
      .from("automation_jobs")
      .select("*")
      .eq("user_id", input.userId)
      .eq("dedupe_key", dedupeKey)
      .single();
    if (existing.error) fail("Could not load automation job", existing.error);
    return mapAutomationJob(asRow(existing.data));
  }

  async claimAutomationJob(
    input: ClaimAutomationJobInput,
  ): Promise<AutomationJobRecord | null> {
    const { data, error } = await this.supabase.rpc("claim_automation_job", {
      p_user_id: input.userId,
      p_types: input.types ?? null,
      p_now: input.nowIso,
      p_lease_expires_at: input.leaseExpiresAt,
      p_job_id: input.jobId ?? null,
    });
    if (error) fail("Could not claim automation job", error);
    const rows = Array.isArray(data) ? data : data ? [data] : [];
    const row = rows[0];
    return row ? mapAutomationJob(asRow(row)) : null;
  }

  async completeAutomationJob(
    userId: string,
    jobId: string,
  ): Promise<AutomationJobRecord | null> {
    const timestamp = new Date().toISOString();
    const { data, error } = await this.supabase
      .from("automation_jobs")
      .update({
        status: "completed",
        lease_expires_at: null,
        last_error: null,
        completed_at: timestamp,
        updated_at: timestamp,
      })
      .eq("user_id", userId)
      .eq("id", jobId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not complete automation job", error);
    return data ? mapAutomationJob(asRow(data)) : null;
  }

  async failAutomationJob(
    userId: string,
    jobId: string,
    input: {
      error: string;
      retryDelayMs?: number;
      nowIso?: string;
      deadLetter?: boolean;
    },
  ): Promise<AutomationJobRecord | null> {
    const current = await this.supabase
      .from("automation_jobs")
      .select("*")
      .eq("user_id", userId)
      .eq("id", jobId)
      .maybeSingle();
    if (current.error) fail("Could not load automation job", current.error);
    if (!current.data) return null;
    const job = mapAutomationJob(asRow(current.data));
    const timestamp = input.nowIso ?? new Date().toISOString();
    const delayMs =
      input.retryDelayMs ??
      Math.min(3_600_000, 60_000 * 2 ** Math.max(0, job.attempts - 1));
    const deadLetter =
      input.deadLetter === true || job.attempts >= job.maxAttempts;
    const baseMs = Date.parse(timestamp);
    const patch = {
      status: deadLetter ? "dead_letter" : "pending",
      last_error: sanitizeAutomationText(input.error, 240),
      lease_expires_at: null,
      updated_at: timestamp,
      ...(deadLetter
        ? {}
        : {
            available_at: new Date(
              (Number.isFinite(baseMs) ? baseMs : Date.now()) +
                Math.max(0, delayMs),
            ).toISOString(),
          }),
    };
    const { data, error } = await this.supabase
      .from("automation_jobs")
      .update(patch)
      .eq("user_id", userId)
      .eq("id", jobId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not fail automation job", error);
    return data ? mapAutomationJob(asRow(data)) : null;
  }

  async retryAutomationJob(
    userId: string,
    jobId: string,
    nowIso?: string,
  ): Promise<AutomationJobRecord | null> {
    const timestamp = nowIso ?? new Date().toISOString();
    const { data, error } = await this.supabase
      .from("automation_jobs")
      .update({
        status: "pending",
        attempts: 0,
        available_at: timestamp,
        lease_expires_at: null,
        last_error: null,
        completed_at: null,
        updated_at: timestamp,
      })
      .eq("user_id", userId)
      .eq("id", jobId)
      .select("*")
      .maybeSingle();
    if (error) fail("Could not retry automation job", error);
    return data ? mapAutomationJob(asRow(data)) : null;
  }

  async listAutomationJobs(
    userId: string,
    options: ListAutomationJobsOptions = {},
  ): Promise<AutomationJobRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    let query = this.supabase
      .from("automation_jobs")
      .select("*")
      .eq("user_id", userId);
    if (options.status !== undefined) {
      query = query.eq("status", options.status);
    }
    if (options.type !== undefined) query = query.eq("type", options.type);
    const { data, error } = await query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) fail("Could not load automation jobs", error);
    return asRows(data).map(mapAutomationJob);
  }

  async countAutomationJobs(
    userId: string,
    status?: AutomationJobRecord["status"],
  ): Promise<number> {
    let query = this.supabase
      .from("automation_jobs")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (status !== undefined) query = query.eq("status", status);
    const { count, error } = await query;
    if (error) fail("Could not count automation jobs", error);
    return count ?? 0;
  }

  async recoverOrphanedAutomationJobs(
    userId: string,
    input: RecoverOrphanedAutomationJobsInput = {},
  ): Promise<RecoverOrphanedAutomationJobsResult> {
    const timestamp = input.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(timestamp);
    const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
    const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 100)));
    const result: RecoverOrphanedAutomationJobsResult = {
      requeued: 0,
      deadLettered: 0,
      cleaned: 0,
      analysisJobs: [],
    };
    const { data, error } = await this.supabase
      .from("automation_jobs")
      .select("*")
      .eq("user_id", userId)
      .in("status", ["pending", "running"])
      .order("created_at", { ascending: true })
      .limit(Math.min(500, limit * 3));
    if (error) fail("Could not load orphaned automation jobs", error);
    const orphaned = asRows(data)
      .map(mapAutomationJob)
      .filter((job) =>
        isOrphanedAutomationJob(job, {
          nowMs: effectiveNowMs,
          stalePendingMs: input.stalePendingMs,
        }),
      )
      .slice(0, limit);
    for (const job of orphaned) {
      const cleanDiscovery = job.type === "discovery";
      const deadLetter = !cleanDiscovery && job.attempts >= job.maxAttempts;
      const patch: Record<string, unknown> = {
        status: cleanDiscovery
          ? "completed"
          : deadLetter
            ? "dead_letter"
            : "pending",
        lease_expires_at: null,
        updated_at: timestamp,
        ...(cleanDiscovery ? { completed_at: timestamp } : {}),
        ...(!cleanDiscovery && !deadLetter
          ? { available_at: timestamp, completed_at: null }
          : {}),
        ...(deadLetter
          ? {
              last_error:
                job.lastError ??
                "Recovered after its lease expired with no attempts remaining.",
            }
          : cleanDiscovery
            ? { last_error: null }
            : {}),
      };
      const { data: updated, error: updateError } = await this.supabase
        .from("automation_jobs")
        .update(patch)
        .eq("user_id", userId)
        .eq("id", job.id)
        .select("*")
        .maybeSingle();
      if (updateError) fail("Could not recover orphaned automation job", updateError);
      const mapped = updated ? mapAutomationJob(asRow(updated)) : null;
      if (cleanDiscovery) {
        result.cleaned += 1;
      } else if (deadLetter) {
        result.deadLettered += 1;
      } else {
        result.requeued += 1;
        if (job.type === "analysis") {
          result.analysisJobs.push(
            mapped ?? { ...job, status: "pending", availableAt: timestamp },
          );
        }
      }
    }
    return result;
  }

  async upsertReplyOutcome(
    input: UpsertReplyOutcomeInput,
  ): Promise<ReplyOutcomeRecord> {
    const timestamp = new Date().toISOString();
    const existingResult = await this.supabase
      .from("reply_outcomes")
      .select("*")
      .eq("user_id", input.userId)
      .eq("reply_id", input.replyId)
      .maybeSingle();
    if (existingResult.error) {
      fail("Could not load reply outcome", existingResult.error);
    }
    const existing = existingResult.data
      ? mapReplyOutcome(asRow(existingResult.data))
      : null;
    const replyResult = await this.supabase
      .from("reply_suggestions")
      .select("*")
      .eq("id", input.replyId)
      .eq("user_id", input.userId)
      .maybeSingle();
    if (replyResult.error) fail("Could not load reply draft", replyResult.error);
    const reply = replyResult.data ? mapReply(asRow(replyResult.data)) : null;
    let analysis: LeadAnalysisRecord | null = null;
    if (input.leadScore === undefined || input.leadCategory === undefined || input.promptVersion === undefined) {
      const leadResult = await this.supabase
        .from("leads")
        .select("*")
        .eq("id", input.leadId)
        .eq("user_id", input.userId)
        .maybeSingle();
      if (leadResult.error) fail("Could not load lead", leadResult.error);
      if (leadResult.data) {
        const lead = mapLead(asRow(leadResult.data));
        const analysisResult = await this.supabase
          .from("lead_analysis")
          .select("*")
          .eq("id", lead.analysisId)
          .eq("user_id", input.userId)
          .maybeSingle();
        if (analysisResult.error) {
          fail("Could not load lead analysis", analysisResult.error);
        }
        analysis = analysisResult.data
          ? mapAnalysis(asRow(analysisResult.data))
          : null;
      }
    }
    const rejectionReason =
      input.rejectionReason !== undefined
        ? input.rejectionReason
        : existing?.rejectionReason ?? null;
    const evaluation =
      input.evaluation ??
      (rejectionReason !== null && !existing ? "bad" : undefined) ??
      existing?.evaluation ??
      "pending";
    const next = {
      sent_at:
        input.sentAt !== undefined
          ? input.sentAt
          : existing?.sentAt ?? reply?.sentAt ?? null,
      evaluation,
      rejection_reason:
        evaluation === "good" && input.rejectionReason === undefined
          ? null
          : rejectionReason,
      rejection_notes:
        input.rejectionNotes !== undefined
          ? input.rejectionNotes
            ? sanitizeAutomationText(input.rejectionNotes)
            : null
          : evaluation === "good" && input.rejectionReason === undefined
            ? null
            : existing?.rejectionNotes ?? null,
      model_provider: sanitizeAutomationText(
        input.modelProvider ??
          existing?.modelProvider ??
          reply?.modelProvider ??
          "unknown",
        80,
      ) || "unknown",
      prompt_version:
        input.promptVersion !== undefined
          ? input.promptVersion
          : existing?.promptVersion ?? analysis?.promptVersion ?? null,
      lead_score:
        input.leadScore !== undefined
          ? input.leadScore
          : existing?.leadScore ?? analysis?.score ?? null,
      lead_category:
        input.leadCategory !== undefined
          ? input.leadCategory
          : existing?.leadCategory ?? analysis?.classification ?? null,
      updated_at: timestamp,
    };
    if (existing) {
      const { data, error } = await this.supabase
        .from("reply_outcomes")
        .update(next)
        .eq("id", existing.id)
        .eq("user_id", input.userId)
        .select("*")
        .single();
      if (error) fail("Could not update reply outcome", error);
      return mapReplyOutcome(asRow(data));
    }
    const { data, error } = await this.supabase
      .from("reply_outcomes")
      .insert({
        user_id: input.userId,
        reply_id: input.replyId,
        lead_id: input.leadId,
        ...next,
        created_at: timestamp,
      })
      .select("*")
      .single();
    if (error) fail("Could not record reply outcome", error);
    return mapReplyOutcome(asRow(data));
  }

  async getReplyOutcome(
    userId: string,
    replyId: string,
  ): Promise<ReplyOutcomeRecord | null> {
    const { data, error } = await this.supabase
      .from("reply_outcomes")
      .select("*")
      .eq("user_id", userId)
      .eq("reply_id", replyId)
      .maybeSingle();
    if (error) fail("Could not load reply outcome", error);
    return data ? mapReplyOutcome(asRow(data)) : null;
  }

  async listReplyOutcomes(
    userId: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<ReplyOutcomeRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const { data, error } = await this.supabase
      .from("reply_outcomes")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + limit - 1);
    if (error) fail("Could not load reply outcomes", error);
    return asRows(data).map(mapReplyOutcome);
  }

  async countReplyOutcomes(userId: string): Promise<number> {
    const { count, error } = await this.supabase
      .from("reply_outcomes")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (error) fail("Could not count reply outcomes", error);
    return count ?? 0;
  }

  async deleteWorkspaceData(userId: string): Promise<void> {
    const steps: Array<{
      table: string;
      label: string;
    }> = [
      { table: "reply_outcomes", label: "reply outcomes" },
      { table: "automation_reply_claims", label: "reply claims" },
      { table: "automation_jobs", label: "automation jobs" },
      { table: "automation_events", label: "automation events" },
      { table: "automation_alerts", label: "automation alerts" },
      { table: "reply_suggestions", label: "reply drafts" },
      { table: "local_lead_search_areas", label: "local search areas" },
      { table: "local_business_leads", label: "local business leads" },
      { table: "leads", label: "leads" },
      { table: "lead_analysis", label: "analyses" },
      { table: "search_history_results", label: "search history results" },
      { table: "posts", label: "posts" },
      { table: "search_history", label: "search history" },
      { table: "connected_accounts", label: "connections" },
      { table: "threads_home_feed_cookies", label: "Threads home-feed cookie" },
      { table: "user_learning_profiles", label: "learned preferences" },
      { table: "search_schedule_runs", label: "automation history" },
      { table: "search_schedules", label: "search schedules" },
    ];
    for (const step of steps) {
      const { error } = await this.supabase
        .from(step.table)
        .delete()
        .eq("user_id", userId);
      if (error) fail(`Could not delete ${step.label}`, error);
    }
  }
}
