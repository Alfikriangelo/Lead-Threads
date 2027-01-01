/** Shared types for Tech Content Automation and AI Content Intelligence (PRD v1.0). */

export type ContentPostStatus =
  | "generating"
  | "draft"
  | "needs_review"
  | "approved"
  | "scheduled"
  | "publishing"
  | "published"
  | "failed"
  | "skipped"
  | "deleted"
  | "archived";

export type ContentSchedule = {
  userId: string;
  enabled: boolean;
  autoPublish: boolean;
  region: string;
  language: "en" | "id" | string;
  topicFocus: string;
  tone: string;
  writingStyle: string;
  technicalDepth: string;
  maxCharacters: number;
  autoRevision: boolean;
  maxRevision: number;
  duplicateDetection: boolean;
  humanApproval: boolean;
  primaryAudience: string;
  secondaryAudience: string;
  writingPersonality: string;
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
  modelName: string;
  promptVersion: string;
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
  topicCategory: string;
  audience: string;
  contentAngle: string;
  angleType: string;
  objective: string;
  keyMessage: string;
  painPoint: string;
  contentBrief: string;
  briefId: string | null;
  generationId: string | null;
  hook: string;
  hookType: string;
  hooksJson: string;
  qualityScore: number | null;
  qualityTier: string;
  revisionCount: number;
  duplicateInfo: string;
  isPublishable: boolean;
  imageUrl: string | null;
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

export type HookOption = {
  hookType: string;
  text: string;
};

export type TopicAnalysis = {
  topic: string;
  category: string;
  context: string;
  targetAudience: string[];
  painPoints: string[];
  contentOpportunities: string[];
};

export type ContentAngle = {
  angleType: string;
  angle: string;
  rationale: string;
};

export type ContentBrief = {
  topic: string;
  category: string;
  audience: string;
  pillar: string;
  format: string;
  angle: string;
  angleType: string;
  painPoint: string;
  objective: string;
  keyMessage: string;
  tone: string;
  technicalDepth: string;
  cta: string;
  maxCharacters: number;
};

export type ReviewMetrics = {
  coherence: number;
  relevance: number;
  naturalness: number;
  readability: number;
  originality: number;
  accuracy: number;
};

export type ReviewIssue = {
  issueType: string;
  metric: string;
  reason: string;
  recommendation: string;
};

export type ContentReview = {
  id: string;
  contentPostId: string | null;
  reviewRound: number;
  coherenceScore: number;
  relevanceScore: number;
  naturalnessScore: number;
  readabilityScore: number;
  originalityScore: number;
  accuracyScore: number;
  qualityScore: number;
  qualityTier: string;
  isPublishable: boolean;
  summary: string;
  issues: ReviewIssue[];
  modelProvider: string;
  modelName: string;
  createdAt: string;
};

export type DuplicateMatch = {
  postId: string;
  topic: string;
  similarity: number;
  method: string;
  reason: string;
  excerpt: string;
};

export type ContentPostView = ContentPost & {
  insights: ContentPostInsight[];
  latestInsight: ContentPostInsight | null;
  brief?: ContentBrief | null;
  reviews?: ContentReview[];
  duplicateMatches?: DuplicateMatch[];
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
  approvedPosts: number;
  needsReviewPosts: number;
  averageQualityScore: number;
  generationSuccessRate: number;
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

export type ContentInsightHighlight = {
  kind: string;
  label: string;
  key: string;
  sampleSize: number;
  averageViews: number;
  note: string;
};

export type ContentInsightGroup = {
  kind: string;
  key: string | number;
  posts: number;
  totalViews: number;
  totalEngagement: number;
  averageViews: number;
  averageEngagement: number;
};

export type ContentInsights = {
  available: boolean;
  sampleSize: number;
  note: string;
  highlights: ContentInsightHighlight[];
  lowPerformingPillars: ContentInsightGroup[];
  byPillar: ContentInsightGroup[];
  byFormat: ContentInsightGroup[];
  byHook: ContentInsightGroup[];
  byTopic: ContentInsightGroup[];
  byHour: ContentInsightGroup[];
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
  insights?: ContentInsights;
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
  tone: string;
  writingStyle: string;
  technicalDepth: string;
  maxCharacters: number;
  autoRevision: boolean;
  maxRevision: number;
  duplicateDetection: boolean;
  humanApproval: boolean;
  primaryAudience: string;
  secondaryAudience: string;
  writingPersonality: string;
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
  { value: "practical_tips", label: "Practical tips" },
  { value: "educational", label: "Educational" },
  { value: "problem_solution", label: "Problem & solution" },
  { value: "tech_insights", label: "Tech insights" },
  { value: "opinion", label: "Opinion" },
  { value: "storytelling", label: "Storytelling" },
  { value: "discussion", label: "Discussion" },
  { value: "project_showcase", label: "Project showcase" },
  { value: "tips", label: "Tips" },
  { value: "explainer", label: "Explainer" },
  { value: "tools_workflow", label: "Tools & workflow" },
  { value: "light_opinion", label: "Light opinion" },
  { value: "tech_update", label: "Tech update" },
];

export const CONTENT_FORMATS: { value: string; label: string }[] = [
  { value: "short_insight", label: "Short insight" },
  { value: "mini_tutorial", label: "Mini tutorial" },
  { value: "problem_solution", label: "Problem & solution" },
  { value: "personal_observation", label: "Personal observation" },
  { value: "comparison", label: "Comparison" },
  { value: "listicle", label: "Listicle" },
  { value: "question_discussion", label: "Question discussion" },
  { value: "story_based", label: "Story-based" },
  { value: "lessons_learned", label: "Lessons learned" },
  { value: "short_list", label: "Short list" },
  { value: "how_to", label: "How-to" },
  { value: "one_liner", label: "One-liner" },
  { value: "myth_vs_fact", label: "Myth vs fact" },
  { value: "question", label: "Question" },
];

export const CONTENT_STATUS_LABELS: Record<ContentPostStatus, string> = {
  generating: "Generating",
  draft: "Draft",
  needs_review: "Needs review",
  approved: "Approved",
  scheduled: "Scheduled",
  publishing: "Publishing",
  published: "Published",
  failed: "Failed",
  skipped: "Skipped",
  deleted: "Deleted",
  archived: "Archived",
};

export const CONTENT_REGION_OPTIONS = [
  { value: "US", label: "United States (Trends API)" },
  { value: "BR", label: "Brazil (Trends API)" },
  { value: "JP", label: "Japan (Trends API)" },
  { value: "TW", label: "Taiwan (Trends API)" },
  { value: "VN", label: "Vietnam (Trends API)" },
  { value: "ID", label: "Indonesia (curated tech topics)" },
];

export const CONTENT_TONE_OPTIONS = [
  { value: "casual", label: "Casual" },
  { value: "professional", label: "Professional" },
  { value: "friendly", label: "Friendly" },
  { value: "educational", label: "Educational" },
  { value: "witty", label: "Witty" },
];

export const CONTENT_STYLE_OPTIONS = [
  { value: "conversational", label: "Conversational" },
  { value: "storytelling", label: "Storytelling" },
  { value: "analytical", label: "Analytical" },
  { value: "direct", label: "Direct" },
  { value: "informative", label: "Informative" },
];

export const CONTENT_DEPTH_OPTIONS = [
  { value: "beginner", label: "Beginner" },
  { value: "intermediate", label: "Intermediate" },
  { value: "advanced", label: "Advanced" },
];

export const ANGLE_TYPE_LABELS: Record<string, string> = {
  problem: "Problem",
  opinion: "Opinion",
  educational: "Educational",
  experience: "Experience",
  comparison: "Comparison",
  observation: "Observation",
  contrarian: "Contrarian",
};

export const HOOK_TYPE_LABELS: Record<string, string> = {
  question: "Question",
  problem: "Problem",
  observation: "Observation",
  contrarian: "Contrarian",
  curiosity: "Curiosity",
  experience: "Experience",
  direct_statement: "Direct statement",
};

export const QUALITY_TIER_LABELS: Record<string, string> = {
  excellent: "Excellent",
  good: "Good",
  needs_improvement: "Needs improvement",
  poor: "Poor",
};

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

export function qualityIndicator(
  score: number | null | undefined,
  tier?: string,
): { tone: "green" | "blue" | "yellow" | "red"; label: string; badgeClass: string } {
  const value = typeof score === "number" && Number.isFinite(score) ? score : null;
  const normalizedTier =
    tier ||
    (value === null
      ? ""
      : value >= 90
        ? "excellent"
        : value >= 80
          ? "good"
          : value >= 70
            ? "needs_improvement"
            : "poor");
  const label = QUALITY_TIER_LABELS[normalizedTier] ?? "Not scored";
  if (normalizedTier === "excellent") {
    return {
      tone: "green",
      label,
      badgeClass: "border-[#bfe3d2] bg-positive-soft text-positive",
    };
  }
  if (normalizedTier === "good") {
    return {
      tone: "blue",
      label,
      badgeClass: "border-accent-line bg-accent-soft text-accent-dark",
    };
  }
  if (normalizedTier === "needs_improvement") {
    return {
      tone: "yellow",
      label,
      badgeClass: "border-[#f3e3b5] bg-warning-soft text-warning",
    };
  }
  if (normalizedTier === "poor") {
    return {
      tone: "red",
      label,
      badgeClass: "border-[#f2c6c1] bg-danger-soft text-danger",
    };
  }
  return {
    tone: "yellow",
    label,
    badgeClass: "border-line bg-paper text-muted",
  };
}
