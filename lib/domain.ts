/**
 * Shared domain types and constants for the Threads Lead Finder MVP.
 * Pure TypeScript: safe to import from server and client components.
 */

export const LEAD_STATUSES = [
  "New",
  "Qualified",
  "Contacted",
  "Converted",
  "Not Interested",
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export function isLeadStatus(value: unknown): value is LeadStatus {
  return typeof value === "string" && (LEAD_STATUSES as readonly string[]).includes(value);
}

export const LEAD_CATEGORIES = [
  "Website Development Needed",
  "Website Redesign Needed",
  "E-commerce Website Needed",
  "Web Application Needed",
  "Looking for Web Developer",
  "Goal Match",
  "General Business Discussion",
  "Not Relevant",
] as const;
export type LeadCategory = (typeof LEAD_CATEGORIES)[number];

export function isLeadCategory(value: unknown): value is LeadCategory {
  return typeof value === "string" && (LEAD_CATEGORIES as readonly string[]).includes(value);
}

export const PRIORITIES = ["High", "Medium", "Low"] as const;
export type Priority = (typeof PRIORITIES)[number];

export function isPriority(value: unknown): value is Priority {
  return typeof value === "string" && (PRIORITIES as readonly string[]).includes(value);
}

/** Product data sources. "demo" remains as a legacy row value only. */
export const DATA_SOURCES = [
  "threads",
  "ckelepel_threads",
  "threads_home_feed",
  "manual",
] as const;
export const LEGACY_DATA_SOURCES = ["demo"] as const;
export const ALL_DATA_SOURCES = [...LEGACY_DATA_SOURCES, ...DATA_SOURCES] as const;
export type DataSource = (typeof ALL_DATA_SOURCES)[number];

export const SEARCH_SOURCES = [
  "demo",
  "threads",
  "ckelepel_threads",
  "threads_home_feed",
] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

export const DATA_SOURCE_LABELS: Record<DataSource, string> = {
  demo: "Sample data",
  threads: "Threads",
  ckelepel_threads: "Live Threads search",
  threads_home_feed: "Threads home feed",
  manual: "Manual import",
};

/**
 * Threads Communities the workspace owner has joined. Community search is
 * owner-only and allowlisted to these ids; names are used in the Threads
 * search URL and UI badges without trusting arbitrary client input.
 */
export const THREADS_COMMUNITIES = [
  { id: "18399895213044171", name: "AI Threads" },
  { id: "18385410463067787", name: "Tech Threads" },
  { id: "18277495162083069", name: "Business Threads" },
] as const;

export type ThreadsCommunityId = (typeof THREADS_COMMUNITIES)[number]["id"];

export type ThreadsCommunity = {
  id: ThreadsCommunityId;
  name: string;
};

export function isThreadsCommunityId(
  value: unknown,
): value is ThreadsCommunityId {
  return (
    typeof value === "string" &&
    THREADS_COMMUNITIES.some((community) => community.id === value)
  );
}

export function getThreadsCommunity(
  value: string | null | undefined,
): ThreadsCommunity | null {
  if (typeof value !== "string") return null;
  const community = THREADS_COMMUNITIES.find((item) => item.id === value);
  return community
    ? { id: community.id as ThreadsCommunityId, name: community.name }
    : null;
}

/** Every allowlisted community, used as the owner's default schedule scope. */
export function defaultThreadsCommunityIds(): ThreadsCommunityId[] {
  return THREADS_COMMUNITIES.map((community) => community.id);
}

/** Keeps only allowlisted communities in first-seen order. */
export function normalizeThreadsCommunityIds(
  values: readonly string[] | null | undefined,
): ThreadsCommunityId[] {
  if (!Array.isArray(values)) return [];
  const seen = new Set<string>();
  const normalized: ThreadsCommunityId[] = [];
  for (const value of values) {
    if (!isThreadsCommunityId(value) || seen.has(value)) continue;
    seen.add(value);
    normalized.push(value);
  }
  return normalized;
}

/**
 * PRD v2.2 uses canonical source identifiers (mock, threads_authorized_api,
 * ckelepel_threads, manual_import). The database keeps the v2.0 identifiers for
 * existing sources so previous rows and migrations stay valid; API inputs
 * accept either form. Common misspellings are accepted as legacy aliases.
 */
export const DATA_SOURCE_ALIASES: Record<string, DataSource> = {
  mock: "demo",
  demo: "demo",
  threads_authorized_api: "threads",
  threads: "threads",
  ckelepel_threads: "ckelepel_threads",
  ckpelel_threads: "ckelepel_threads",
  threads_home_feed: "threads_home_feed",
  threads_homefeed: "threads_home_feed",
  home_feed: "threads_home_feed",
  manual_import: "manual",
  manual: "manual",
};

export function normalizeDataSource(value: unknown): DataSource | null {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(DATA_SOURCE_ALIASES, key)
    ? DATA_SOURCE_ALIASES[key]
    : null;
}

export function isDataSource(value: unknown): value is DataSource {
  return (
    typeof value === "string" &&
    (ALL_DATA_SOURCES as readonly string[]).includes(value)
  );
}

export function isSearchSource(value: unknown): value is SearchSource {
  return typeof value === "string" && (SEARCH_SOURCES as readonly string[]).includes(value);
}

/**
 * Search and automation expose one combined live Threads source:
 * ckelepel_threads runs public Threads search and, for the owner with a saved
 * session cookie, merges the Threads home feed in the same search. The legacy
 * threads_home_feed identifier is still accepted for stored rows and old
 * clients, but new searches and schedules always store the combined source.
 */
export function normalizeSearchSource(value: unknown): SearchSource | null {
  const source = normalizeDataSource(value);
  if (!source) return null;
  if (source === "threads_home_feed") return "ckelepel_threads";
  return isSearchSource(source) ? source : null;
}

export const SEARCH_STATUSES = [
  "queued",
  "running",
  "completed",
  "partial",
  "empty",
  "failed",
  "rate_limited",
] as const;
export type SearchStatus = (typeof SEARCH_STATUSES)[number];

export const SEARCH_STATUS_LABELS: Record<SearchStatus, string> = {
  queued: "Queued",
  running: "Analyzing...",
  completed: "Completed",
  partial: "Partial results",
  empty: "No results",
  failed: "Failed",
  rate_limited: "Rate limited",
};

export const ANALYSIS_STATUSES = [
  "pending",
  "running",
  "completed",
  "failed",
  "skipped",
] as const;
export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];

