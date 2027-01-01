import type {
  AnalysisFeedback,
  AnalysisStatus,
  AutomationAlertRecord,
  AutomationAlertSeverity,
  AutomationEventLevel,
  AutomationEventRecord,
  AutomationJobRecord,
  AutomationJobStatus,
  AutomationJobType,
  AutomationMetadata,
  AutomationReplyClaim,
  AutomationSentReply,
  ConnectedAccount,
  ConnectionStatus,
  DataSource,
  LeadAnalysisRecord,
  LeadCategory,
  LeadDetail,
  LeadListItem,
  LeadRecord,
  LeadStatus,
  LocalBusinessLeadRecord,
  LocalLeadSearchAreaInput,
  LocalLeadSearchAreaRecord,
  LocalLeadUpsertInput,
  LocalWebsiteStatus,
  PostRecord,
  PostIntent,
  Priority,
  ReplyOutcomeEvaluation,
  ReplyOutcomeRecord,
  ReplyRejectionReason,
  ReplySendSource,
  ReplySuggestionRecord,
  SearchAnalysisMetrics,
  SearchHistoryRecord,
  SearchParameters,
  SearchResultItem,
  SearchSchedule,
  SearchScheduleRun,
  SearchScheduleRunStatus,
  SearchScheduleRunTrigger,
  SearchStatus,
  ThreadsCommunityId,
  ThreadsHomeFeedCookie,
  User,
  UserLearningProfile,
} from "@/lib/domain";

export type UpsertPostInput = {
  userId: string;
  source: DataSource;
  externalPostId: string;
  authorIdentifier: string | null;
  content: string;
  permalink: string | null;
  publishedAt: string | null;
  /** UTC ISO-8601 retrieval timestamp. */
  retrievedAt: string;
  /** Threads Community where an owner-only community search found the post. */
  communityId?: ThreadsCommunityId | null;
};

export type UpsertAnalysisInput = {
  userId: string;
  postId: string;
  isRelevant: boolean;
  classification: LeadCategory;
  intent: string;
  businessContext: string | null;
  requirements: string[];
  intentScore: number;
  relevanceScore: number;
  specificityScore: number;
  opportunityScore: number;
  score: number;
  priority: Priority;
  explanation: string;
  suggestedReply: string | null;
  modelProvider: string;
  modelName: string | null;
  promptVersion: string | null;
  goalMatch?: boolean | null;
  goalMatchReason?: string | null;
  goalText?: string | null;
  postIntent?: PostIntent | null;
  topics?: string[];
};

export type SaveConnectionInput = {
  userId: string;
  provider: "threads";
  providerUserId: string;
  username: string;
  accessTokenEncrypted: string;
  tokenExpiresAt: string | null;
};

export type CreateSearchHistoryInput = {
  userId: string;
  dataSource: DataSource;
  keyword: string;
  parameters: SearchParameters;
  status: SearchStatus;
  resultCount: number;
  errorMessage: string | null;
  errorCode?: string | null;
  /** Pass null for searches whose AI analysis is still queued. */
  completedAt?: string | null;
};

export type UpdateSearchHistoryInput = {
  status?: SearchStatus;
  resultCount?: number;
  errorMessage?: string | null;
  errorCode?: string | null;
  completedAt?: string | null;
};

export type SearchHistoryResultInput = {
  postId: string;
  analysisStatus?: AnalysisStatus;
  analysisErrorCode?: string | null;
  analysisErrorMessage?: string | null;
  analysisAttempts?: number;
  /**
   * True when the post was queued for background AI analysis after the
   * priority cap was reached. It stays pending until the queue drains.
   */
  analysisDeferred?: boolean;
  /**
   * Explicitly false keeps the post marked unseen until analysis completes.
   * Omitted/default entries are marked seen immediately as before.
   */
  seen?: boolean;
};

