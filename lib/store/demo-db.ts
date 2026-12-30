import "server-only";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  isAnalysisStatus,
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
  isScheduleRunTrigger,
  isSearchPostLanguage,
  isSearchSource,
  normalizeThreadsCommunityIds,
  type AnalysisStatus,
  type AutomationAlertRecord,
  type AutomationEventRecord,
  type AutomationJobRecord,
  type AutomationReplyClaim,
  type ConnectedAccount,
  type LeadAnalysisRecord,
  type PostRecord,
  type LeadRecord,
  type LocalBusinessLeadRecord,
  type LocalLeadSearchAreaRecord,
  type ReplyOutcomeRecord,
  type ReplySuggestionRecord,
  type SearchHistoryRecord,
  type SearchSchedule,
  type SearchScheduleRun,
  type ThreadsHomeFeedCookie,
  type User,
  type UserLearningProfile,
} from "@/lib/domain";
import { getDemoDataFile } from "@/lib/env";
import { normalizeLearnedPreferences } from "@/lib/learning";
import { sanitizeAutomationMetadata, sanitizeAutomationText } from "@/lib/observability";

export type DemoUserRecord = User & { passwordHash: string };

export type DemoSessionRecord = {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
};

export type DemoSearchHistoryResultLink = {
  userId: string;
  searchId: string;
  postId: string;
  position: number;
  analysisStatus: AnalysisStatus;
  analysisErrorCode: string | null;
  analysisErrorMessage: string | null;
  analysisAttempts: number;
  analysisDeferred: boolean;
  leaseExpiresAt: string | null;
};

export type DemoDatabase = {
  version: 1;
  users: DemoUserRecord[];
  sessions: DemoSessionRecord[];
  connectedAccounts: ConnectedAccount[];
  threadsHomeFeedCookies: ThreadsHomeFeedCookie[];
  searchHistory: SearchHistoryRecord[];
  searchHistoryResults: DemoSearchHistoryResultLink[];
  posts: PostRecord[];
  analyses: LeadAnalysisRecord[];
  leads: LeadRecord[];
  replies: ReplySuggestionRecord[];
  learningProfiles: UserLearningProfile[];
  searchSchedules: SearchSchedule[];
  searchScheduleRuns: SearchScheduleRun[];
  localLeads: LocalBusinessLeadRecord[];
  localLeadSearchAreas: LocalLeadSearchAreaRecord[];
  automationEvents: AutomationEventRecord[];
  automationAlerts: AutomationAlertRecord[];
  automationReplyClaims: AutomationReplyClaim[];
  automationJobs: AutomationJobRecord[];
  replyOutcomes: ReplyOutcomeRecord[];
};

export function emptyDemoDatabase(): DemoDatabase {
  return {
    version: 1,
    users: [],
    sessions: [],
    connectedAccounts: [],
    threadsHomeFeedCookies: [],
    searchHistory: [],
    searchHistoryResults: [],
    posts: [],
    analyses: [],
    leads: [],
    replies: [],
    learningProfiles: [],
    searchSchedules: [],
    searchScheduleRuns: [],
    localLeads: [],
    localLeadSearchAreas: [],
    automationEvents: [],
    automationAlerts: [],
    automationReplyClaims: [],
    automationJobs: [],
    replyOutcomes: [],
  };
}