export function isAnalysisStatus(value: unknown): value is AnalysisStatus {
  return (
    typeof value === "string" &&
    (ANALYSIS_STATUSES as readonly string[]).includes(value)
  );
}

export const ANALYSIS_STATUS_LABELS: Record<AnalysisStatus, string> = {
  pending: "Pending",
  running: "Analyzing...",
  completed: "Completed",
  failed: "Failed",
  skipped: "Not analyzed",
};

export type AnalysisFeedback = "relevant" | "irrelevant";

export const LEARNING_PROFILE_VERSION = 1 as const;

/** A compact, feedback-labelled example persisted in the learned profile. */
export type LearnedPostExample = {
  analysisId: string;
  postId: string;
  content: string;
  classification: LeadCategory;
  postIntent: PostIntent | null;
  topics: string[];
  requirements: string[];
  score: number;
  feedbackAt: string | null;
};

/** Deterministic preference signals learned from the user's feedback. */
export type LearnedPreferences = {
  version: typeof LEARNING_PROFILE_VERSION;
  relevantCount: number;
  irrelevantCount: number;
  relevantExamples: LearnedPostExample[];
  irrelevantExamples: LearnedPostExample[];
  preferredKeywords: string[];
  suppressedKeywords: string[];
  preferredTopics: string[];
  suppressedTopics: string[];
  preferredCategories: LeadCategory[];
  /** Short excerpts/features from relevant feedback that likely made them relevant. */
  relevanceCauses: string[];
};

/** Latest learned state for one user, with a feedback fingerprint for gating. */
export type UserLearningProfile = {
  userId: string;
  feedbackFingerprint: string;
  feedbackCount: number;
  relevantCount: number;
  irrelevantCount: number;
  lastLearnedAt: string;
  updatedAt: string;
  preferences: LearnedPreferences;
};

export const SCHEDULE_RUN_STATUSES = ["success", "partial", "failed"] as const;
export type SearchScheduleRunStatus = (typeof SCHEDULE_RUN_STATUSES)[number];

export function isScheduleRunStatus(
  value: unknown,
): value is SearchScheduleRunStatus {
  return (
    typeof value === "string" &&
    (SCHEDULE_RUN_STATUSES as readonly string[]).includes(value)
  );
}

