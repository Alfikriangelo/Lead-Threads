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

export const DATA_SOURCES = [
  "demo",
  "threads",
  "ckelepel_threads",
  "manual",
] as const;
export type DataSource = (typeof DATA_SOURCES)[number];

export const SEARCH_SOURCES = ["demo", "threads", "ckelepel_threads"] as const;
export type SearchSource = (typeof SEARCH_SOURCES)[number];

export const DATA_SOURCE_LABELS: Record<DataSource, string> = {
  demo: "Sample data",
  threads: "Threads",
  ckelepel_threads: "Threads (ckelepel)",
  manual: "Manual import",
};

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
  return typeof value === "string" && (DATA_SOURCES as readonly string[]).includes(value);
}

export function isSearchSource(value: unknown): value is SearchSource {
  return typeof value === "string" && (SEARCH_SOURCES as readonly string[]).includes(value);
}

export const SEARCH_STATUSES = [
  "completed",
  "partial",
  "empty",
  "failed",
  "rate_limited",
] as const;
export type SearchStatus = (typeof SEARCH_STATUSES)[number];

export const SEARCH_STATUS_LABELS: Record<SearchStatus, string> = {
  completed: "Completed",
  partial: "Partial results",
  empty: "No results",
  failed: "Failed",
  rate_limited: "Rate limited",
};

export type AnalysisFeedback = "relevant" | "irrelevant";

export type AnalysisStatusFilter = "all" | "relevant" | "not_relevant";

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

export type SearchParameters = {
  keywords?: string[];
  limit?: number;
  analyze?: boolean;
  dateFrom?: string;
  dateTo?: string;
  category?: LeadCategory;
  analysisStatus?: AnalysisStatusFilter;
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
  feedback: AnalysisFeedback | null;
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
  createdAt: string;
  updatedAt: string;
};

export type LeadListItem = LeadRecord & {
  post: PostRecord;
  analysis: LeadAnalysisRecord;
};

export type LeadDetail = LeadListItem & {
  replies: ReplySuggestionRecord[];
};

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
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}