export function toPublicUser(record: DemoUserRecord): User {
  return {
    id: record.id,
    email: record.email,
    fullName: record.fullName,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function getDemoDbPath(): string {
  const configured = getDemoDataFile();
  if (configured) {
    return path.isAbsolute(configured)
      ? configured
      : path.resolve(/*turbopackIgnore: true*/ process.cwd(), configured);
  }
  return path.join(process.cwd(), ".data", "demo-db.json");
}

function normalizeDatabase(raw: unknown): DemoDatabase {
  const base = emptyDemoDatabase();
  if (!raw || typeof raw !== "object") return base;
  const value = raw as Partial<DemoDatabase>;
  const analyses = Array.isArray(value.analyses)
    ? (value.analyses as unknown[])
        .filter((item): item is LeadAnalysisRecord =>
          Boolean(item) && typeof item === "object",
        )
        .map((item) => ({
          ...item,
          postIntent: isPostIntent(item.postIntent) ? item.postIntent : null,
          topics: Array.isArray(item.topics)
            ? item.topics.filter(
                (topic): topic is string => typeof topic === "string",
              )
            : [],
          feedback:
            item.feedback === "relevant" || item.feedback === "irrelevant"
              ? item.feedback
              : null,
          feedbackUpdatedAt:
            typeof item.feedbackUpdatedAt === "string" &&
            item.feedbackUpdatedAt.length > 0
              ? item.feedbackUpdatedAt
              : null,
        }))
    : [];
  const rawLinks = Array.isArray(value.searchHistoryResults)
    ? value.searchHistoryResults
    : [];
  const searchHistoryResults: DemoSearchHistoryResultLink[] = rawLinks
    .filter(
      (item): item is DemoSearchHistoryResultLink =>
        Boolean(item) && typeof item === "object",
    )
    .map((item) => {
      const record = item as Partial<DemoSearchHistoryResultLink>;
      const userId = typeof record.userId === "string" ? record.userId : "";
      const searchId = typeof record.searchId === "string" ? record.searchId : "";
      const postId = typeof record.postId === "string" ? record.postId : "";
      const hasAnalysis = analyses.some(
        (analysis) =>
          analysis &&
          typeof analysis === "object" &&
          analysis.userId === userId &&
          analysis.postId === postId,
      );
      return {
        userId,
        searchId,
        postId,
        position:
          typeof record.position === "number" && Number.isFinite(record.position)
            ? record.position
            : 0,
        analysisStatus: isAnalysisStatus(record.analysisStatus)
          ? record.analysisStatus
          : hasAnalysis
            ? "completed"
            : "pending",
        analysisErrorCode:
          typeof record.analysisErrorCode === "string"
            ? record.analysisErrorCode
            : null,
        analysisErrorMessage:
          typeof record.analysisErrorMessage === "string"
            ? record.analysisErrorMessage
            : null,
        analysisAttempts:
          typeof record.analysisAttempts === "number" &&
          Number.isFinite(record.analysisAttempts)
            ? record.analysisAttempts
            : 0,
        analysisDeferred: record.analysisDeferred === true,
        leaseExpiresAt:
          typeof record.leaseExpiresAt === "string" &&
          record.leaseExpiresAt.length > 0
            ? record.leaseExpiresAt
            : null,
      };
    });
  const replies: ReplySuggestionRecord[] = Array.isArray(value.replies)
    ? (value.replies as unknown[])
        .filter(
          (item): item is ReplySuggestionRecord =>
            Boolean(item) && typeof item === "object",
        )
        .map((item) => ({
          ...item,
          sentAt:
            typeof item.sentAt === "string" && item.sentAt ? item.sentAt : null,
          remoteReplyId:
            typeof item.remoteReplyId === "string" && item.remoteReplyId
              ? item.remoteReplyId
              : null,
          sendSource: isReplySendSource(item.sendSource)
            ? item.sendSource
            : "manual",
        }))
    : [];
  const learningProfiles: UserLearningProfile[] = Array.isArray(
    value.learningProfiles,
  )
    ? (value.learningProfiles as unknown[])
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object",
        )
        .map((item) => ({
          userId: typeof item.userId === "string" ? item.userId : "",
          feedbackFingerprint:
            typeof item.feedbackFingerprint === "string"
              ? item.feedbackFingerprint
              : "",
          feedbackCount:
            typeof item.feedbackCount === "number" &&
            Number.isFinite(item.feedbackCount)
              ? Math.max(0, Math.floor(item.feedbackCount))
              : 0,
          relevantCount:
            typeof item.relevantCount === "number" &&
            Number.isFinite(item.relevantCount)
              ? Math.max(0, Math.floor(item.relevantCount))
              : 0,
          irrelevantCount:
            typeof item.irrelevantCount === "number" &&
            Number.isFinite(item.irrelevantCount)
              ? Math.max(0, Math.floor(item.irrelevantCount))
              : 0,
          lastLearnedAt:
            typeof item.lastLearnedAt === "string" ? item.lastLearnedAt : "",
          updatedAt: typeof item.updatedAt === "string" ? item.updatedAt : "",
          preferences: normalizeLearnedPreferences(item.preferences),
        }))
        .filter(
          (item) =>
            item.userId.length > 0 && item.feedbackFingerprint.length > 0,
        )
    : [];
  const searchSchedules: SearchSchedule[] = Array.isArray(value.searchSchedules)
    ? (value.searchSchedules as unknown[])
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object",
        )
        .map((item) => {
          const numeric = (raw: unknown, fallback: number, max: number) =>
            typeof raw === "number" && Number.isFinite(raw)
              ? Math.min(max, Math.max(0, Math.floor(raw)))
              : fallback;
          return {
            userId: typeof item.userId === "string" ? item.userId : "",
            enabled: item.enabled === true,
            goal: typeof item.goal === "string" ? item.goal : "",
            keywords: Array.isArray(item.keywords)
              ? item.keywords.filter(
                  (keyword): keyword is string => typeof keyword === "string",
                )
              : [],
            source: isSearchSource(item.source)
              ? item.source
              : "ckelepel_threads",
            language: isSearchPostLanguage(item.language)
              ? item.language
              : "all",
            limit: Math.max(
              1,
              numeric(item.limit, 20, 200),
            ),
            autoReply: item.autoReply === true,
            maxRepliesPerRun: Math.max(
              1,
              numeric(item.maxRepliesPerRun, 3, 20),
            ),
            communityIds: normalizeThreadsCommunityIds(
              Array.isArray(item.communityIds)
                ? item.communityIds.filter(
                    (value): value is string => typeof value === "string",
                  )
                : [],
            ),
            lastRunAt:
              typeof item.lastRunAt === "string" && item.lastRunAt
                ? item.lastRunAt
                : null,
            lastRunStatus: isScheduleRunStatus(item.lastRunStatus)
              ? item.lastRunStatus
              : null,
            lastRunError:
              typeof item.lastRunError === "string" && item.lastRunError
                ? item.lastRunError
                : null,
            lastFetchedCount: numeric(item.lastFetchedCount, 0, 100),
            lastRepliedCount: numeric(item.lastRepliedCount, 0, 100),
            createdAt:
              typeof item.createdAt === "string" ? item.createdAt : "",
            updatedAt:
              typeof item.updatedAt === "string" ? item.updatedAt : "",
          };
        })
        .filter(
          (item) =>
            item.userId.length > 0 &&
            (item.goal.length > 0 || item.keywords.length > 0),
        )
    : [];
  const searchScheduleRuns: SearchScheduleRun[] = Array.isArray(
    value.searchScheduleRuns,
  )
    ? (value.searchScheduleRuns as unknown[])
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object",
        )
        .map((item) => {
          const count = (raw: unknown) =>
            typeof raw === "number" && Number.isFinite(raw)
              ? Math.max(0, Math.floor(raw))
              : 0;
          const startedAt =
            typeof item.startedAt === "string" ? item.startedAt : "";
          const finishedAt =
            typeof item.finishedAt === "string" ? item.finishedAt : startedAt;
          return {
            id: typeof item.id === "string" ? item.id : "",
            userId: typeof item.userId === "string" ? item.userId : "",
            trigger: isScheduleRunTrigger(item.trigger)
              ? item.trigger
              : "hourly",
            status: isScheduleRunStatus(item.status) ? item.status : "failed",
            goal: typeof item.goal === "string" ? item.goal : "",
            keywords: Array.isArray(item.keywords)
              ? item.keywords.filter(
                  (keyword): keyword is string => typeof keyword === "string",
                )
              : [],
            source: isSearchSource(item.source)
              ? item.source
              : "ckelepel_threads",
            autoReply: item.autoReply === true,
            startedAt,
            finishedAt: finishedAt || startedAt,
            fetchedCount: count(item.fetchedCount),
            leadsSavedCount: count(item.leadsSavedCount),
            repliedCount: count(item.repliedCount),
            analysisPending: item.analysisPending === true,
            searchHistoryId:
              typeof item.searchHistoryId === "string" &&
              item.searchHistoryId
                ? item.searchHistoryId
                : null,
            errorMessage:
              typeof item.errorMessage === "string" && item.errorMessage
                ? item.errorMessage
                : null,
          };
        })
        .filter((item) => item.id.length > 0 && item.userId.length > 0)
    : [];
  const objects = (raw: unknown): Record<string, unknown>[] =>
    Array.isArray(raw)
      ? (raw as unknown[]).filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object",
        )
      : [];
  const text = (raw: unknown, fallback = "") =>
    typeof raw === "string" ? raw : fallback;
  const nullable = (raw: unknown): string | null =>
    typeof raw === "string" && raw.length > 0 ? raw : null;
  const int = (raw: unknown, fallback = 0, min = 0, max = 1000) =>
    typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(max, Math.max(min, Math.floor(raw)))
      : fallback;

  const numberOrNull = (raw: unknown): number | null =>
    typeof raw === "number" && Number.isFinite(raw) ? raw : null;

  const localLeads: LocalBusinessLeadRecord[] = objects(value.localLeads)
    .map((item) => {
      const latitude = numberOrNull(item.latitude);
      const longitude = numberOrNull(item.longitude);
      return {
        id: text(item.id),
        userId: text(item.userId),
        placeId: text(item.placeId),
        name: text(item.name),
        category: nullable(item.category),
        address: nullable(item.address),
        phone: nullable(item.phone),
        websiteUrl: nullable(item.websiteUrl),
        websiteStatus: isLocalWebsiteStatus(item.websiteStatus)
          ? item.websiteStatus
          : "NO_WEBSITE",
        googleMapsUrl: nullable(item.googleMapsUrl),
        latitude: latitude !== null && latitude >= -90 && latitude <= 90 ? latitude : null,
        longitude:
          longitude !== null && longitude >= -180 && longitude <= 180
            ? longitude
            : null,
        rating:
          typeof item.rating === "number" &&
          Number.isFinite(item.rating) &&
          item.rating >= 0 &&
          item.rating <= 5
            ? item.rating
            : null,
        reviewCount:
          typeof item.reviewCount === "number" &&
          Number.isFinite(item.reviewCount) &&
          item.reviewCount >= 0
            ? Math.floor(item.reviewCount)
            : null,
        businessStatus: nullable(item.businessStatus),
        source: "google_places" as const,
        confidence: isLocalLeadConfidence(item.confidence)
          ? item.confidence
          : "low",
        contacted: item.contacted === true,
        contactedAt:
          item.contacted === true ? nullable(item.contactedAt) : null,
        createdAt: text(item.createdAt),
        updatedAt: text(item.updatedAt) || text(item.createdAt),
      };
    })
    .filter(
      (item) =>
        item.id.length > 0 &&
        item.userId.length > 0 &&
        item.placeId.length > 0 &&
        item.name.length > 0,
    );

  const localLeadSearchAreas: LocalLeadSearchAreaRecord[] = objects(
    value.localLeadSearchAreas,
  )
    .map((item) => {
      const bounds =
        item.bounds && typeof item.bounds === "object"
          ? (item.bounds as Record<string, unknown>)
          : {};
      const north = numberOrNull(bounds.north);
      const south = numberOrNull(bounds.south);
      const east = numberOrNull(bounds.east);
      const west = numberOrNull(bounds.west);
      return {
        id: text(item.id),
        userId: text(item.userId),
        query: text(item.query),
        websiteFilter: isLocalWebsiteFilter(item.websiteFilter)
          ? item.websiteFilter
          : "all",
        requirePhone: item.requirePhone === true,
        bounds: {
          north: north ?? 0,
          south: south ?? 0,
          east: east ?? 0,
          west: west ?? 0,
        },
        fetchedAt: text(item.fetchedAt),
      };
    })
    .filter(
      (item) =>
        item.id.length > 0 &&
        item.userId.length > 0 &&
        item.query.length > 0 &&
        item.fetchedAt.length > 0 &&
        item.bounds.north > item.bounds.south &&
        item.bounds.east > item.bounds.west &&
        item.bounds.north >= -90 &&
        item.bounds.north <= 90 &&
        item.bounds.south >= -90 &&
        item.bounds.south <= 90 &&
        item.bounds.east >= -180 &&
        item.bounds.east <= 180 &&
        item.bounds.west >= -180 &&
        item.bounds.west <= 180,
    );

  const automationEvents: AutomationEventRecord[] = objects(
    value.automationEvents,
  )
    .map((item) => ({
      id: text(item.id),
      userId: text(item.userId),
      kind: sanitizeAutomationText(text(item.kind, "automation"), 80),
      level: isAutomationEventLevel(item.level) ? item.level : "info",
      message: sanitizeAutomationText(text(item.message)),
      metadata: sanitizeAutomationMetadata(item.metadata),
      createdAt: text(item.createdAt),
    }))
    .filter((item) => item.id.length > 0 && item.userId.length > 0);

  const automationAlerts: AutomationAlertRecord[] = objects(value.automationAlerts)
    .map((item) => {
      const firstSeenAt = text(item.firstSeenAt) || text(item.createdAt);
      return {
        id: text(item.id),
        userId: text(item.userId),
        alertKey: sanitizeAutomationText(text(item.alertKey), 160),
        severity: isAutomationAlertSeverity(item.severity)
          ? item.severity
          : "warning",
        title: sanitizeAutomationText(text(item.title), 160),
        message: sanitizeAutomationText(text(item.message)),
        metadata: sanitizeAutomationMetadata(item.metadata),
        firstSeenAt,
        lastSeenAt: text(item.lastSeenAt) || firstSeenAt,
        resolvedAt: nullable(item.resolvedAt),
        createdAt: text(item.createdAt) || firstSeenAt,
        updatedAt: text(item.updatedAt) || text(item.lastSeenAt) || firstSeenAt,
      };
    })
    .filter(
      (item) =>
        item.id.length > 0 && item.userId.length > 0 && item.alertKey.length > 0,
    );

  const automationReplyClaims: AutomationReplyClaim[] = objects(
    value.automationReplyClaims,
  )
    .map((item) => ({
      userId: text(item.userId),
      postId: text(item.postId),
      leadId: text(item.leadId),
      historyId: text(item.historyId),
      status: (item.status === "sent" ? "sent" : "claimed") as
        | "sent"
        | "claimed",
      claimedAt: text(item.claimedAt),
      leaseExpiresAt: nullable(item.leaseExpiresAt),
      replyId: nullable(item.replyId),
      updatedAt: text(item.updatedAt) || text(item.claimedAt),
    }))
    .filter(
      (item) =>
        item.userId.length > 0 &&
        item.postId.length > 0 &&
        item.leadId.length > 0 &&
        item.historyId.length > 0,
    );

  const automationJobs: AutomationJobRecord[] = objects(value.automationJobs)
    .map((item) => ({
      id: text(item.id),
      userId: text(item.userId),
      type: isAutomationJobType(item.type) ? item.type : "analysis",
      dedupeKey: sanitizeAutomationText(text(item.dedupeKey), 200),
      status: isAutomationJobStatus(item.status) ? item.status : "pending",
      attempts: int(item.attempts, 0, 0, 1000),
      maxAttempts: int(item.maxAttempts, 3, 1, 20),
      availableAt: text(item.availableAt) || text(item.createdAt),
      leaseExpiresAt: nullable(item.leaseExpiresAt),
      lastError: nullable(item.lastError)
        ? sanitizeAutomationText(item.lastError)
        : null,
      payload: sanitizeAutomationMetadata(item.payload),
      createdAt: text(item.createdAt),
      updatedAt: text(item.updatedAt) || text(item.createdAt),
      completedAt: nullable(item.completedAt),
    }))
    .filter(
      (item) =>
        item.id.length > 0 &&
        item.userId.length > 0 &&
        item.dedupeKey.length > 0,
    );

  const replyOutcomes: ReplyOutcomeRecord[] = objects(value.replyOutcomes)
    .map((item) => ({
      id: text(item.id),
      userId: text(item.userId),
      replyId: text(item.replyId),
      leadId: text(item.leadId),
      sentAt: nullable(item.sentAt),
      evaluation: isReplyOutcomeEvaluation(item.evaluation)
        ? item.evaluation
        : "pending",
      rejectionReason: isReplyRejectionReason(item.rejectionReason)
        ? item.rejectionReason
        : null,
      rejectionNotes: nullable(item.rejectionNotes)
        ? sanitizeAutomationText(item.rejectionNotes)
        : null,
      modelProvider: sanitizeAutomationText(
        text(item.modelProvider, "unknown"),
        80,
      ),
      promptVersion: nullable(item.promptVersion),
      leadScore:
        typeof item.leadScore === "number" && Number.isFinite(item.leadScore)
          ? item.leadScore
          : null,
      leadCategory: isLeadCategory(item.leadCategory)
        ? item.leadCategory
        : null,
      createdAt: text(item.createdAt),
      updatedAt: text(item.updatedAt) || text(item.createdAt),
    }))
    .filter(
      (item) =>
        item.id.length > 0 &&
        item.userId.length > 0 &&
        item.replyId.length > 0 &&
        item.leadId.length > 0,
    );

  return {
    version: 1,
    users: Array.isArray(value.users) ? value.users : [],
    sessions: Array.isArray(value.sessions) ? value.sessions : [],
    connectedAccounts: Array.isArray(value.connectedAccounts)
      ? value.connectedAccounts
      : [],
    threadsHomeFeedCookies: Array.isArray(value.threadsHomeFeedCookies)
      ? (value.threadsHomeFeedCookies as unknown[])
          .filter(
            (item): item is Record<string, unknown> =>
              Boolean(item) && typeof item === "object",
          )
          .map((item) => ({
            userId: typeof item.userId === "string" ? item.userId : "",
            cookieEncrypted:
              typeof item.cookieEncrypted === "string"
                ? item.cookieEncrypted
                : "",
            createdAt:
              typeof item.createdAt === "string" ? item.createdAt : "",
            updatedAt:
              typeof item.updatedAt === "string" ? item.updatedAt : "",
          }))
          .filter(
            (item) =>
              item.userId.length > 0 && item.cookieEncrypted.length > 0,
          )
      : [],
    searchHistory: Array.isArray(value.searchHistory) ? value.searchHistory : [],
    searchHistoryResults,
    posts: Array.isArray(value.posts) ? value.posts : [],
    analyses,
    leads: Array.isArray(value.leads) ? value.leads : [],
    replies,
    learningProfiles,
    searchSchedules,
    searchScheduleRuns,
    localLeads,
    localLeadSearchAreas,
    automationEvents,
    automationAlerts,
    automationReplyClaims,
    automationJobs,
    replyOutcomes,
  };
}