/** Scheduled automation cadence, matching the Supabase pg_cron job. */
export const AUTOMATION_INTERVAL_MINUTES = 20;
export const AUTOMATION_INTERVAL_MS = AUTOMATION_INTERVAL_MINUTES * 60_000;
/** Minutes past each hour when the scheduled automation sweep runs (UTC and WIB share the same minute because WIB is UTC+7). */
export const AUTOMATION_SCHEDULE_UTC_MINUTES = [0, 20, 40] as const;

/**
 * Per-user scheduled automation: fetch fresh posts for a goal/keywords, analyze
 * them, and optionally send reply drafts automatically to eligible live posts.
 */
export type SearchSchedule = {
  userId: string;
  enabled: boolean;
  goal: string;
  keywords: string[];
  source: SearchSource;
  language: SearchPostLanguage;
  limit: number;
  autoReply: boolean;
  maxRepliesPerRun: number;
  /** Allowlisted Threads Communities included by owner-only combined search. */
  communityIds?: ThreadsCommunityId[];
  lastRunAt: string | null;
  lastRunStatus: SearchScheduleRunStatus | null;
  lastRunError: string | null;
  lastFetchedCount: number;
  lastRepliedCount: number;
  createdAt: string;
  updatedAt: string;
};

export const SCHEDULE_RUN_TRIGGERS = ["hourly", "manual"] as const;
export type SearchScheduleRunTrigger = (typeof SCHEDULE_RUN_TRIGGERS)[number];

export function isScheduleRunTrigger(
  value: unknown,
): value is SearchScheduleRunTrigger {
  return (
    typeof value === "string" &&
    (SCHEDULE_RUN_TRIGGERS as readonly string[]).includes(value)
  );
}

export const REPLY_SEND_SOURCES = [
  "manual",
  "hourly_automation",
  "manual_automation",
] as const;
export type ReplySendSource = (typeof REPLY_SEND_SOURCES)[number];

export function isReplySendSource(value: unknown): value is ReplySendSource {
  return (
    typeof value === "string" &&
    (REPLY_SEND_SOURCES as readonly string[]).includes(value)
  );
}

export const REPLY_SEND_SOURCE_LABELS: Record<ReplySendSource, string> = {
  manual: "Manual send",
  hourly_automation: "Scheduled automation",
  manual_automation: "Manual Run now",
};

/** Reply sources produced by an automation trigger, for insight filtering. */
export function replySendSourcesForTrigger(
  trigger: SearchScheduleRunTrigger | "all",
): ReplySendSource[] {
  if (trigger === "hourly") return ["hourly_automation"];
  if (trigger === "manual") return ["manual_automation"];
  return ["hourly_automation", "manual_automation"];
}

/** One recorded execution of a user's scheduled automation. */
export type SearchScheduleRun = {
  id: string;
  userId: string;
  trigger: SearchScheduleRunTrigger;
  status: SearchScheduleRunStatus;
  goal: string;
  keywords: string[];
  source: SearchSource;
  autoReply: boolean;
  startedAt: string;
  finishedAt: string;
  fetchedCount: number;
  leadsSavedCount: number;
  repliedCount: number;
  analysisPending: boolean;
  searchHistoryId: string | null;
  errorMessage: string | null;
};

export type AnalysisStatusFilter = "all" | "relevant" | "not_relevant";

/** Universal author intent stored with every AI analysis, independent of the goal. */
export const POST_INTENTS = [
  "needs_service",
  "hiring",
  "offering_service",
  "discussion",
  "other",
] as const;
export type PostIntent = (typeof POST_INTENTS)[number];

export function isPostIntent(value: unknown): value is PostIntent {
  return (
    typeof value === "string" &&
    (POST_INTENTS as readonly string[]).includes(value)
  );
}

export const POST_INTENT_LABELS: Record<PostIntent, string> = {
  needs_service: "Needs a service",
  hiring: "Hiring / job opening",
  offering_service: "Offers a service",
  discussion: "Discussion",
  other: "Other",
};