export type UpdateSearchResultStatusInput = {
  analysisStatus: AnalysisStatus;
  analysisErrorCode?: string | null;
  analysisErrorMessage?: string | null;
  analysisAttempts?: number;
  leaseExpiresAt?: string | null;
};

export type ClaimedSearchResultAnalysis = {
  item: SearchResultItem;
  attempts: number;
};

export type CreateReplyInput = {
  userId: string;
  leadId: string;
  generatedContent: string;
  modelProvider: string;
};

export type MarkReplySentInput = {
  /** The final reply text that was published to Threads. */
  content: string;
  sentAt: string;
  remoteReplyId: string;
  sendSource: ReplySendSource;
};

export type ListAutomationSentRepliesOptions = {
  trigger?: SearchScheduleRunTrigger | "all";
  limit?: number;
  offset?: number;
};

export type UpdateSearchScheduleRunInput = {
  lastRunAt: string;
  lastRunStatus: SearchScheduleRunStatus;
  lastRunError: string | null;
  lastFetchedCount: number;
  lastRepliedCount: number;
};

export type UpdateSearchScheduleRunRecordInput = {
  status?: SearchScheduleRunStatus;
  leadsSavedCount?: number;
  repliedCount?: number;
  analysisPending?: boolean;
  errorMessage?: string | null;
};

export type SearchHistoryAutomationOutcomeCounts = {
  leadsSavedCount: number;
  repliedCount: number;
};

export type LeadListPageQuery = {
  status?: LeadStatus;
  priority?: Priority;
  category?: LeadCategory;
  source?: DataSource;
  query?: string;
  page: number;
  limit: number;
};

export type LeadListPageResult = {
  items: LeadListItem[];
  page: number;
  limit: number;
  total: number;
  /** Unfiltered total for the user's saved leads, when returned by the store. */
  allTotal?: number;
  hasMore: boolean;
};

export type SearchHistoryDetail = {
  history: SearchHistoryRecord;
  items: SearchResultItem[];
};

export type SearchHistoryPageResult = {
  items: SearchHistoryRecord[];
  total: number;
  hasMore?: boolean;
};

export type LocalLeadListQuery = {
  page: number;
  limit: number;
  websiteStatus?: LocalWebsiteStatus;
  contact?: "contacted" | "uncontacted";
  query?: string;
  /** Newest updated first by default; contacted view sorts by contacted date. */
  sort?: "recent" | "contacted";
  /** Restrict counts and rows to one current search's matched place ids. */
  placeIds?: string[];
};

export type LocalLeadStatusCounts = {
  all: number;
  NO_WEBSITE: number;
  SOCIAL_ONLY: number;
  HAS_WEBSITE: number;
};

export type LocalLeadContactCounts = {
  all: number;
  contacted: number;
  uncontacted: number;
};

export type LocalLeadPageResult = {
  items: LocalBusinessLeadRecord[];
  page: number;
  limit: number;
  /** Rows matching current filters and search scope. */
  total: number;
  /** Rows in the current scope before filters. */
  scopeTotal: number;
  hasMore: boolean;
  statusCounts: LocalLeadStatusCounts;
  contactCounts: LocalLeadContactCounts;
};

export type SearchResultListQuery = {
  page: number;
  limit: number;
  categories?: LeadCategory[];
};

export type SearchResultPageResult = {
  items: SearchResultItem[];
  page: number;
  limit: number;
  total: number;
  unfilteredTotal: number;
  hasMore: boolean;
  categoryCounts: Array<{ category: LeadCategory; count: number }>;
  metrics: SearchAnalysisMetrics;
};

export type LeadDashboardSummary = {
  total: number;
  highPriority: number;
  inProgress: number;
  converted: number;
  statusCounts: Record<string, number>;
  priorityCounts: Record<string, number>;
  categoryCounts: Record<string, number>;
  recentLeads: LeadListItem[];
};

export type RecordAutomationEventInput = {
  userId: string;
  kind: string;
  level?: AutomationEventLevel;
  message: string;
  metadata?: AutomationMetadata;
};

