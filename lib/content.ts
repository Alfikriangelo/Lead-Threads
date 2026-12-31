/** Shared types for Tech Content Automation (Rust engine `/api/content/*`). */

export type ContentPostStatus =
  | "draft"
  | "approved"
  | "publishing"
  | "published"
  | "failed"
  | "skipped"
  | "deleted";

export type ContentSchedule = {
  userId: string;
  enabled: boolean;
  autoPublish: boolean;
  region: string;
  language: "en" | "id" | string;
  topicFocus: string;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastRunError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ContentPost = {
  id: string;
  userId: string;
  slotKey: string;
  scheduledFor: string;
  wibDate: string;
  wibHour: number;
  pillar: string;
  format: string;
  topic: string;
  content: string;
  rationale: string;
  modelProvider: string;
  sourceTrendId: string | null;
  sourceTrendTitle: string | null;
  status: ContentPostStatus;
  attempts: number;
  remotePostId: string | null;
  permalink: string | null;
  publishedAt: string | null;
  errorMessage: string | null;
  deleteError: string | null;
  deletedAt: string | null;
  publishClaimedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ContentPostInsight = {
  id: string;
  userId: string;
  contentPostId: string;
  remotePostId: string;
  stage: string;
  views: number;
  likes: number;
  replies: number;
  reposts: number;
  quotes: number;
  shares: number;
  engagement: number;
  fetchedAt: string | null;
  attempts: number;
  nextAttemptAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ContentPostView = ContentPost & {
  insights: ContentPostInsight[];
  latestInsight: ContentPostInsight | null;
};

export type ContentTrend = {
  id: string;
  userId: string;
  region: string;
  title: string;
  description: string;
  trendId: string | null;
  source: string;
  rank: number;
  fetchedAt: string;
  expiresAt: string | null;
  createdAt: string;
};

export type HourStat = {
  hour: number;
  posts: number;
  averageViews: number;
  averageEngagement: number;
  smoothedScore: number;
};

export type SlotSelection = {
  hours: number[];
  source: "default" | "learned" | string;
  confidence: "default" | "learning" | "learned" | string;
  sampleSize: number;
  distinctHours: number;
  minimumSamples: number;
  explanation: string;
  hourStats: HourStat[];
};

export type ContentGroupMetric = {
  key: string;
  posts: number;
  views: number;
  engagement: number;
  averageViews: number;
};

export type BestContentPost = {
  id: string;
  topic: string;
  excerpt: string;
  pillar: string;
  format: string;
  wibHour: number;
  views: number;
  engagement: number;
};

export type ContentPerformanceSummary = {
  totalPosts: number;
  publishedPosts: number;
  draftPosts: number;
  scheduledPosts: number;
  failedPosts: number;
  deletedPosts: number;
  insightsCollected: number;
  totalViews: number;
  totalEngagement: number;
  averageViews: number;
  averageEngagement: number;
  bestPost: BestContentPost | null;
  byPillar: ContentGroupMetric[];
  byFormat: ContentGroupMetric[];
  byHour: HourStat[];
};

export type TrendSnapshot = {
  region: string;
  source: "meta" | "fallback" | string;
  fetchedAt: string;
  reason: string | null;
  items: ContentTrend[];
};

export type ContentDashboard = {
  settings: ContentSchedule;
  slotSelection: SlotSelection;
  defaultSlotHours: number[];
  supportedRegions: string[];
  performance: ContentPerformanceSummary;
  posts: ContentPostView[];
  trends: TrendSnapshot;
  connectionStatus: string;
  wibTimezone: string;
  maxChars: number;
};

export type ContentSettingsPayload = {
  settings: ContentSchedule;
  slotSelection: SlotSelection;
  defaultSlotHours: number[];
  supportedRegions: string[];
  connectionStatus: string;
  wibTimezone: string;
  maxChars: number;
};

export type ContentSettingsInput = {
  enabled: boolean;
  autoPublish: boolean;
  region: string;
  language: "en" | "id";
  topicFocus: string;
};

export type ContentTickSummary = {
  schedulesEnabled: number;
  usersProcessed: number;
  postsGenerated: number;
  postsPublished: number;
  postsSkipped: number;
  insightsCollected: number;
  errors: string[];
};

export const CONTENT_PILLARS: { value: string; label: string }[] = [
  { value: "tips", label: "Tips" },
  { value: "explainer", label: "Explainer" },
  { value: "tools_workflow", label: "Tools & workflow" },
  { value: "light_opinion", label: "Light opinion" },
  { value: "tech_update", label: "Tech update" },
];

export const CONTENT_FORMATS: { value: string; label: string }[] = [
  { value: "short_list", label: "Short list" },
  { value: "how_to", label: "How-to" },
  { value: "one_liner", label: "One-liner" },
  { value: "myth_vs_fact", label: "Myth vs fact" },
  { value: "question", label: "Question" },
];

export const CONTENT_STATUS_LABELS: Record<ContentPostStatus, string> = {
  draft: "Draft",
  approved: "Approved",
  publishing: "Publishing",
  published: "Published",
  failed: "Failed",
  skipped: "Skipped",
  deleted: "Deleted",
};

export const CONTENT_REGION_OPTIONS = [
  { value: "US", label: "United States (Trends API)" },
  { value: "BR", label: "Brazil (Trends API)" },
  { value: "JP", label: "Japan (Trends API)" },
  { value: "TW", label: "Taiwan (Trends API)" },
  { value: "VN", label: "Vietnam (Trends API)" },
  { value: "ID", label: "Indonesia (curated tech topics)" },
];

export function pillarLabel(value: string): string {
  return CONTENT_PILLARS.find((item) => item.value === value)?.label ?? value;
}

export function formatLabel(value: string): string {
  return CONTENT_FORMATS.find((item) => item.value === value)?.label ?? value;
}

export function formatWibHour(hour: number): string {
  const normalized = ((Math.trunc(hour) % 24) + 24) % 24;
  return `${String(normalized).padStart(2, "0")}:00 WIB`;
}
