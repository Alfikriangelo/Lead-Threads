import "server-only";
import { randomUUID } from "node:crypto";
import {
  applyLeadFilters,
  normalizeThreadsCommunityIds,
  replySendSourcesForTrigger,
  sortByPublishedAtDesc,
  type AnalysisFeedback,
  type AutomationAlertRecord,
  type AutomationEventRecord,
  type AutomationJobRecord,
  type AutomationReplyClaim,
  type AutomationSentReply,
  type ConnectedAccount,
  type ConnectionStatus,
  type DataSource,
  type LeadAnalysisRecord,
  type LeadDetail,
  type LeadListItem,
  type LeadRecord,
  type LocalBusinessLeadRecord,
  type LocalLeadSearchAreaInput,
  type LocalLeadSearchAreaRecord,
  type LocalLeadUpsertInput,
  type PostRecord,
  type ReplyOutcomeRecord,
  type ReplySuggestionRecord,
  type SearchHistoryRecord,
  type SearchResultItem,
  type SearchSchedule,
  type SearchScheduleRun,
  type SearchScheduleRunTrigger,
  type ThreadsHomeFeedCookie,
  type User,
  type UserLearningProfile,
} from "@/lib/domain";
import { isOrphanedAutomationJob } from "@/lib/automation-jobs";
import { normalizeLearnedPreferences } from "@/lib/learning";
import {
  sanitizeAutomationMetadata,
  sanitizeAutomationText,
} from "@/lib/observability";
import { buildLocalLeadPage } from "@/lib/local-leads-list";
import { buildSearchResultPage } from "@/lib/search-results-page";
import { toPublicUser, withDemoDb } from "./demo-db";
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

function now(): string {
  return new Date().toISOString();
}