export type ListAutomationEventsOptions = {
  limit?: number;
  offset?: number;
  level?: AutomationEventLevel;
  kind?: string;
};

export type RecordAutomationAlertInput = {
  userId: string;
  alertKey: string;
  severity?: AutomationAlertSeverity;
  title: string;
  message: string;
  metadata?: AutomationMetadata;
};

export type EnqueueAutomationJobInput = {
  userId: string;
  type: AutomationJobType;
  dedupeKey: string;
  maxAttempts?: number;
  availableAt?: string;
  payload?: AutomationMetadata;
};

export type ClaimAutomationJobInput = {
  userId: string;
  types?: AutomationJobType[];
  /** Restrict the claim to one specific queued job. */
  jobId?: string;
  nowIso: string;
  leaseExpiresAt: string;
};

export type ListAutomationJobsOptions = {
  limit?: number;
  offset?: number;
  status?: AutomationJobStatus;
  type?: AutomationJobType;
};

export type RecoverOrphanedAutomationJobsInput = {
  /** Current time; defaults to the store clock. */
  nowIso?: string;
  /** Only pending jobs due for at least this long are considered orphaned. */
  stalePendingMs?: number;
  /** Maximum number of orphaned jobs to recover in one call. */
  limit?: number;
};

export type RecoverOrphanedAutomationJobsResult = {
  requeued: number;
  deadLettered: number;
  cleaned: number;
  /** Requeued analysis jobs the caller should execute. */
  analysisJobs: AutomationJobRecord[];
};

export type ClaimAutomationReplyInput = {
  userId: string;
  postId: string;
  leadId: string;
  historyId: string;
  nowIso: string;
  leaseExpiresAt: string;
};

export type UpsertReplyOutcomeInput = {
  userId: string;
  replyId: string;
  leadId: string;
  sentAt?: string | null;
  evaluation?: ReplyOutcomeEvaluation;
  rejectionReason?: ReplyRejectionReason | null;
  rejectionNotes?: string | null;
  modelProvider?: string;
  promptVersion?: string | null;
  leadScore?: number | null;
  leadCategory?: LeadCategory | null;
};

/**
 * Persistence boundary. Two implementations exist:
 * - DemoStore: file-backed JSON for local demo mode / tests
 * - SupabaseStore: Supabase Postgres with RLS, scoped to the signed-in user
 * Every method receives the owning userId and must never read or mutate
 * another user's rows.
 */
export interface DataStore {
  getUser(userId: string): Promise<User | null>;
  updateUserFullName(userId: string, fullName: string): Promise<User | null>;

  getConnection(
    userId: string,
    provider: "threads",
  ): Promise<ConnectedAccount | null>;
  saveConnection(input: SaveConnectionInput): Promise<ConnectedAccount>;
  setConnectionStatus(
    userId: string,
    provider: "threads",
    status: ConnectionStatus,
  ): Promise<void>;
  deleteConnection(userId: string, provider: "threads"): Promise<void>;

  /** Encrypted owner-only Threads session cookie for home-feed scraping. */
  getThreadsHomeFeedCookie(
    userId: string,
  ): Promise<ThreadsHomeFeedCookie | null>;
  saveThreadsHomeFeedCookie(input: {
    userId: string;
    cookieEncrypted: string;
  }): Promise<ThreadsHomeFeedCookie>;
  deleteThreadsHomeFeedCookie(userId: string): Promise<void>;