/** Goal-derived criteria matched against stored post analyses. */
export type SearchPlanCriteria = {
  /** Author intents that satisfy the goal. Empty means any intent. */
  intents: PostIntent[];
  /** Topic keywords; a post must mention at least one. Empty means any topic. */
  includeKeywords: string[];
  /** Keywords that disqualify a post when present. */
  excludeKeywords: string[];
  /** When true, only analyses marked relevant qualify. */
  relevantOnly: boolean;
};

/** Plan produced from a natural-language search goal before hitting a source. */
export type SearchPlan = {
  /** One-sentence interpretation of the goal shown to the user. */
  summary: string;
  /** Short phrases sent to the source connector. */
  queries: string[];
  criteria: SearchPlanCriteria;
  source: "ai" | "rules";
};

export function isPlanCriteriaActive(criteria: SearchPlanCriteria): boolean {
  return (
    criteria.intents.length > 0 ||
    criteria.includeKeywords.length > 0 ||
    criteria.excludeKeywords.length > 0 ||
    criteria.relevantOnly
  );
}

export type User = {
  id: string;
  email: string;
  fullName: string;
  createdAt: string;
  updatedAt: string;
};

export type ConnectionStatus = "connected" | "expired" | "disconnected";

export type ConnectedAccount = {
  id: string;
  userId: string;
  provider: "threads";
  providerUserId: string;
  username: string;
  accessTokenEncrypted: string;
  tokenExpiresAt: string | null;
  connectionStatus: ConnectionStatus;
  createdAt: string;
  updatedAt: string;
};

/**
 * Owner-only Threads session cookie used for home-feed scraping. The cookie is
 * always stored encrypted and never returned through APIs or UI.
 */
export type ThreadsHomeFeedCookie = {
  userId: string;
  cookieEncrypted: string;
  createdAt: string;
  updatedAt: string;
};

export type SearchParameters = {
  keywords?: string[];
  /** Natural-language goal the user typed; when set, the plan drove the search. */
  goal?: string;
  /** Goal-to-search plan generated before querying the source. */
  plan?: SearchPlan;
  /** Owner-only Threads Communities included in combined live search. */
  communityIds?: ThreadsCommunityId[];
  limit?: number;
  analyze?: boolean;
  /** Post language filter; omitted means all languages. */
  language?: SearchPostLanguage;
  /** True when the search was created by the scheduled automation. */
  schedule?: boolean;
  dateFrom?: string;
  dateTo?: string;
  category?: LeadCategory;
  analysisStatus?: AnalysisStatusFilter;
  /** Opaque connector cursor used to request the next page of results. */
  cursor?: string;
  /** Cursor for the next page when the source reported more results. */
  nextCursor?: string | null;
};

/** Optional post-language filter for search and goal planning. */
export const SEARCH_POST_LANGUAGES = ["all", "id", "en"] as const;
export type SearchPostLanguage = (typeof SEARCH_POST_LANGUAGES)[number];

export function isSearchPostLanguage(
  value: unknown,
): value is SearchPostLanguage {
  return (
    typeof value === "string" &&
    (SEARCH_POST_LANGUAGES as readonly string[]).includes(value)
  );
}

export const SEARCH_POST_LANGUAGE_LABELS: Record<SearchPostLanguage, string> = {
  all: "All languages",
  id: "Indonesian",
  en: "English",
};

export type SearchHistoryRecord = {
  id: string;
  userId: string;
  dataSource: DataSource;
  keyword: string;
  parameters: SearchParameters;
  status: SearchStatus;
  resultCount: number;
  errorMessage: string | null;
  /** Safe machine-readable error category; never raw provider details. */
  errorCode?: string | null;
  completedAt?: string | null;
  createdAt: string;
};

export type PostRecord = {
  id: string;
  userId: string;
  source: DataSource;
  externalPostId: string;
  /** Null when the source did not provide an author handle. Never fabricated. */
  authorIdentifier: string | null;
  content: string;
  permalink: string | null;
  /** Null when the source did not provide a timestamp. Never fabricated. */
  publishedAt: string | null;
  retrievedAt?: string | null;
  /** Threads Community where an owner-only community search found the post. */
  communityId?: ThreadsCommunityId | null;
  /** When the post first appeared in a stored search result; null if never. */
  seenInSearchAt?: string | null;
  createdAt: string;
};