function newestFirst<T extends { createdAt: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export class DemoStore implements DataStore {
  async getUser(userId: string): Promise<User | null> {
    return withDemoDb((db) => {
      const user = db.users.find((item) => item.id === userId);
      return user ? toPublicUser(user) : null;
    });
  }

  async updateUserFullName(
    userId: string,
    fullName: string,
  ): Promise<User | null> {
    return withDemoDb((db) => {
      const user = db.users.find((item) => item.id === userId);
      if (!user) return null;
      user.fullName = fullName;
      user.updatedAt = now();
      return toPublicUser(user);
    });
  }

  async getConnection(
    userId: string,
    provider: "threads",
  ): Promise<ConnectedAccount | null> {
    return withDemoDb((db) => {
      return (
        db.connectedAccounts.find(
          (item) => item.userId === userId && item.provider === provider,
        ) ?? null
      );
    });
  }

  async saveConnection(input: SaveConnectionInput): Promise<ConnectedAccount> {
    return withDemoDb((db) => {
      const timestamp = now();
      const existing = db.connectedAccounts.find(
        (item) =>
          item.userId === input.userId && item.provider === input.provider,
      );
      if (existing) {
        existing.providerUserId = input.providerUserId;
        existing.username = input.username;
        existing.accessTokenEncrypted = input.accessTokenEncrypted;
        existing.tokenExpiresAt = input.tokenExpiresAt;
        existing.connectionStatus = "connected";
        existing.updatedAt = timestamp;
        return { ...existing };
      }
      const created: ConnectedAccount = {
        id: randomUUID(),
        userId: input.userId,
        provider: input.provider,
        providerUserId: input.providerUserId,
        username: input.username,
        accessTokenEncrypted: input.accessTokenEncrypted,
        tokenExpiresAt: input.tokenExpiresAt,
        connectionStatus: "connected",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.connectedAccounts.push(created);
      return { ...created };
    });
  }

  async setConnectionStatus(
    userId: string,
    provider: "threads",
    status: ConnectionStatus,
  ): Promise<void> {
    await withDemoDb((db) => {
      const connection = db.connectedAccounts.find(
        (item) => item.userId === userId && item.provider === provider,
      );
      if (connection) {
        connection.connectionStatus = status;
        connection.updatedAt = now();
      }
    });
  }

  async deleteConnection(userId: string, provider: "threads"): Promise<void> {
    await withDemoDb((db) => {
      db.connectedAccounts = db.connectedAccounts.filter(
        (item) => !(item.userId === userId && item.provider === provider),
      );
    });
  }

  async getThreadsHomeFeedCookie(
    userId: string,
  ): Promise<ThreadsHomeFeedCookie | null> {
    return withDemoDb((db) => {
      const record = db.threadsHomeFeedCookies.find(
        (item) => item.userId === userId,
      );
      return record ? { ...record } : null;
    });
  }

  async saveThreadsHomeFeedCookie(input: {
    userId: string;
    cookieEncrypted: string;
  }): Promise<ThreadsHomeFeedCookie> {
    return withDemoDb((db) => {
      const timestamp = now();
      const existing = db.threadsHomeFeedCookies.find(
        (item) => item.userId === input.userId,
      );
      if (existing) {
        existing.cookieEncrypted = input.cookieEncrypted;
        existing.updatedAt = timestamp;
        return { ...existing };
      }
      const created: ThreadsHomeFeedCookie = {
        userId: input.userId,
        cookieEncrypted: input.cookieEncrypted,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.threadsHomeFeedCookies.push(created);
      return { ...created };
    });
  }

  async deleteThreadsHomeFeedCookie(userId: string): Promise<void> {
    await withDemoDb((db) => {
      db.threadsHomeFeedCookies = db.threadsHomeFeedCookies.filter(
        (item) => item.userId !== userId,
      );
    });
  }

  async createSearchHistory(
    input: CreateSearchHistoryInput,
  ): Promise<SearchHistoryRecord> {
    return withDemoDb((db) => {
      const timestamp = now();
      const record: SearchHistoryRecord = {
        id: randomUUID(),
        userId: input.userId,
        dataSource: input.dataSource,
        keyword: input.keyword,
        parameters: input.parameters,
        status: input.status,
        resultCount: input.resultCount,
        errorMessage: input.errorMessage,
        errorCode: input.errorCode ?? null,
        completedAt:
          input.completedAt === undefined ? timestamp : input.completedAt,
        createdAt: timestamp,
      };
      db.searchHistory.push(record);
      return { ...record };
    });
  }

  async listSearchHistory(
    userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchHistoryRecord[]> {
    return withDemoDb((db) => {
      const items = newestFirst(
        db.searchHistory.filter((item) => item.userId === userId),
      );
      return items.slice(Math.max(0, offset), Math.max(0, offset) + limit);
    });
  }

  async countSearchHistory(userId: string): Promise<number> {
    return withDemoDb(
      (db) => db.searchHistory.filter((item) => item.userId === userId).length,
    );
  }

  async getSearchHistory(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryRecord | null> {
    return withDemoDb((db) => {
      const record = db.searchHistory.find(
        (item) => item.id === historyId && item.userId === userId,
      );
      return record ? { ...record } : null;
    });
  }

  async findLatestActiveSearchHistory(
    userId: string,
    excludeHistoryId?: string,
  ): Promise<SearchHistoryRecord | null> {
    return withDemoDb((db) => {
      const active = newestFirst(
        db.searchHistory.filter(
          (item) =>
            item.userId === userId &&
            item.id !== excludeHistoryId &&
            (item.status === "queued" || item.status === "running"),
        ),
      );
      return active[0] ? { ...active[0] } : null;
    });
  }

  async updateSearchHistory(
    userId: string,
    historyId: string,
    patch: UpdateSearchHistoryInput,
  ): Promise<SearchHistoryRecord | null> {
    return withDemoDb((db) => {
      const record = db.searchHistory.find(
        (item) => item.id === historyId && item.userId === userId,
      );
      if (!record) return null;
      if (patch.status !== undefined) record.status = patch.status;
      if (patch.resultCount !== undefined) {
        record.resultCount = patch.resultCount;
      }
      if (patch.errorMessage !== undefined) {
        record.errorMessage = patch.errorMessage;
      }
      if (patch.errorCode !== undefined) record.errorCode = patch.errorCode;
      if (patch.completedAt !== undefined) record.completedAt = patch.completedAt;
      return { ...record };
    });
  }

  async setSearchHistoryResults(
    userId: string,
    historyId: string,
    results: Array<string | SearchHistoryResultInput>,
  ): Promise<void> {
    await withDemoDb((db) => {
      const history = db.searchHistory.find(
        (item) => item.id === historyId && item.userId === userId,
      );
      if (!history) return;
      db.searchHistoryResults = db.searchHistoryResults.filter(
        (item) => !(item.searchId === historyId && item.userId === userId),
      );
      const analysisPostIds = new Set(
        db.analyses
          .filter((item) => item.userId === userId)
          .map((item) => item.postId),
      );
      const seen = new Set<string>();
      let position = 0;
      for (const entry of results) {
        const normalized =
          typeof entry === "string" ? { postId: entry } : entry;
        const postId = normalized.postId;
        if (seen.has(postId)) continue;
        const post = db.posts.find(
          (item) => item.id === postId && item.userId === userId,
        );
        if (!post) continue;
        seen.add(postId);
        const hasAnalysis = analysisPostIds.has(postId);
        db.searchHistoryResults.push({
          userId,
          searchId: historyId,
          postId,
          position,
          analysisStatus:
            normalized.analysisStatus ??
            (hasAnalysis ? "completed" : "pending"),
          analysisErrorCode: normalized.analysisErrorCode ?? null,
          analysisErrorMessage: normalized.analysisErrorMessage ?? null,
          analysisAttempts: normalized.analysisAttempts ?? 0,
          analysisDeferred: normalized.analysisDeferred === true,
          leaseExpiresAt: null,
        });
        if (normalized.seen !== false) {
          post.seenInSearchAt = post.seenInSearchAt ?? now();
        }
        position += 1;
      }
    });
  }

  async getSearchHistoryResults(
    userId: string,
    historyId: string,
  ): Promise<SearchResultItem[]> {
    return withDemoDb((db) => {
      const history = db.searchHistory.find(
        (item) => item.id === historyId && item.userId === userId,
      );
      if (!history) return [];
      const links = db.searchHistoryResults
        .filter(
          (item) => item.searchId === historyId && item.userId === userId,
        )
        .sort((a, b) => a.position - b.position);
      const items: SearchResultItem[] = [];
      for (const link of links) {
        const post = db.posts.find(
          (item) => item.id === link.postId && item.userId === userId,
        );
        if (!post) continue;
        const analysis =
          db.analyses.find(
            (item) => item.postId === post.id && item.userId === userId,
          ) ?? null;
        const lead = db.leads.find(
          (item) => item.postId === post.id && item.userId === userId,
        );
        const status = link.analysisStatus ?? (analysis ? "completed" : "pending");
        items.push({
          post: { ...post },
          analysis: analysis ? { ...analysis } : null,
          analysisError: link.analysisErrorMessage ?? null,
          analysisErrorCode: link.analysisErrorCode ?? null,
          analysisStatus: status,
          analysisAttempts: link.analysisAttempts ?? 0,
          analysisDeferred: link.analysisDeferred === true,
          analysisLeaseExpiresAt: link.leaseExpiresAt ?? null,
          leadId: lead?.id ?? null,
        });
      }
      return sortByPublishedAtDesc(items, (item) => item.post.publishedAt);
    });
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
    const wantedHistories = new Set(historyIds);
    const wantedPosts = new Set(postIds);
    if (wantedHistories.size === 0 || wantedPosts.size === 0) return [];
    return withDemoDb((db) =>
      db.searchHistoryResults
        .filter(
          (item) =>
            item.userId === userId &&
            wantedHistories.has(item.searchId) &&
            wantedPosts.has(item.postId),
        )
        .map((item) => ({ historyId: item.searchId, postId: item.postId })),
    );
  }

  async updateSearchResultStatus(
    userId: string,
    historyId: string,
    postId: string,
    patch: UpdateSearchResultStatusInput,
  ): Promise<void> {
    await withDemoDb((db) => {
      const link = db.searchHistoryResults.find(
        (item) =>
          item.searchId === historyId &&
          item.postId === postId &&
          item.userId === userId,
      );
      if (!link) return;
      link.analysisStatus = patch.analysisStatus;
      if (patch.analysisErrorCode !== undefined) {
        link.analysisErrorCode = patch.analysisErrorCode;
      }
      if (patch.analysisErrorMessage !== undefined) {
        link.analysisErrorMessage = patch.analysisErrorMessage;
      }
      if (patch.analysisAttempts !== undefined) {
        link.analysisAttempts = patch.analysisAttempts;
      }
      if (patch.leaseExpiresAt !== undefined) {
        link.leaseExpiresAt = patch.leaseExpiresAt;
      }
    });
  }

  async claimNextSearchResultAnalysis(
    userId: string,
    historyId: string,
    leaseExpiresAt: string,
    nowIso: string,
  ): Promise<ClaimedSearchResultAnalysis | null> {
    return withDemoDb((db) => {
      const links = db.searchHistoryResults
        .filter(
          (item) => item.searchId === historyId && item.userId === userId,
        )
        .sort((a, b) => a.position - b.position);
      for (const link of links) {
        const status = link.analysisStatus;
        const staleRunning =
          status === "running" &&
          (!link.leaseExpiresAt || link.leaseExpiresAt <= nowIso);
        if (status !== "pending" && !staleRunning) continue;
        const post = db.posts.find(
          (item) => item.id === link.postId && item.userId === userId,
        );
        if (!post) continue;
        const attempts = (link.analysisAttempts ?? 0) + 1;
        link.analysisStatus = "running";
        link.leaseExpiresAt = leaseExpiresAt;
        link.analysisAttempts = attempts;
        link.analysisErrorCode = null;
        link.analysisErrorMessage = null;
        const analysis =
          db.analyses.find(
            (item) => item.userId === userId && item.postId === post.id,
          ) ?? null;
        const lead = db.leads.find(
          (item) => item.userId === userId && item.postId === post.id,
        );
        return {
          attempts,
          item: {
            post: { ...post },
            analysis: analysis ? { ...analysis } : null,
            analysisError: null,
            analysisErrorCode: null,
            analysisStatus: "running",
            analysisAttempts: attempts,
            analysisDeferred: link.analysisDeferred === true,
            analysisLeaseExpiresAt: leaseExpiresAt,
            leadId: lead?.id ?? null,
          },
        };
      }
      return null;
    });
  }

  async findSeenExternalPostIds(
    userId: string,
    source: DataSource,
    externalPostIds: string[],
  ): Promise<Set<string>> {
    return withDemoDb((db) => {
      const wanted = new Set(externalPostIds);
      const seen = new Set<string>();
      if (wanted.size === 0) return seen;
      for (const post of db.posts) {
        if (post.userId !== userId || post.source !== source) continue;
        if (!post.seenInSearchAt) continue;
        if (wanted.has(post.externalPostId)) seen.add(post.externalPostId);
      }
      return seen;
    });
  }

  async markPostsSeen(userId: string, postIds: string[]): Promise<void> {
    if (postIds.length === 0) return;
    await withDemoDb((db) => {
      const wanted = new Set(postIds);
      const seenAt = now();
      for (const post of db.posts) {
        if (post.userId !== userId || !wanted.has(post.id)) continue;
        post.seenInSearchAt = post.seenInSearchAt ?? seenAt;
      }
    });
  }

  async deleteSearchHistory(
    userId: string,
    historyId: string,
  ): Promise<boolean> {
    return withDemoDb((db) => {
      const exists = db.searchHistory.some(
        (item) => item.id === historyId && item.userId === userId,
      );
      if (!exists) return false;
      db.searchHistory = db.searchHistory.filter(
        (item) => !(item.id === historyId && item.userId === userId),
      );
      db.searchHistoryResults = db.searchHistoryResults.filter(
        (item) => !(item.searchId === historyId && item.userId === userId),
      );
      return true;
    });
  }

  async upsertPost(input: UpsertPostInput): Promise<PostRecord> {
    return withDemoDb((db) => {
      const existing = db.posts.find(
        (item) =>
          item.userId === input.userId &&
          item.source === input.source &&
          item.externalPostId === input.externalPostId,
      );
      if (existing) {
        existing.authorIdentifier = input.authorIdentifier;
        existing.content = input.content;
        existing.permalink = input.permalink;
        existing.publishedAt = input.publishedAt;
        existing.retrievedAt = input.retrievedAt;
        if (input.communityId !== undefined) {
          existing.communityId = input.communityId;
        }
        return { ...existing };
      }
      const created: PostRecord = {
        id: randomUUID(),
        ...input,
        createdAt: now(),
      };
      db.posts.push(created);
      return { ...created };
    });
  }

  async getPost(userId: string, postId: string): Promise<PostRecord | null> {
    return withDemoDb((db) => {
      const post = db.posts.find(
        (item) => item.id === postId && item.userId === userId,
      );
      return post ? { ...post } : null;
    });
  }

  async upsertAnalysis(
    input: UpsertAnalysisInput,
  ): Promise<LeadAnalysisRecord> {
    return withDemoDb((db) => {
      const existing = db.analyses.find(
        (item) => item.postId === input.postId && item.userId === input.userId,
      );
      if (existing) {
        existing.isRelevant = input.isRelevant;
        existing.classification = input.classification;
        existing.intent = input.intent;
        existing.businessContext = input.businessContext;
        existing.requirements = [...input.requirements];
        existing.intentScore = input.intentScore;
        existing.relevanceScore = input.relevanceScore;
        existing.specificityScore = input.specificityScore;
        existing.opportunityScore = input.opportunityScore;
        existing.score = input.score;
        existing.priority = input.priority;
        existing.explanation = input.explanation;
        existing.suggestedReply = input.suggestedReply;
        existing.modelProvider = input.modelProvider;
        existing.modelName = input.modelName;
        existing.promptVersion = input.promptVersion;
        existing.goalMatch = input.goalMatch ?? null;
        existing.goalMatchReason = input.goalMatchReason ?? null;
        existing.goalText = input.goalText ?? null;
        existing.postIntent = input.postIntent ?? null;
        existing.topics = [...(input.topics ?? [])];
        existing.feedback = null;
        existing.feedbackUpdatedAt = null;
        return { ...existing };
      }
      const created: LeadAnalysisRecord = {
        id: randomUUID(),
        ...input,
        requirements: [...input.requirements],
        goalMatch: input.goalMatch ?? null,
        goalMatchReason: input.goalMatchReason ?? null,
        goalText: input.goalText ?? null,
        postIntent: input.postIntent ?? null,
        topics: [...(input.topics ?? [])],
        feedback: null,
        feedbackUpdatedAt: null,
        createdAt: now(),
      };
      db.analyses.push(created);
      return { ...created };
    });
  }

  async getAnalysis(
    userId: string,
    analysisId: string,
  ): Promise<LeadAnalysisRecord | null> {
    return withDemoDb((db) => {
      const analysis = db.analyses.find(
        (item) => item.id === analysisId && item.userId === userId,
      );
      return analysis ? { ...analysis } : null;
    });
  }

  async getAnalysisByPost(
    userId: string,
    postId: string,
  ): Promise<LeadAnalysisRecord | null> {
    return withDemoDb((db) => {
      const analysis = db.analyses.find(
        (item) => item.postId === postId && item.userId === userId,
      );
      return analysis ? { ...analysis } : null;
    });
  }

  async setAnalysisFeedback(
    userId: string,
    analysisId: string,
    feedback: AnalysisFeedback,
  ): Promise<LeadAnalysisRecord | null> {
    return withDemoDb((db) => {
      const analysis = db.analyses.find(
        (item) => item.id === analysisId && item.userId === userId,
      );
      if (!analysis) return null;
      analysis.feedback = feedback;
      analysis.feedbackUpdatedAt = now();
      return { ...analysis };
    });
  }

  async listFeedbackExamples(
    userId: string,
  ): Promise<Array<{ analysis: LeadAnalysisRecord; post: PostRecord }>> {
    return withDemoDb((db) => {
      const results: Array<{
        analysis: LeadAnalysisRecord;
        post: PostRecord;
      }> = [];
      for (const analysis of db.analyses) {
        if (analysis.userId !== userId || !analysis.feedback) continue;
        const post = db.posts.find(
          (item) => item.id === analysis.postId && item.userId === userId,
        );
        if (!post) continue;
        results.push({ analysis: { ...analysis }, post: { ...post } });
      }
      return results;
    });
  }

  async getUserLearningProfile(
    userId: string,
  ): Promise<UserLearningProfile | null> {
    return withDemoDb((db) => {
      const profile = db.learningProfiles.find(
        (item) => item.userId === userId,
      );
      return profile ? structuredClone(profile) : null;
    });
  }

  async saveUserLearningProfile(
    profile: UserLearningProfile,
  ): Promise<UserLearningProfile> {
    return withDemoDb((db) => {
      const timestamp = now();
      const normalized: UserLearningProfile = {
        ...profile,
        preferences: normalizeLearnedPreferences(profile.preferences),
        updatedAt: profile.updatedAt || timestamp,
      };
      const index = db.learningProfiles.findIndex(
        (item) => item.userId === profile.userId,
      );
      if (index >= 0) {
        db.learningProfiles[index] = normalized;
      } else {
        db.learningProfiles.push(normalized);
      }
      return structuredClone(normalized);
    });
  }

  async listUserIdsWithFeedback(): Promise<string[]> {
    return withDemoDb((db) => {
      const userIds = new Set<string>();
      for (const analysis of db.analyses) {
        if (analysis.feedback) userIds.add(analysis.userId);
      }
      return [...userIds].sort();
    });
  }

  async getSearchSchedule(userId: string): Promise<SearchSchedule | null> {
    return withDemoDb((db) => {
      const schedule = db.searchSchedules.find(
        (item) => item.userId === userId,
      );
      return schedule ? structuredClone(schedule) : null;
    });
  }

  async saveSearchSchedule(schedule: SearchSchedule): Promise<SearchSchedule> {
    return withDemoDb((db) => {
      const timestamp = now();
      const index = db.searchSchedules.findIndex(
        (item) => item.userId === schedule.userId,
      );
      const normalized: SearchSchedule = {
        ...schedule,
        keywords: [...schedule.keywords],
        communityIds: normalizeThreadsCommunityIds(schedule.communityIds ?? []),
        updatedAt: schedule.updatedAt || timestamp,
        createdAt:
          index >= 0
            ? db.searchSchedules[index].createdAt || schedule.createdAt
            : schedule.createdAt || timestamp,
      };
      if (index >= 0) db.searchSchedules[index] = normalized;
      else db.searchSchedules.push(normalized);
      return structuredClone(normalized);
    });
  }

  async updateSearchScheduleRun(
    userId: string,
    patch: UpdateSearchScheduleRunInput,
  ): Promise<SearchSchedule | null> {
    return withDemoDb((db) => {
      const schedule = db.searchSchedules.find(
        (item) => item.userId === userId,
      );
      if (!schedule) return null;
      schedule.lastRunAt = patch.lastRunAt;
      schedule.lastRunStatus = patch.lastRunStatus;
      schedule.lastRunError = patch.lastRunError;
      schedule.lastFetchedCount = patch.lastFetchedCount;
      schedule.lastRepliedCount = patch.lastRepliedCount;
      schedule.updatedAt = now();
      return structuredClone(schedule);
    });
  }

  async listEnabledSearchSchedules(): Promise<SearchSchedule[]> {
    return withDemoDb((db) =>
      db.searchSchedules
        .filter((item) => item.enabled)
        .map((item) => structuredClone(item))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    );
  }

  async createSearchScheduleRun(
    run: SearchScheduleRun,
  ): Promise<SearchScheduleRun> {
    return withDemoDb((db) => {
      const normalized: SearchScheduleRun = {
        ...run,
        keywords: [...run.keywords],
      };
      db.searchScheduleRuns.push(normalized);
      return structuredClone(normalized);
    });
  }

  async updateSearchScheduleRunRecord(
    userId: string,
    runId: string,
    patch: UpdateSearchScheduleRunRecordInput,
  ): Promise<SearchScheduleRun | null> {
    return withDemoDb((db) => {
      const run = db.searchScheduleRuns.find(
        (item) => item.id === runId && item.userId === userId,
      );
      if (!run) return null;
      if (patch.status !== undefined) run.status = patch.status;
      if (patch.leadsSavedCount !== undefined) {
        run.leadsSavedCount = Math.max(
          0,
          Math.floor(patch.leadsSavedCount),
        );
      }
      if (patch.repliedCount !== undefined) {
        run.repliedCount = Math.max(0, Math.floor(patch.repliedCount));
      }
      if (patch.analysisPending !== undefined) {
        run.analysisPending = patch.analysisPending;
      }
      if (patch.errorMessage !== undefined) {
        run.errorMessage = patch.errorMessage;
      }
      return structuredClone(run);
    });
  }

  async listSearchScheduleRuns(
    userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchScheduleRun[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const start = Math.max(0, Math.floor(offset));
    return withDemoDb((db) =>
      db.searchScheduleRuns
        .filter((item) => item.userId === userId)
        .sort(
          (a, b) =>
            b.startedAt.localeCompare(a.startedAt) ||
            b.finishedAt.localeCompare(a.finishedAt) ||
            b.id.localeCompare(a.id),
        )
        .slice(start, start + safeLimit)
        .map((item) => structuredClone(item)),
    );
  }

  async countSearchScheduleRuns(userId: string): Promise<number> {
    return withDemoDb(
      (db) =>
        db.searchScheduleRuns.filter((item) => item.userId === userId).length,
    );
  }

  async countSearchHistoryAutomationOutcomes(
    userId: string,
    historyId: string,
  ): Promise<SearchHistoryAutomationOutcomeCounts> {
    return withDemoDb((db) => {
      const postIds = new Set(
        db.searchHistoryResults
          .filter(
            (item) => item.userId === userId && item.searchId === historyId,
          )
          .map((item) => item.postId),
      );
      if (postIds.size === 0) {
        return { leadsSavedCount: 0, repliedCount: 0 };
      }
      const leadIds = new Set(
        db.leads
          .filter(
            (item) => item.userId === userId && postIds.has(item.postId),
          )
          .map((item) => item.id),
      );
      const allowedSources = new Set(replySendSourcesForTrigger("all"));
      const repliedCount = db.replies.filter(
        (reply) =>
          reply.userId === userId &&
          leadIds.has(reply.leadId) &&
          Boolean(reply.sentAt) &&
          allowedSources.has(reply.sendSource),
      ).length;
      return { leadsSavedCount: leadIds.size, repliedCount };
    });
  }

  async listAutomationSentReplies(
    userId: string,
    options: ListAutomationSentRepliesOptions = {},
  ): Promise<AutomationSentReply[]> {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 20)));
    const start = Math.max(0, Math.floor(options.offset ?? 0));
    const allowed = new Set(
      replySendSourcesForTrigger(options.trigger ?? "all"),
    );
    return withDemoDb((db) => {
      const replies = db.replies
        .filter(
          (reply) =>
            reply.userId === userId &&
            Boolean(reply.sentAt) &&
            allowed.has(reply.sendSource),
        )
        .sort(
          (a, b) =>
            (b.sentAt ?? "").localeCompare(a.sentAt ?? "") ||
            b.createdAt.localeCompare(a.createdAt) ||
            b.id.localeCompare(a.id),
        )
        .slice(start, start + safeLimit);

      const items: AutomationSentReply[] = [];
      for (const reply of replies) {
        if (!reply.sentAt) continue;
        const lead = db.leads.find(
          (item) => item.id === reply.leadId && item.userId === userId,
        );
        if (!lead) continue;
        const post = db.posts.find(
          (item) => item.id === lead.postId && item.userId === userId,
        );
        const analysis = db.analyses.find(
          (item) => item.id === lead.analysisId && item.userId === userId,
        );
        if (!post || !analysis) continue;
        items.push({
          replyId: reply.id,
          leadId: lead.id,
          leadStatus: lead.status,
          sendSource: reply.sendSource,
          sentAt: reply.sentAt,
          remoteReplyId: reply.remoteReplyId,
          replyContent: reply.generatedContent,
          post: { ...post },
          analysis: { ...analysis },
        });
      }
      return items;
    });
  }

  async countAutomationSentReplies(
    userId: string,
    trigger: SearchScheduleRunTrigger | "all" = "all",
  ): Promise<number> {
    const allowed = new Set(replySendSourcesForTrigger(trigger));
    return withDemoDb(
      (db) =>
        db.replies.filter(
          (reply) =>
            reply.userId === userId &&
            Boolean(reply.sentAt) &&
            allowed.has(reply.sendSource),
        ).length,
    );
  }

  async countAutomationSentRepliesSince(
    userId: string,
    sinceIso: string,
    trigger: SearchScheduleRunTrigger | "all" = "all",
  ): Promise<number> {
    const allowed = new Set(replySendSourcesForTrigger(trigger));
    return withDemoDb(
      (db) =>
        db.replies.filter(
          (reply) =>
            reply.userId === userId &&
            Boolean(reply.sentAt) &&
            (reply.sentAt ?? "") >= sinceIso &&
            allowed.has(reply.sendSource),
        ).length,
    );
  }

  async upsertLocalLeads(
    userId: string,
    inputs: LocalLeadUpsertInput[],
  ): Promise<LocalBusinessLeadRecord[]> {
    if (inputs.length === 0) return [];
    return withDemoDb((db) => {
      const timestamp = now();
      const saved: LocalBusinessLeadRecord[] = [];
      for (const input of inputs) {
        const existing = db.localLeads.find(
          (item) => item.userId === userId && item.placeId === input.placeId,
        );
        if (existing) {
          Object.assign(existing, input, {
            id: existing.id,
            userId,
            placeId: input.placeId,
            updatedAt: timestamp,
          });
          saved.push({ ...existing });
          continue;
        }
        const created: LocalBusinessLeadRecord = {
          ...input,
          id: randomUUID(),
          userId,
          contacted: false,
          contactedAt: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        db.localLeads.push(created);
        saved.push({ ...created });
      }
      return saved;
    });
  }

  async listLocalLeads(userId: string): Promise<LocalBusinessLeadRecord[]> {
    return withDemoDb((db) =>
      db.localLeads
        .filter((item) => item.userId === userId)
        .sort(
          (a, b) =>
            b.updatedAt.localeCompare(a.updatedAt) ||
            b.createdAt.localeCompare(a.createdAt) ||
            b.id.localeCompare(a.id),
        )
        .map((item) => ({ ...item })),
    );
  }

  async listLocalLeadsPage(
    userId: string,
    query: LocalLeadListQuery,
  ): Promise<LocalLeadPageResult> {
    return withDemoDb((db) =>
      buildLocalLeadPage(
        db.localLeads
          .filter((item) => item.userId === userId)
          .map((item) => ({ ...item })),
        query,
      ),
    );
  }

  async listContactedLocalLeads(
    userId: string,
  ): Promise<LocalBusinessLeadRecord[]> {
    return withDemoDb((db) =>
      db.localLeads
        .filter((item) => item.userId === userId && item.contacted)
        .sort(
          (a, b) =>
            (b.contactedAt ?? b.updatedAt).localeCompare(
              a.contactedAt ?? a.updatedAt,
            ) || b.id.localeCompare(a.id),
        )
        .map((item) => ({ ...item })),
    );
  }

  async updateLocalLeadContacted(
    userId: string,
    leadId: string,
    contacted: boolean,
  ): Promise<LocalBusinessLeadRecord | null> {
    return withDemoDb((db) => {
      const lead = db.localLeads.find(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!lead) return null;
      const timestamp = now();
      lead.contacted = contacted;
      lead.contactedAt = contacted ? timestamp : null;
      lead.updatedAt = timestamp;
      return { ...lead };
    });
  }

  async deleteLocalLead(userId: string, leadId: string): Promise<boolean> {
    return withDemoDb((db) => {
      const exists = db.localLeads.some(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!exists) return false;
      db.localLeads = db.localLeads.filter(
        (item) => !(item.id === leadId && item.userId === userId),
      );
      return true;
    });
  }

  async listLocalLeadSearchAreas(
    userId: string,
  ): Promise<LocalLeadSearchAreaRecord[]> {
    return withDemoDb((db) =>
      db.localLeadSearchAreas
        .filter((item) => item.userId === userId)
        .sort((a, b) => b.fetchedAt.localeCompare(a.fetchedAt))
        .map((item) => ({ ...item, bounds: { ...item.bounds } })),
    );
  }

  async recordLocalLeadSearchArea(
    userId: string,
    input: LocalLeadSearchAreaInput,
  ): Promise<LocalLeadSearchAreaRecord> {
    return withDemoDb((db) => {
      const created: LocalLeadSearchAreaRecord = {
        id: randomUUID(),
        userId,
        query: input.query.replace(/\s+/g, " ").trim().toLowerCase(),
        websiteFilter: input.websiteFilter,
        requirePhone: input.requirePhone,
        bounds: { ...input.bounds },
        fetchedAt: now(),
      };
      db.localLeadSearchAreas.push(created);
      return { ...created, bounds: { ...created.bounds } };
    });
  }

  async createLead(
    userId: string,
    postId: string,
    analysisId: string,
  ): Promise<LeadRecord> {
    return withDemoDb((db) => {
      const existing = db.leads.find(
        (item) => item.userId === userId && item.postId === postId,
      );
      if (existing) return { ...existing };
      const timestamp = now();
      const created: LeadRecord = {
        id: randomUUID(),
        userId,
        postId,
        analysisId,
        status: "New",
        notes: "",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.leads.push(created);
      return { ...created };
    });
  }

  async findLeadByPost(
    userId: string,
    postId: string,
  ): Promise<LeadRecord | null> {
    return withDemoDb((db) => {
      const lead = db.leads.find(
        (item) => item.userId === userId && item.postId === postId,
      );
      return lead ? { ...lead } : null;
    });
  }

  async listLeads(userId: string): Promise<LeadListItem[]> {
    return withDemoDb((db) => {
      const items: LeadListItem[] = [];
      for (const lead of db.leads) {
        if (lead.userId !== userId) continue;
        const post = db.posts.find(
          (item) => item.id === lead.postId && item.userId === userId,
        );
        const analysis = db.analyses.find(
          (item) => item.id === lead.analysisId && item.userId === userId,
        );
        if (!post || !analysis) continue;
        items.push({
          ...lead,
          post: { ...post },
          analysis: { ...analysis },
        });
      }
      return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
  }

  async listLeadsPage(
    userId: string,
    query: LeadListPageQuery,
  ): Promise<LeadListPageResult> {
    const page = Math.min(10_000, Math.max(1, Math.floor(query.page || 1)));
    const limit = Math.min(100, Math.max(1, Math.floor(query.limit || 20)));
    const start = (page - 1) * limit;
    return withDemoDb((db) => {
      const items: LeadListItem[] = [];
      for (const lead of db.leads) {
        if (lead.userId !== userId) continue;
        const post = db.posts.find(
          (item) => item.id === lead.postId && item.userId === userId,
        );
        const analysis = db.analyses.find(
          (item) => item.id === lead.analysisId && item.userId === userId,
        );
        if (!post || !analysis) continue;
        items.push({
          ...lead,
          post: { ...post },
          analysis: { ...analysis },
        });
      }
      const allTotal = items.length;
      const filtered = applyLeadFilters(items, {
        status: query.status,
        priority: query.priority,
        category: query.category,
        source: query.source,
        query: query.query,
      }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const paged = filtered.slice(start, start + limit);
      return {
        items: paged,
        page,
        limit,
        total: filtered.length,
        allTotal,
        hasMore: start + paged.length < filtered.length,
      };
    });
  }

  async getLeadDetail(
    userId: string,
    leadId: string,
  ): Promise<LeadDetail | null> {
    return withDemoDb((db) => {
      const lead = db.leads.find(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!lead) return null;
      const post = db.posts.find(
        (item) => item.id === lead.postId && item.userId === userId,
      );
      const analysis = db.analyses.find(
        (item) => item.id === lead.analysisId && item.userId === userId,
      );
      if (!post || !analysis) return null;
      const replies: ReplySuggestionRecord[] = newestFirst(
        db.replies.filter(
          (item) => item.leadId === leadId && item.userId === userId,
        ),
      );
      return {
        ...lead,
        post: { ...post },
        analysis: { ...analysis },
        replies,
      };
    });
  }

  async updateLead(
    userId: string,
    leadId: string,
    patch: { status?: LeadRecord["status"]; notes?: string },
  ): Promise<LeadRecord | null> {
    return withDemoDb((db) => {
      const lead = db.leads.find(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!lead) return null;
      if (patch.status !== undefined) lead.status = patch.status;
      if (patch.notes !== undefined) lead.notes = patch.notes;
      lead.updatedAt = now();
      return { ...lead };
    });
  }

  async deleteLead(userId: string, leadId: string): Promise<boolean> {
    return withDemoDb((db) => {
      const exists = db.leads.some(
        (item) => item.id === leadId && item.userId === userId,
      );
      if (!exists) return false;
      db.leads = db.leads.filter(
        (item) => !(item.id === leadId && item.userId === userId),
      );
      db.replies = db.replies.filter(
        (item) => !(item.leadId === leadId && item.userId === userId),
      );
      return true;
    });
  }

  async createReply(input: CreateReplyInput): Promise<ReplySuggestionRecord> {
    return withDemoDb((db) => {
      const timestamp = now();
      const created: ReplySuggestionRecord = {
        id: randomUUID(),
        ...input,
        sentAt: null,
        remoteReplyId: null,
        sendSource: "manual",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.replies.push(created);
      return { ...created };
    });
  }

  async updateReply(
    userId: string,
    replyId: string,
    content: string,
  ): Promise<ReplySuggestionRecord | null> {
    return withDemoDb((db) => {
      const reply = db.replies.find(
        (item) => item.id === replyId && item.userId === userId,
      );
      if (!reply) return null;
      reply.generatedContent = content;
      reply.updatedAt = now();
      return { ...reply };
    });
  }

  async getReply(
    userId: string,
    replyId: string,
  ): Promise<ReplySuggestionRecord | null> {
    return withDemoDb((db) => {
      const reply = db.replies.find(
        (item) => item.id === replyId && item.userId === userId,
      );
      return reply ? { ...reply } : null;
    });
  }

  async markReplySent(
    userId: string,
    replyId: string,
    input: MarkReplySentInput,
  ): Promise<ReplySuggestionRecord | null> {
    return withDemoDb((db) => {
      const reply = db.replies.find(
        (item) => item.id === replyId && item.userId === userId,
      );
      if (!reply || reply.sentAt) return null;
      reply.generatedContent = input.content;
      reply.sentAt = input.sentAt;
      reply.remoteReplyId = input.remoteReplyId;
      reply.sendSource = input.sendSource;
      reply.updatedAt = input.sentAt;
      return { ...reply };
    });
  }

  async recordAutomationEvent(
    input: RecordAutomationEventInput,
  ): Promise<AutomationEventRecord> {
    return withDemoDb((db) => {
      const created: AutomationEventRecord = {
        id: randomUUID(),
        userId: input.userId,
        kind:
          sanitizeAutomationText(input.kind, 80).replace(/\s+/g, "_") ||
          "automation",
        level: input.level ?? "info",
        message: sanitizeAutomationText(input.message, 240),
        metadata: sanitizeAutomationMetadata(input.metadata),
        createdAt: now(),
      };
      db.automationEvents.push(created);
      const userEvents = db.automationEvents.filter(
        (item) => item.userId === input.userId,
      );
      if (userEvents.length > 2_000) {
        const keep = new Set(
          userEvents.slice(-2_000).map((item) => item.id),
        );
        db.automationEvents = db.automationEvents.filter(
          (item) => item.userId !== input.userId || keep.has(item.id),
        );
      }
      return { ...created };
    });
  }

  async listAutomationEvents(
    userId: string,
    options: ListAutomationEventsOptions = {},
  ): Promise<AutomationEventRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    return withDemoDb((db) =>
      db.automationEvents
        .filter(
          (item) =>
            item.userId === userId &&
            (options.level === undefined || item.level === options.level) &&
            (options.kind === undefined || item.kind === options.kind),
        )
        .sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) ||
            b.id.localeCompare(a.id),
        )
        .slice(offset, offset + limit)
        .map((item) => ({ ...item, metadata: { ...item.metadata } })),
    );
  }

  async countAutomationEvents(
    userId: string,
    options: Pick<ListAutomationEventsOptions, "level" | "kind"> = {},
  ): Promise<number> {
    return withDemoDb(
      (db) =>
        db.automationEvents.filter(
          (item) =>
            item.userId === userId &&
            (options.level === undefined || item.level === options.level) &&
            (options.kind === undefined || item.kind === options.kind),
        ).length,
    );
  }

  async recordAutomationAlert(
    input: RecordAutomationAlertInput,
  ): Promise<AutomationAlertRecord> {
    return withDemoDb((db) => {
      const timestamp = now();
      const alertKey = sanitizeAutomationText(input.alertKey, 160);
      const existing = db.automationAlerts.find(
        (item) => item.userId === input.userId && item.alertKey === alertKey,
      );
      if (existing) {
        existing.severity = input.severity ?? existing.severity;
        existing.title = sanitizeAutomationText(input.title, 160);
        existing.message = sanitizeAutomationText(input.message, 240);
        existing.metadata = sanitizeAutomationMetadata(input.metadata);
        existing.lastSeenAt = timestamp;
        existing.updatedAt = timestamp;
        existing.resolvedAt = null;
        return { ...existing, metadata: { ...existing.metadata } };
      }
      const created: AutomationAlertRecord = {
        id: randomUUID(),
        userId: input.userId,
        alertKey,
        severity: input.severity ?? "warning",
        title: sanitizeAutomationText(input.title, 160),
        message: sanitizeAutomationText(input.message, 240),
        metadata: sanitizeAutomationMetadata(input.metadata),
        firstSeenAt: timestamp,
        lastSeenAt: timestamp,
        resolvedAt: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.automationAlerts.push(created);
      const userAlerts = db.automationAlerts.filter(
        (item) => item.userId === input.userId,
      );
      if (userAlerts.length > 500) {
        const keep = new Set(userAlerts.slice(-500).map((item) => item.id));
        db.automationAlerts = db.automationAlerts.filter(
          (item) => item.userId !== input.userId || keep.has(item.id),
        );
      }
      return { ...created, metadata: { ...created.metadata } };
    });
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
    return withDemoDb((db) =>
      db.automationAlerts
        .filter(
          (item) =>
            item.userId === userId &&
            (options.includeResolved === true || item.resolvedAt === null),
        )
        .sort(
          (a, b) =>
            b.lastSeenAt.localeCompare(a.lastSeenAt) ||
            b.id.localeCompare(a.id),
        )
        .slice(offset, offset + limit)
        .map((item) => ({ ...item, metadata: { ...item.metadata } })),
    );
  }

  async countAutomationAlerts(
    userId: string,
    options: { includeResolved?: boolean } = {},
  ): Promise<number> {
    return withDemoDb(
      (db) =>
        db.automationAlerts.filter(
          (item) =>
            item.userId === userId &&
            (options.includeResolved === true || item.resolvedAt === null),
        ).length,
    );
  }

  async resolveAutomationAlert(
    userId: string,
    alertKey: string,
  ): Promise<boolean> {
    return withDemoDb((db) => {
      const alert = db.automationAlerts.find(
        (item) =>
          item.userId === userId &&
          item.alertKey === alertKey &&
          item.resolvedAt === null,
      );
      if (!alert) return false;
      const timestamp = now();
      alert.resolvedAt = timestamp;
      alert.updatedAt = timestamp;
      return true;
    });
  }

  async claimAutomationReply(
    input: ClaimAutomationReplyInput,
  ): Promise<AutomationReplyClaim | null> {
    return withDemoDb((db) => {
      const existing = db.automationReplyClaims.find(
        (item) =>
          item.userId === input.userId && item.postId === input.postId,
      );
      if (existing) {
        if (existing.status === "sent") return null;
        if (
          existing.leaseExpiresAt !== null &&
          existing.leaseExpiresAt > input.nowIso
        ) {
          return null;
        }
        existing.leadId = input.leadId;
        existing.historyId = input.historyId;
        existing.status = "claimed";
        existing.claimedAt = input.nowIso;
        existing.leaseExpiresAt = input.leaseExpiresAt;
        existing.replyId = null;
        existing.updatedAt = input.nowIso;
        return { ...existing };
      }
      const created: AutomationReplyClaim = {
        userId: input.userId,
        postId: input.postId,
        leadId: input.leadId,
        historyId: input.historyId,
        status: "claimed",
        claimedAt: input.nowIso,
        leaseExpiresAt: input.leaseExpiresAt,
        replyId: null,
        updatedAt: input.nowIso,
      };
      db.automationReplyClaims.push(created);
      return { ...created };
    });
  }

  async completeAutomationReply(
    userId: string,
    postId: string,
    input: { replyId?: string | null } = {},
  ): Promise<void> {
    await withDemoDb((db) => {
      const claim = db.automationReplyClaims.find(
        (item) => item.userId === userId && item.postId === postId,
      );
      if (!claim) return;
      claim.status = "sent";
      if (input.replyId !== undefined) claim.replyId = input.replyId;
      claim.leaseExpiresAt = null;
      claim.updatedAt = now();
    });
  }

  async releaseAutomationReply(
    userId: string,
    postId: string,
  ): Promise<void> {
    await withDemoDb((db) => {
      db.automationReplyClaims = db.automationReplyClaims.filter(
        (item) =>
          !(
            item.userId === userId &&
            item.postId === postId &&
            item.status === "claimed"
          ),
      );
    });
  }

  async getAutomationReplyClaim(
    userId: string,
    postId: string,
  ): Promise<AutomationReplyClaim | null> {
    return withDemoDb((db) => {
      const claim = db.automationReplyClaims.find(
        (item) => item.userId === userId && item.postId === postId,
      );
      return claim ? { ...claim } : null;
    });
  }

  async enqueueAutomationJob(
    input: EnqueueAutomationJobInput,
  ): Promise<AutomationJobRecord> {
    return withDemoDb((db) => {
      const dedupeKey = sanitizeAutomationText(input.dedupeKey, 200);
      const existing = db.automationJobs.find(
        (item) =>
          item.userId === input.userId && item.dedupeKey === dedupeKey,
      );
      if (existing) {
        return { ...existing, payload: { ...existing.payload } };
      }
      const timestamp = now();
      const created: AutomationJobRecord = {
        id: randomUUID(),
        userId: input.userId,
        type: input.type,
        dedupeKey,
        status: "pending",
        attempts: 0,
        maxAttempts: Math.min(
          20,
          Math.max(1, Math.floor(input.maxAttempts ?? 3)),
        ),
        availableAt: input.availableAt ?? timestamp,
        leaseExpiresAt: null,
        lastError: null,
        payload: sanitizeAutomationMetadata(input.payload),
        createdAt: timestamp,
        updatedAt: timestamp,
        completedAt: null,
      };
      db.automationJobs.push(created);
      return { ...created, payload: { ...created.payload } };
    });
  }

  async claimAutomationJob(
    input: ClaimAutomationJobInput,
  ): Promise<AutomationJobRecord | null> {
    return withDemoDb((db) => {
      const types = input.types ? new Set(input.types) : null;
      const candidates = db.automationJobs
        .filter((item) => {
          if (item.userId !== input.userId) return false;
          if (input.jobId !== undefined && item.id !== input.jobId) {
            return false;
          }
          if (types && !types.has(item.type)) return false;
          if (item.status === "pending") {
            return item.availableAt <= input.nowIso;
          }
          if (item.status === "running") {
            return (
              item.leaseExpiresAt !== null &&
              item.leaseExpiresAt <= input.nowIso
            );
          }
          return false;
        })
        .sort(
          (a, b) =>
            a.availableAt.localeCompare(b.availableAt) ||
            a.createdAt.localeCompare(b.createdAt),
        );
      const job = candidates[0];
      if (!job) return null;
      job.status = "running";
      job.attempts += 1;
      job.leaseExpiresAt = input.leaseExpiresAt;
      job.updatedAt = input.nowIso;
      return { ...job, payload: { ...job.payload } };
    });
  }

  async completeAutomationJob(
    userId: string,
    jobId: string,
  ): Promise<AutomationJobRecord | null> {
    return withDemoDb((db) => {
      const job = db.automationJobs.find(
        (item) => item.userId === userId && item.id === jobId,
      );
      if (!job) return null;
      const timestamp = now();
      job.status = "completed";
      job.leaseExpiresAt = null;
      job.lastError = null;
      job.completedAt = timestamp;
      job.updatedAt = timestamp;
      return { ...job, payload: { ...job.payload } };
    });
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
    return withDemoDb((db) => {
      const job = db.automationJobs.find(
        (item) => item.userId === userId && item.id === jobId,
      );
      if (!job) return null;
      const timestamp = input.nowIso ?? now();
      const delayMs =
        input.retryDelayMs ??
        Math.min(3_600_000, 60_000 * 2 ** Math.max(0, job.attempts - 1));
      job.lastError = sanitizeAutomationText(input.error, 240);
      job.leaseExpiresAt = null;
      job.updatedAt = timestamp;
      if (input.deadLetter === true || job.attempts >= job.maxAttempts) {
        job.status = "dead_letter";
      } else {
        job.status = "pending";
        const baseMs = Date.parse(timestamp);
        job.availableAt = new Date(
          (Number.isFinite(baseMs) ? baseMs : Date.now()) +
            Math.max(0, delayMs),
        ).toISOString();
      }
      return { ...job, payload: { ...job.payload } };
    });
  }

  async retryAutomationJob(
    userId: string,
    jobId: string,
    nowIso?: string,
  ): Promise<AutomationJobRecord | null> {
    return withDemoDb((db) => {
      const job = db.automationJobs.find(
        (item) => item.userId === userId && item.id === jobId,
      );
      if (!job) return null;
      const timestamp = nowIso ?? now();
      job.status = "pending";
      job.attempts = 0;
      job.availableAt = timestamp;
      job.leaseExpiresAt = null;
      job.lastError = null;
      job.completedAt = null;
      job.updatedAt = timestamp;
      return { ...job, payload: { ...job.payload } };
    });
  }

  async listAutomationJobs(
    userId: string,
    options: ListAutomationJobsOptions = {},
  ): Promise<AutomationJobRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    return withDemoDb((db) =>
      db.automationJobs
        .filter(
          (item) =>
            item.userId === userId &&
            (options.status === undefined || item.status === options.status) &&
            (options.type === undefined || item.type === options.type),
        )
        .sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) ||
            b.id.localeCompare(a.id),
        )
        .slice(offset, offset + limit)
        .map((item) => ({ ...item, payload: { ...item.payload } })),
    );
  }

  async countAutomationJobs(
    userId: string,
    status?: AutomationJobRecord["status"],
  ): Promise<number> {
    return withDemoDb(
      (db) =>
        db.automationJobs.filter(
          (item) =>
            item.userId === userId &&
            (status === undefined || item.status === status),
        ).length,
    );
  }

  async recoverOrphanedAutomationJobs(
    userId: string,
    input: RecoverOrphanedAutomationJobsInput = {},
  ): Promise<RecoverOrphanedAutomationJobsResult> {
    return withDemoDb((db) => {
      const timestamp = input.nowIso ?? now();
      const nowMs = Date.parse(timestamp);
      const effectiveNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
      const limit = Math.min(200, Math.max(1, Math.floor(input.limit ?? 100)));
      const orphaned = db.automationJobs
        .filter(
          (job) =>
            job.userId === userId &&
            isOrphanedAutomationJob(job, {
              nowMs: effectiveNowMs,
              stalePendingMs: input.stalePendingMs,
            }),
        )
        .sort(
          (a, b) =>
            a.createdAt.localeCompare(b.createdAt) ||
            a.id.localeCompare(b.id),
        )
        .slice(0, limit);
      const result: RecoverOrphanedAutomationJobsResult = {
        requeued: 0,
        deadLettered: 0,
        cleaned: 0,
        analysisJobs: [],
      };
      for (const job of orphaned) {
        job.leaseExpiresAt = null;
        job.updatedAt = timestamp;
        if (job.type === "discovery") {
          // An old discovery job belongs to a superseded hour; mark it done so
          // it stops looking like stuck work.
          job.status = "completed";
          job.completedAt = timestamp;
          job.lastError = null;
          result.cleaned += 1;
          continue;
        }
        if (job.attempts >= job.maxAttempts) {
          job.status = "dead_letter";
          job.lastError =
            job.lastError ??
            "Recovered after its lease expired with no attempts remaining.";
          result.deadLettered += 1;
          continue;
        }
        job.status = "pending";
        job.availableAt = timestamp;
        job.completedAt = null;
        result.requeued += 1;
        if (job.type === "analysis") {
          result.analysisJobs.push({
            ...job,
            payload: { ...job.payload },
          });
        }
      }
      return result;
    });
  }

  async upsertReplyOutcome(
    input: UpsertReplyOutcomeInput,
  ): Promise<ReplyOutcomeRecord> {
    return withDemoDb((db) => {
      const timestamp = now();
      const existing = db.replyOutcomes.find(
        (item) =>
          item.userId === input.userId && item.replyId === input.replyId,
      );
      const reply = db.replies.find(
        (item) => item.id === input.replyId && item.userId === input.userId,
      );
      const lead = db.leads.find(
        (item) => item.id === input.leadId && item.userId === input.userId,
      );
      const analysis = lead
        ? db.analyses.find(
            (item) =>
              item.id === lead.analysisId && item.userId === input.userId,
          )
        : undefined;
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
        sentAt:
          input.sentAt !== undefined
            ? input.sentAt
            : existing?.sentAt ?? reply?.sentAt ?? null,
        evaluation,
        rejectionReason:
          evaluation === "good" && input.rejectionReason === undefined
            ? null
            : rejectionReason,
        rejectionNotes:
          input.rejectionNotes !== undefined
            ? input.rejectionNotes
              ? sanitizeAutomationText(input.rejectionNotes)
              : null
            : evaluation === "good" && input.rejectionReason === undefined
              ? null
              : existing?.rejectionNotes ?? null,
        modelProvider:
          sanitizeAutomationText(
            input.modelProvider ??
              existing?.modelProvider ??
              reply?.modelProvider ??
              "unknown",
            80,
          ) || "unknown",
        promptVersion:
          input.promptVersion !== undefined
            ? input.promptVersion
            : existing?.promptVersion ?? analysis?.promptVersion ?? null,
        leadScore:
          input.leadScore !== undefined
            ? input.leadScore
            : existing?.leadScore ?? analysis?.score ?? null,
        leadCategory:
          input.leadCategory !== undefined
            ? input.leadCategory
            : existing?.leadCategory ?? analysis?.classification ?? null,
      };
      if (existing) {
        Object.assign(existing, next, { updatedAt: timestamp });
        return { ...existing };
      }
      const created: ReplyOutcomeRecord = {
        id: randomUUID(),
        userId: input.userId,
        replyId: input.replyId,
        leadId: input.leadId,
        ...next,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      db.replyOutcomes.push(created);
      return { ...created };
    });
  }

  async getReplyOutcome(
    userId: string,
    replyId: string,
  ): Promise<ReplyOutcomeRecord | null> {
    return withDemoDb((db) => {
      const outcome = db.replyOutcomes.find(
        (item) => item.userId === userId && item.replyId === replyId,
      );
      return outcome ? { ...outcome } : null;
    });
  }

  async listReplyOutcomes(
    userId: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<ReplyOutcomeRecord[]> {
    const limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    return withDemoDb((db) =>
      db.replyOutcomes
        .filter((item) => item.userId === userId)
        .sort(
          (a, b) =>
            b.createdAt.localeCompare(a.createdAt) ||
            b.id.localeCompare(a.id),
        )
        .slice(offset, offset + limit)
        .map((item) => ({ ...item })),
    );
  }

  async countReplyOutcomes(userId: string): Promise<number> {
    return withDemoDb(
      (db) => db.replyOutcomes.filter((item) => item.userId === userId).length,
    );
  }

  async deleteWorkspaceData(userId: string): Promise<void> {
    await withDemoDb((db) => {
      db.automationEvents = db.automationEvents.filter(
        (item) => item.userId !== userId,
      );
      db.automationAlerts = db.automationAlerts.filter(
        (item) => item.userId !== userId,
      );
      db.automationReplyClaims = db.automationReplyClaims.filter(
        (item) => item.userId !== userId,
      );
      db.automationJobs = db.automationJobs.filter(
        (item) => item.userId !== userId,
      );
      db.replyOutcomes = db.replyOutcomes.filter(
        (item) => item.userId !== userId,
      );
      db.connectedAccounts = db.connectedAccounts.filter(
        (item) => item.userId !== userId,
      );
      db.threadsHomeFeedCookies = db.threadsHomeFeedCookies.filter(
        (item) => item.userId !== userId,
      );
      db.searchHistory = db.searchHistory.filter(
        (item) => item.userId !== userId,
      );
      db.searchHistoryResults = db.searchHistoryResults.filter(
        (item) => item.userId !== userId,
      );
      db.replies = db.replies.filter((item) => item.userId !== userId);
      db.leads = db.leads.filter((item) => item.userId !== userId);
      db.analyses = db.analyses.filter((item) => item.userId !== userId);
      db.posts = db.posts.filter((item) => item.userId !== userId);
      db.learningProfiles = db.learningProfiles.filter(
        (item) => item.userId !== userId,
      );
      db.searchSchedules = db.searchSchedules.filter(
        (item) => item.userId !== userId,
      );
      db.searchScheduleRuns = db.searchScheduleRuns.filter(
        (item) => item.userId !== userId,
      );
      db.localLeads = db.localLeads.filter(
        (item) => item.userId !== userId,
      );
      db.localLeadSearchAreas = db.localLeadSearchAreas.filter(
        (item) => item.userId !== userId,
      );
    });
  }
}