  createSearchHistory(
    input: CreateSearchHistoryInput,
  ): Promise<SearchHistoryRecord>;
  listSearchHistory(
    userId: string,
    limit?: number,
    offset?: number,
  ): Promise<SearchHistoryRecord[]>;
  /** Optional combined page + total for paged stores. */
  listSearchHistoryPage?(
    userId: string,
    limit?: number,
    offset?: number,
  ): Promise<SearchHistoryPageResult>;
  countSearchHistory(userId: string): Promise<number>;
  getSearchHistory(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryRecord | null>;
  /** Optional single-request history + results fetch for paged stores. */
  getSearchHistoryDetail?(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryDetail | null>;
  /** Server-filtered, paginated stored results for one history record. */
  listSearchHistoryResultsPage?(
    userId: string,
    historyId: string,
    query: SearchResultListQuery,
  ): Promise<SearchResultPageResult | null>;
  /** Newest history whose analysis queue is still queued or running. */
  findLatestActiveSearchHistory(
    userId: string,
    excludeHistoryId?: string,
  ): Promise<SearchHistoryRecord | null>;
  updateSearchHistory(
    userId: string,
    historyId: string,
    patch: UpdateSearchHistoryInput,
  ): Promise<SearchHistoryRecord | null>;
  /** Replaces the stored result list for one history record, preserving order. */
  setSearchHistoryResults(
    userId: string,
    historyId: string,
    results: Array<string | SearchHistoryResultInput>,
  ): Promise<void>;
  /** Returns posts, analyses, and analysis queue states newest published first. */
  getSearchHistoryResults(
    userId: string,
    historyId: string,
  ): Promise<SearchResultItem[]>;
  /**
   * Returns the stored history/post links for the given histories and posts.
   * Used to avoid scanning every history when retrying pending auto-replies.
   */
  findSearchResultHistoryLinks(
    userId: string,
    historyIds: string[],
    postIds: string[],
  ): Promise<Array<{ historyId: string; postId: string }>>;
  updateSearchResultStatus(
    userId: string,
    historyId: string,
    postId: string,
    patch: UpdateSearchResultStatusInput,
  ): Promise<void>;
  /**
   * Atomically claims the next pending result, or a running result whose lease
   * expired, for AI analysis. Returns null when nothing can be claimed.
   */
  claimNextSearchResultAnalysis(
    userId: string,
    historyId: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<ClaimedSearchResultAnalysis | null>;
  /** External post IDs for this user/source that already appeared in a search. */
  findSeenExternalPostIds(
    userId: string,
    source: DataSource,
    externalPostIds: string[],
  ): Promise<Set<string>>;
  /** Marks stored posts as seen once their deferred analysis completes. */
  markPostsSeen(userId: string, postIds: string[]): Promise<void>;
  deleteSearchHistory(userId: string, historyId: string): Promise<boolean>;

  /** Local Google Places leads, upserted per owner + Google place id. */
  upsertLocalLeads(
    userId: string,
    inputs: LocalLeadUpsertInput[],
  ): Promise<LocalBusinessLeadRecord[]>;
  listLocalLeads(userId: string): Promise<LocalBusinessLeadRecord[]>;
  /** Server-filtered and paginated local business leads. */
  listLocalLeadsPage?(
    userId: string,
    query: LocalLeadListQuery,
  ): Promise<LocalLeadPageResult>;
  /** Contacted local leads shown in their own Leads page group. */
  listContactedLocalLeads(
    userId: string,
  ): Promise<LocalBusinessLeadRecord[]>;
  updateLocalLeadContacted(
    userId: string,
    leadId: string,
    contacted: boolean,
  ): Promise<LocalBusinessLeadRecord | null>;
  deleteLocalLead(userId: string, leadId: string): Promise<boolean>;
  /** Map areas already fetched from Google Places for this owner. */
  listLocalLeadSearchAreas(
    userId: string,
  ): Promise<LocalLeadSearchAreaRecord[]>;
  recordLocalLeadSearchArea(
    userId: string,
    input: LocalLeadSearchAreaInput,
  ): Promise<LocalLeadSearchAreaRecord>;

  upsertPost(input: UpsertPostInput): Promise<PostRecord>;
  getPost(userId: string, postId: string): Promise<PostRecord | null>;
  upsertAnalysis(input: UpsertAnalysisInput): Promise<LeadAnalysisRecord>;
  getAnalysis(
    userId: string,
    analysisId: string,
  ): Promise<LeadAnalysisRecord | null>;
  getAnalysisByPost(
    userId: string,
    postId: string,
  ): Promise<LeadAnalysisRecord | null>;
  setAnalysisFeedback(
    userId: string,
    analysisId: string,
    feedback: AnalysisFeedback,
  ): Promise<LeadAnalysisRecord | null>;
  /** Feedback-labelled analyses joined with their posts for this user. */
  listFeedbackExamples(
    userId: string,
  ): Promise<Array<{ analysis: LeadAnalysisRecord; post: PostRecord }>>;
  getUserLearningProfile(
    userId: string,
  ): Promise<UserLearningProfile | null>;
  saveUserLearningProfile(
    profile: UserLearningProfile,
  ): Promise<UserLearningProfile>;
  /** User IDs with at least one feedback-labelled analysis (scheduled learning). */
  listUserIdsWithFeedback(): Promise<string[]>;

  getSearchSchedule(userId: string): Promise<SearchSchedule | null>;
  saveSearchSchedule(schedule: SearchSchedule): Promise<SearchSchedule>;
  updateSearchScheduleRun(
    userId: string,
    patch: UpdateSearchScheduleRunInput,
  ): Promise<SearchSchedule | null>;
  /** Enabled schedules across all users for the scheduled cron sweep. */
  listEnabledSearchSchedules(): Promise<SearchSchedule[]>;
  createSearchScheduleRun(run: SearchScheduleRun): Promise<SearchScheduleRun>;
  updateSearchScheduleRunRecord(
    userId: string,
    runId: string,
    patch: UpdateSearchScheduleRunRecordInput,
  ): Promise<SearchScheduleRun | null>;
  listSearchScheduleRuns(
    userId: string,
    limit?: number,
    offset?: number,
  ): Promise<SearchScheduleRun[]>;
  countSearchScheduleRuns(userId: string): Promise<number>;
  /** Leads and auto-sent replies attributable to one search history's posts. */
  countSearchHistoryAutomationOutcomes(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryAutomationOutcomeCounts>;
  /** Posts whose reply was sent by scheduled automation or a manual Run now. */
  listAutomationSentReplies(
    userId: string,
    options?: ListAutomationSentRepliesOptions,
  ): Promise<AutomationSentReply[]>;
  countAutomationSentReplies(
    userId: string,
    trigger?: SearchScheduleRunTrigger | "all",
  ): Promise<number>;
  countAutomationSentRepliesSince(
    userId: string,
    sinceIso: string,
    trigger?: SearchScheduleRunTrigger | "all",
  ): Promise<number>;

  createLead(
    userId: string,
    postId: string,
    analysisId: string,
  ): Promise<LeadRecord>;
  findLeadByPost(userId: string, postId: string): Promise<LeadRecord | null>;
  listLeads(userId: string): Promise<LeadListItem[]>;
  /** Optional aggregate dashboard summary for paged stores. */
  getLeadDashboardSummary?(
    userId: string,
  ): Promise<LeadDashboardSummary>;
  /** Optional server-side filtered/paginated leads query for paged stores. */
  listLeadsPage?(
    userId: string,
    query: LeadListPageQuery,
  ): Promise<LeadListPageResult>;
  getLeadDetail(userId: string, leadId: string): Promise<LeadDetail | null>;
  updateLead(
    userId: string,
    leadId: string,
    patch: { status?: LeadStatus; notes?: string },
  ): Promise<LeadRecord | null>;
  deleteLead(userId: string, leadId: string): Promise<boolean>;

  createReply(input: CreateReplyInput): Promise<ReplySuggestionRecord>;
  updateReply(
    userId: string,
    replyId: string,
    content: string,
  ): Promise<ReplySuggestionRecord | null>;
  getReply(
    userId: string,
    replyId: string,
  ): Promise<ReplySuggestionRecord | null>;
  /**
   * Stores the published reply content, timestamp, and remote Threads ID.
   * Returns null when the draft does not exist for the user or was already sent.
   */
  markReplySent(
    userId: string,
    replyId: string,
    input: MarkReplySentInput,
  ): Promise<ReplySuggestionRecord | null>;

  /** Durable, secret-free automation observability. */
  recordAutomationEvent(
    input: RecordAutomationEventInput,
  ): Promise<AutomationEventRecord>;
  listAutomationEvents(
    userId: string,
    options?: ListAutomationEventsOptions,
  ): Promise<AutomationEventRecord[]>;
  countAutomationEvents(
    userId: string,
    options?: Pick<ListAutomationEventsOptions, "level" | "kind">,
  ): Promise<number>;
  recordAutomationAlert(
    input: RecordAutomationAlertInput,
  ): Promise<AutomationAlertRecord>;
  listAutomationAlerts(
    userId: string,
    options?: {
      includeResolved?: boolean;
      limit?: number;
      offset?: number;
    },
  ): Promise<AutomationAlertRecord[]>;
  countAutomationAlerts?(
    userId: string,
    options?: { includeResolved?: boolean },
  ): Promise<number>;
  resolveAutomationAlert(userId: string, alertKey: string): Promise<boolean>;

  /** Atomic per-post auto-reply claim with lease recovery. */
  claimAutomationReply(
    input: ClaimAutomationReplyInput,
  ): Promise<AutomationReplyClaim | null>;
  completeAutomationReply(
    userId: string,
    postId: string,
    input?: { replyId?: string | null },
  ): Promise<void>;
  releaseAutomationReply(userId: string, postId: string): Promise<void>;
  getAutomationReplyClaim(
    userId: string,
    postId: string,
  ): Promise<AutomationReplyClaim | null>;

  /** Durable automation job queue (discovery, analysis, reply). */
  enqueueAutomationJob(
    input: EnqueueAutomationJobInput,
  ): Promise<AutomationJobRecord>;
  claimAutomationJob(
    input: ClaimAutomationJobInput,
  ): Promise<AutomationJobRecord | null>;
  completeAutomationJob(
    userId: string,
    jobId: string,
  ): Promise<AutomationJobRecord | null>;
  failAutomationJob(
    userId: string,
    jobId: string,
    input: {
      error: string;
      retryDelayMs?: number;
      nowIso?: string;
      /** Permanent failures dead-letter immediately regardless of attempts left. */
      deadLetter?: boolean;
    },
  ): Promise<AutomationJobRecord | null>;
  retryAutomationJob(
    userId: string,
    jobId: string,
    nowIso?: string,
  ): Promise<AutomationJobRecord | null>;
  listAutomationJobs(
    userId: string,
    options?: ListAutomationJobsOptions,
  ): Promise<AutomationJobRecord[]>;
  countAutomationJobs(
    userId: string,
    status?: AutomationJobStatus,
  ): Promise<number>;
  /**
   * Bounded recovery for orphaned pending jobs, expired running leases, and
   * superseded discovery jobs. Requeued analysis jobs are returned so the
   * caller can execute the save-lead/auto-reply stage.
   */
  recoverOrphanedAutomationJobs(
    userId: string,
    input?: RecoverOrphanedAutomationJobsInput,
  ): Promise<RecoverOrphanedAutomationJobsResult>;

  /** Real-world reply quality outcomes and human rejection reasons. */
  upsertReplyOutcome(
    input: UpsertReplyOutcomeInput,
  ): Promise<ReplyOutcomeRecord>;
  getReplyOutcome(
    userId: string,
    replyId: string,
  ): Promise<ReplyOutcomeRecord | null>;
  listReplyOutcomes(
    userId: string,
    options?: { limit?: number; offset?: number },
  ): Promise<ReplyOutcomeRecord[]>;
  countReplyOutcomes?(userId: string): Promise<number>;

  /** Clears workspace data but keeps the user account and login. */
  deleteWorkspaceData(userId: string): Promise<void>;
}