export type LeadAnalysisRecord = {
  id: string;
  postId: string;
  userId: string;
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
  modelName?: string | null;
  promptVersion?: string | null;
  /** LLM verdict on whether the post's actual meaning matches the saved goal. */
  goalMatch?: boolean | null;
  /** Short rationale for the semantic goal verdict. */
  goalMatchReason?: string | null;
  /** Canonical saved goal text the verdict was made against. */
  goalText?: string | null;
  /** Universal author intent; null/undefined on analyses created before v2.4. */
  postIntent?: PostIntent | null;
  /** Short topic tags extracted from the post. */
  topics?: string[];
  feedback: AnalysisFeedback | null;
  /** When feedback was last set or changed; used to gate learning runs. */
  feedbackUpdatedAt?: string | null;
  createdAt: string;
};

export type LeadRecord = {
  id: string;
  userId: string;
  postId: string;
  analysisId: string;
  status: LeadStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
};

export type ReplySuggestionRecord = {
  id: string;
  leadId: string;
  userId: string;
  generatedContent: string;
  modelProvider: string;
  /** When the draft was published to Threads through the Meta API. */
  sentAt: string | null;
  /** Threads reply ID returned by the Meta API after publishing. */
  remoteReplyId: string | null;
  /** Whether the reply was sent by hand, scheduled automation, or a manual run. */
  sendSource: ReplySendSource;
  createdAt: string;
  updatedAt: string;
};

/** One auto-sent post shown as an insight on the Automation page. */
export type AutomationSentReply = {
  replyId: string;
  leadId: string;
  leadStatus: LeadStatus;
  sendSource: ReplySendSource;
  sentAt: string;
  remoteReplyId: string | null;
  replyContent: string;
  post: PostRecord;
  analysis: LeadAnalysisRecord;
};

/**
 * Whether a stored post can be replied to through the Meta Threads API.
 * Meta Threads API posts need a numeric Graph API media ID; ckclepel and
 * home-feed web posts may carry a web `pk` or shortcode instead and resolve
 * their media ID from a public permalink (validated separately). Demo and
 * manual imports must be replied to by hand.
 */
export function isThreadsReplyTarget(post: {
  source: DataSource;
  externalPostId: string;
}): boolean {
  if (post.source === "demo" || post.source === "manual") return false;
  if (
    post.source === "ckelepel_threads" ||
    post.source === "threads_home_feed"
  ) {
    return post.externalPostId.trim().length > 0;
  }
  return /^\d+$/.test(post.externalPostId);
}

export type LeadListItem = LeadRecord & {
  post: PostRecord;
  analysis: LeadAnalysisRecord;
};

export type LeadDetail = LeadListItem & {
  replies: ReplySuggestionRecord[];
};

/**
 * Local business discovery leads come from Google Places and live in their own
 * table. They never enter Threads post/reply automation because they have no
 * Threads post to reply to. Contacted local leads appear in a separate group on
 * the Leads page, apart from Threads leads.
 */
export const LOCAL_WEBSITE_STATUSES = [
  "NO_WEBSITE",
  "SOCIAL_ONLY",
  "HAS_WEBSITE",
] as const;
export type LocalWebsiteStatus = (typeof LOCAL_WEBSITE_STATUSES)[number];

export function isLocalWebsiteStatus(
  value: unknown,
): value is LocalWebsiteStatus {
  return (
    typeof value === "string" &&
    (LOCAL_WEBSITE_STATUSES as readonly string[]).includes(value)
  );
}

export const LOCAL_WEBSITE_STATUS_LABELS: Record<LocalWebsiteStatus, string> =
  {
    NO_WEBSITE: "No website",
    SOCIAL_ONLY: "Social media only",
    HAS_WEBSITE: "Has website",
  };

export const LOCAL_WEBSITE_FILTERS = [
  "all",
  "no_website",
  "no_real_website",
  "has_website",
] as const;
export type LocalWebsiteFilter = (typeof LOCAL_WEBSITE_FILTERS)[number];

export function isLocalWebsiteFilter(
  value: unknown,
): value is LocalWebsiteFilter {
  return (
    typeof value === "string" &&
    (LOCAL_WEBSITE_FILTERS as readonly string[]).includes(value)
  );
}

export const LOCAL_WEBSITE_FILTER_LABELS: Record<LocalWebsiteFilter, string> = {
  all: "Any website status",
  no_website: "No website",
  no_real_website: "No website or social only",
  has_website: "Has website",
};