async function readDatabase(): Promise<DemoDatabase> {
  const file = getDemoDbPath();
  try {
    const text = await fs.readFile(/*turbopackIgnore: true*/ file, "utf8");
    return normalizeDatabase(JSON.parse(text) as unknown);
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code === "ENOENT") return emptyDemoDatabase();
    if (error instanceof SyntaxError) {
      throw new Error(
        "The local demo database file is not valid JSON. Move or delete .data/demo-db.json to reset demo mode.",
      );
    }
    throw error;
  }
}

async function writeDatabase(db: DemoDatabase): Promise<void> {
  const file = getDemoDbPath();
  await fs.mkdir(/*turbopackIgnore: true*/ path.dirname(file), {
    recursive: true,
  });
  const serialized = `${JSON.stringify(db, null, 2)}\n`;
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(/*turbopackIgnore: true*/ temp, serialized, "utf8");
  try {
    await fs.rename(/*turbopackIgnore: true*/ temp, file);
  } catch {
    // Windows can transiently refuse a replace; fall back to a direct write.
    await fs.writeFile(/*turbopackIgnore: true*/ file, serialized, "utf8");
    await fs.rm(/*turbopackIgnore: true*/ temp, { force: true }).catch(
      () => undefined,
    );
  }
}

const globalForDemoDb = globalThis as unknown as {
  __tlfDemoDbQueue?: Promise<unknown>;
};

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const previous = globalForDemoDb.__tlfDemoDbQueue ?? Promise.resolve();
  const run = previous.then(task, task);
  globalForDemoDb.__tlfDemoDbQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Serializes read-modify-write access to the demo JSON database. */
export function withDemoDb<T>(
  mutator: (db: DemoDatabase) => T | Promise<T>,
): Promise<T> {
  return enqueue(async () => {
    const db = await readDatabase();
    const result = await mutator(db);
    await writeDatabase(db);
    return result;
  });
}