export const LOCAL_LEAD_CONFIDENCES = ["high", "medium", "low"] as const;
export type LocalLeadConfidence = (typeof LOCAL_LEAD_CONFIDENCES)[number];

export function isLocalLeadConfidence(
  value: unknown,
): value is LocalLeadConfidence {
  return (
    typeof value === "string" &&
    (LOCAL_LEAD_CONFIDENCES as readonly string[]).includes(value)
  );
}

export const LOCAL_LEAD_CONFIDENCE_LABELS: Record<LocalLeadConfidence, string> =
  {
    high: "High confidence",
    medium: "Medium confidence",
    low: "Low confidence",
  };

export type LocalLeadSource = "google_places";

export const LOCAL_LEAD_SOURCE_LABELS: Record<LocalLeadSource, string> = {
  google_places: "Google Places",
};

/** Geographic viewport used to auto-load local leads around the map. */
export type LocalLeadViewport = {
  north: number;
  south: number;
  east: number;
  west: number;
};

/** Provider-derived business fields persisted for one Google Place. */
export type LocalLeadUpsertInput = {
  placeId: string;
  name: string;
  category: string | null;
  address: string | null;
  phone: string | null;
  websiteUrl: string | null;
  websiteStatus: LocalWebsiteStatus;
  googleMapsUrl: string | null;
  latitude: number | null;
  longitude: number | null;
  rating: number | null;
  reviewCount: number | null;
  businessStatus: string | null;
  source: LocalLeadSource;
  confidence: LocalLeadConfidence;
};

export type LocalBusinessLeadRecord = LocalLeadUpsertInput & {
  id: string;
  userId: string;
  contacted: boolean;
  contactedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** One Google Places map request, cached so revisiting the same area is free. */
export type LocalLeadSearchAreaInput = {
  query: string;
  websiteFilter: LocalWebsiteFilter;
  requirePhone: boolean;
  bounds: LocalLeadViewport;
};

export type LocalLeadSearchAreaRecord = LocalLeadSearchAreaInput & {
  id: string;
  userId: string;
  fetchedAt: string;
};

export type SearchResultItem = {
  post: PostRecord;
  analysis: LeadAnalysisRecord | null;
  /** Safe per-post AI error message when analysis failed or was skipped. */
  analysisError?: string | null;
  /** Safe machine-readable AI error category for a failed analysis. */
  analysisErrorCode?: string | null;
  /** Queue state for AI analysis of this post in the owning search. */
  analysisStatus?: AnalysisStatus;
  /** Number of worker attempts made to analyze this post for the search. */
  analysisAttempts?: number;
  /** True when the post was queued past the initial AI priority cap. */
  analysisDeferred?: boolean;
  /** Lease expiry for a running analysis; expired leases can be reclaimed. */
  analysisLeaseExpiresAt?: string | null;
  leadId: string | null;
};

export type SearchAnalysisMetrics = {
  total: number;
  completed: number;
  failed: number;
  pending: number;
  running: number;
  skipped: number;
  attempts: number;
  /** Posts whose last failure was an AI provider 429 rate limit. */
  rateLimited: number;
  /** Posts whose stored analysis came from the local heuristic analyzer. */
  heuristic: number;
};

function publishedAtTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * Newest `publishedAt` first. Missing or invalid timestamps go last, and
 * equal timestamps keep their original order so queue and history stay stable.
 */
export function sortByPublishedAtDesc<T>(
  items: readonly T[],
  getPublishedAt: (item: T) => string | null | undefined,
): T[] {
  return items
    .map((item, index) => ({
      item,
      index,
      time: publishedAtTime(getPublishedAt(item)),
    }))
    .sort((a, b) => {
      if (a.time !== null && b.time !== null) {
        if (a.time !== b.time) return b.time - a.time;
      } else if (a.time !== null) {
        return -1;
      } else if (b.time !== null) {
        return 1;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.item);
}

export function summarizeSearchAnalysis(
  items: SearchResultItem[],
): SearchAnalysisMetrics {
  const metrics: SearchAnalysisMetrics = {
    total: items.length,
    completed: 0,
    failed: 0,
    pending: 0,
    running: 0,
    skipped: 0,
    attempts: 0,
    rateLimited: 0,
    heuristic: 0,
  };
  for (const item of items) {
    const status: AnalysisStatus =
      item.analysisStatus ??
      (item.analysis ? "completed" : item.analysisError ? "failed" : "pending");
    metrics[status] += 1;
    metrics.attempts += item.analysisAttempts ?? 0;
    if (item.analysisErrorCode === "AI_RATE_LIMIT") metrics.rateLimited += 1;
    if (item.analysis?.modelProvider === "demo-heuristic") {
      metrics.heuristic += 1;
    }
  }
  return metrics;
}

export function filterSearchResultsByCategories(
  items: SearchResultItem[],
  categories: readonly LeadCategory[],
): SearchResultItem[] {
  if (categories.length === 0) return items;
  const selected = new Set(categories);
  return items.filter(
    (item) =>
      item.analysis !== null && selected.has(item.analysis.classification),
  );
}

export function countSearchResultCategories(
  items: SearchResultItem[],
): Array<{ category: LeadCategory; count: number }> {
  const counts = new Map<LeadCategory, number>();
  for (const item of items) {
    if (!item.analysis) continue;
    const category = item.analysis.classification;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return LEAD_CATEGORIES.filter((category) => counts.has(category)).map(
    (category) => ({ category, count: counts.get(category) ?? 0 }),
  );
}

export type LeadFilters = {
  status?: LeadStatus;
  priority?: Priority;
  category?: LeadCategory;
  source?: DataSource;
  query?: string;
};

/**
 * Internal lead-priority score. Weights and thresholds are documented in
 * README.md ("Lead scoring") and must be treated as an estimate, not a
 * conversion probability. They were chosen for the MVP and still need
 * calibration against a manually reviewed evaluation set.
 */
export const LEAD_SCORE_WEIGHTS = {
  intent: 0.35,
  relevance: 0.3,
  specificity: 0.2,
  opportunity: 0.15,
} as const;

export const PRIORITY_THRESHOLDS = {
  high: 75,
  medium: 50,
} as const;

/**
 * Scheduled auto-send only publishes replies for High priority leads at or above
 * this lead score. Lower-scoring leads are still saved for manual review.
 */
export const AUTO_REPLY_MIN_SCORE = PRIORITY_THRESHOLDS.high;

/** Weighted score formula shared by the Groq and demo analyzers. */
export function computeLeadScore(scores: {
  intentScore: number;
  relevanceScore: number;
  specificityScore: number;
  opportunityScore: number;
}): number {
  const weighted =
    scores.intentScore * LEAD_SCORE_WEIGHTS.intent +
    scores.relevanceScore * LEAD_SCORE_WEIGHTS.relevance +
    scores.specificityScore * LEAD_SCORE_WEIGHTS.specificity +
    scores.opportunityScore * LEAD_SCORE_WEIGHTS.opportunity;
  return Math.max(0, Math.min(100, Math.round(weighted)));
}

export function priorityFromScore(score: number): Priority {
  if (score >= PRIORITY_THRESHOLDS.high) return "High";
  if (score >= PRIORITY_THRESHOLDS.medium) return "Medium";
  return "Low";
}

export type FilterableItem = {
  post: PostRecord;
  analysis: LeadAnalysisRecord;
  status?: LeadStatus;
  notes?: string;
};

/** Shared filtering for the leads page (and reusable for any joined lead list). */
export function applyLeadFilters<T extends FilterableItem>(
  items: T[],
  filters: LeadFilters,
): T[] {
  const query = filters.query?.trim().toLowerCase();
  return items.filter((item) => {
    if (filters.status && item.status !== filters.status) return false;
    if (filters.priority && item.analysis.priority !== filters.priority) {
      return false;
    }
    if (filters.category && item.analysis.classification !== filters.category) {
      return false;
    }
    if (filters.source && item.post.source !== filters.source) return false;
    if (query) {
      const haystack = [
        item.post.content,
        item.post.authorIdentifier ?? "",
        item.notes ?? "",
        item.analysis.classification,
        item.analysis.intent,
        item.analysis.explanation,
        (item.analysis.requirements ?? []).join(" "),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

/** Safe metadata stored with automation events, alerts, and jobs. */
export type AutomationMetadata = Record<
  string,
  string | number | boolean | null
>;

export const AUTOMATION_EVENT_LEVELS = ["info", "warning", "error"] as const;
export type AutomationEventLevel = (typeof AUTOMATION_EVENT_LEVELS)[number];

export function isAutomationEventLevel(
  value: unknown,
): value is AutomationEventLevel {
  return (
    typeof value === "string" &&
    (AUTOMATION_EVENT_LEVELS as readonly string[]).includes(value)
  );
}

/** One persisted, secret-free automation observation. */
export type AutomationEventRecord = {
  id: string;
  userId: string;
  kind: string;
  level: AutomationEventLevel;
  message: string;
  metadata: AutomationMetadata;
  createdAt: string;
};

export type AutomationAlertSeverity = "warning" | "error";

export function isAutomationAlertSeverity(
  value: unknown,
): value is AutomationAlertSeverity {
  return value === "warning" || value === "error";
}

/** A deduplicated alert that stays open until resolved or auto-cleared. */
export type AutomationAlertRecord = {
  id: string;
  userId: string;
  alertKey: string;
  severity: AutomationAlertSeverity;
  title: string;
  message: string;
  metadata: AutomationMetadata;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export const AUTOMATION_JOB_TYPES = [
  "discovery",
  "analysis",
  "reply",
] as const;
export type AutomationJobType = (typeof AUTOMATION_JOB_TYPES)[number];

export function isAutomationJobType(value: unknown): value is AutomationJobType {
  return (
    typeof value === "string" &&
    (AUTOMATION_JOB_TYPES as readonly string[]).includes(value)
  );
}

export const AUTOMATION_JOB_STATUSES = [
  "pending",
  "running",
  "completed",
  "dead_letter",
] as const;
export type AutomationJobStatus = (typeof AUTOMATION_JOB_STATUSES)[number];

export function isAutomationJobStatus(
  value: unknown,
): value is AutomationJobStatus {
  return (
    typeof value === "string" &&
    (AUTOMATION_JOB_STATUSES as readonly string[]).includes(value)
  );
}

/** Durable unit of automation work with bounded retries and dead-lettering. */
export type AutomationJobRecord = {
  id: string;
  userId: string;
  type: AutomationJobType;
  dedupeKey: string;
  status: AutomationJobStatus;
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  leaseExpiresAt: string | null;
  lastError: string | null;
  payload: AutomationMetadata;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
};

/** Atomic per-post reply lock with a recoverable lease. */
export type AutomationReplyClaim = {
  userId: string;
  postId: string;
  leadId: string;
  historyId: string;
  status: "claimed" | "sent";
  claimedAt: string;
  leaseExpiresAt: string | null;
  replyId: string | null;
  updatedAt: string;
};

export const REPLY_REJECTION_REASONS = [
  "off_topic",
  "too_generic",
  "too_salesy",
  "wrong_language",
  "wrong_details",
  "other",
] as const;
export type ReplyRejectionReason = (typeof REPLY_REJECTION_REASONS)[number];

export const REPLY_REJECTION_REASON_LABELS: Record<
  ReplyRejectionReason,
  string
> = {
  off_topic: "Off topic / not relevant",
  too_generic: "Too generic",
  too_salesy: "Too salesy or pushy",
  wrong_language: "Wrong language",
  wrong_details: "Incorrect details about the post",
  other: "Other",
};

export function isReplyRejectionReason(
  value: unknown,
): value is ReplyRejectionReason {
  return (
    typeof value === "string" &&
    (REPLY_REJECTION_REASONS as readonly string[]).includes(value)
  );
}

export const REPLY_OUTCOME_EVALUATIONS = ["pending", "good", "bad"] as const;
export type ReplyOutcomeEvaluation =
  (typeof REPLY_OUTCOME_EVALUATIONS)[number];

export function isReplyOutcomeEvaluation(
  value: unknown,
): value is ReplyOutcomeEvaluation {
  return (
    typeof value === "string" &&
    (REPLY_OUTCOME_EVALUATIONS as readonly string[]).includes(value)
  );
}

/**
 * Real-world quality record for a sent reply. Human evaluation and rejection
 * reasons are stored without exposing the reply text or account secrets.
 */
export type ReplyOutcomeRecord = {
  id: string;
  userId: string;
  replyId: string;
  leadId: string;
  sentAt: string | null;
  evaluation: ReplyOutcomeEvaluation;
  rejectionReason: ReplyRejectionReason | null;
  rejectionNotes: string | null;
  modelProvider: string;
  promptVersion: string | null;
  leadScore: number | null;
  leadCategory: LeadCategory | null;
  createdAt: string;
  updatedAt: string;
};
