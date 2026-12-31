import "server-only";
import { ApiError } from "@/lib/api";
import { normalizeLearnedPreferences } from "@/lib/learning";
import type {
  AutomationAlertRecord,
  AutomationEventRecord,
  AutomationJobRecord,
  AutomationSentReply,
  ConnectedAccount,
  LeadDetail,
  LeadListItem,
  LocalBusinessLeadRecord,
  ReplyOutcomeRecord,
  SearchHistoryRecord,
  SearchResultItem,
  SearchSchedule,
  SearchScheduleRun,
  User,
  UserLearningProfile,
} from "@/lib/domain";
import {
  isNotFoundApiError,
  engineData,
} from "@/lib/engine-api";
import type {
  DataStore,
  LeadDashboardSummary,
  LeadListPageQuery,
  LeadListPageResult,
  ListAutomationSentRepliesOptions,
  LocalLeadListQuery,
  LocalLeadPageResult,
  SearchHistoryDetail,
  SearchHistoryPageResult,
  SearchResultListQuery,
  SearchResultPageResult,
} from "./types";

type PagedItems<T> = {
  items?: T[];
  total?: number;
  allTotal?: number;
  page?: number;
  limit?: number;
  hasMore?: boolean;
};

type SentRepliesCounts = {
  all: number;
  hourly: number;
  manual: number;
};

type RawConnection = {
  provider?: string;
  providerUserId?: string;
  username?: string;
  tokenExpiresAt?: string | null;
  connectionStatus?: string;
};

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function clampOffset(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function clampText(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined;
  return value.slice(0, max);
}

/**
 * DataStore backed by the same-origin Rust engine API. Only server-rendered
 * page reads and service lookups are bridged here; mutations are performed by
 * the browser calling the engine through the Next.js `/api/*` rewrite.
 */
export class EngineStore implements DataStore {
  // Request-scoped in-flight response sharing. Server components issue several
  // derived reads in one Promise.all (page rows, latest row, counts); these
  // caches let all of them reuse a single Worker request instead of paying
  // another cross-region round trip per derived value.
  private scheduleRunsPromise: Promise<{
    items: SearchScheduleRun[];
    total: number;
  }> | null = null;
  private sentRepliesCountsPromise: Promise<SentRepliesCounts | null> | null =
    null;
  private eventTotals = new Map<string, Promise<number>>();
  private jobTotals = new Map<string, Promise<number>>();

  private unavailable(): Promise<never> {
    return Promise.reject(
      new ApiError(
        "ENGINE_STORE_UNAVAILABLE",
        "This operation is not available in engine mode.",
        501,
      ),
    );
  }

  async getUser(_userId: string): Promise<User | null> {
    const data = await engineData<{ user: User | null }>("/api/auth/me");
    return data.user ?? null;
  }

  async updateUserFullName(
    _userId: string,
    fullName: string,
  ): Promise<User | null> {
    const data = await engineData<{ user: User | null }>("/api/profile", {
      method: "PATCH",
      body: { fullName },
    });
    return data.user ?? null;
  }

  async getConnection(
    userId: string,
    _provider: "threads",
  ): Promise<ConnectedAccount | null> {
    const data = await engineData<{ connection: RawConnection | null }>(
      "/api/connection",
    );
    if (!data.connection) return null;
    const raw = data.connection;
    const status =
      raw.connectionStatus === "expired" ||
      raw.connectionStatus === "disconnected"
        ? raw.connectionStatus
        : "connected";
    return {
      id: "",
      userId,
      provider: "threads",
      providerUserId: raw.providerUserId ?? "",
      username: raw.username ?? "",
      // Sanitized bridge response: never exposes or decrypts token material.
      accessTokenEncrypted: "",
      tokenExpiresAt: raw.tokenExpiresAt ?? null,
      connectionStatus: status,
      createdAt: "",
      updatedAt: "",
    };
  }

  saveConnection(): ReturnType<DataStore["saveConnection"]> {
    return this.unavailable();
  }
  setConnectionStatus(): Promise<void> {
    return this.unavailable();
  }
  deleteConnection(): Promise<void> {
    return this.unavailable();
  }
  getThreadsHomeFeedCookie(): ReturnType<DataStore["getThreadsHomeFeedCookie"]> {
    return this.unavailable();
  }
  saveThreadsHomeFeedCookie(): ReturnType<DataStore["saveThreadsHomeFeedCookie"]> {
    return this.unavailable();
  }
  deleteThreadsHomeFeedCookie(): Promise<void> {
    return this.unavailable();
  }
  createSearchHistory(): ReturnType<DataStore["createSearchHistory"]> {
    return this.unavailable();
  }

  async listSearchHistory(
    _userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchHistoryRecord[]> {
    const safeLimit = Math.max(1, Math.floor(limit) || 1);
    const safeOffset = Math.max(0, Math.floor(offset) || 0);
    if (safeLimit <= 100 && safeOffset % safeLimit === 0) {
      const page = Math.floor(safeOffset / safeLimit) + 1;
      const data = await engineData<PagedItems<SearchHistoryRecord>>(
        "/api/search-history",
        { searchParams: { page, limit: safeLimit } },
      );
      return data.items ?? [];
    }
    const collected: SearchHistoryRecord[] = [];
    let total = 0;
    const pageSize = 100;
    for (let page = 1; page <= 10_000; page += 1) {
      const data = await engineData<PagedItems<SearchHistoryRecord>>(
        "/api/search-history",
        { searchParams: { page, limit: pageSize } },
      );
      total = data.total ?? 0;
      const batch = data.items ?? [];
      collected.push(...batch);
      if (
        batch.length < pageSize ||
        page * pageSize >= total ||
        collected.length >= safeOffset + safeLimit
      ) {
        break;
      }
    }
    return collected.slice(safeOffset, safeOffset + safeLimit);
  }

  async listSearchHistoryPage(
    _userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchHistoryPageResult> {
    const safeLimit = clampInt(limit, 20, 1, 100);
    const safeOffset = clampOffset(offset);
    const page = Math.floor(safeOffset / safeLimit) + 1;
    const data = await engineData<PagedItems<SearchHistoryRecord>>(
      "/api/search-history",
      { searchParams: { page, limit: safeLimit } },
    );
    const items = data.items ?? [];
    const total = data.total ?? 0;
    return {
      items,
      total,
      hasMore:
        typeof data.hasMore === "boolean" ? data.hasMore : page * safeLimit < total,
    };
  }

  async countSearchHistory(_userId: string): Promise<number> {
    const data = await engineData<PagedItems<SearchHistoryRecord>>(
      "/api/search-history",
      { searchParams: { page: 1, limit: 1 } },
    );
    return data.total ?? 0;
  }

  async getSearchHistory(
    _userId: string,
    historyId: string,
  ): Promise<SearchHistoryRecord | null> {
    try {
      const data = await engineData<{ history: SearchHistoryRecord }>(
        `/api/search-history/${encodeURIComponent(historyId)}`,
      );
      return data.history ?? null;
    } catch (error) {
      if (isNotFoundApiError(error)) return null;
      throw error;
    }
  }

  async getSearchHistoryDetail(
    _userId: string,
    historyId: string,
  ): Promise<SearchHistoryDetail | null> {
    try {
      const data = await engineData<SearchHistoryDetail>(
        `/api/search-history/${encodeURIComponent(historyId)}`,
      );
      if (!data.history) return null;
      return { history: data.history, items: data.items ?? [] };
    } catch (error) {
      if (isNotFoundApiError(error)) return null;
      throw error;
    }
  }

  findLatestActiveSearchHistory(): ReturnType<
    DataStore["findLatestActiveSearchHistory"]
  > {
    return this.unavailable();
  }
  updateSearchHistory(): ReturnType<DataStore["updateSearchHistory"]> {
    return this.unavailable();
  }
  setSearchHistoryResults(): Promise<void> {
    return this.unavailable();
  }

  async getSearchHistoryResults(
    _userId: string,
    historyId: string,
  ): Promise<SearchResultItem[]> {
    try {
      const data = await engineData<{ items: SearchResultItem[] }>(
        `/api/search-history/${encodeURIComponent(historyId)}`,
      );
      return data.items ?? [];
    } catch (error) {
      if (isNotFoundApiError(error)) return [];
      throw error;
    }
  }

  async listSearchHistoryResultsPage(
    _userId: string,
    historyId: string,
    query: SearchResultListQuery,
  ): Promise<SearchResultPageResult | null> {
    try {
      const page = clampInt(query.page, 1, 1, 10_000);
      const limit = clampInt(query.limit, 10, 1, 50);
      const data = await engineData<
        Partial<SearchResultPageResult> & { items?: SearchResultItem[] }
      >(`/api/search-history/${encodeURIComponent(historyId)}`, {
        searchParams: {
          page,
          limit,
          categories: query.categories?.join(",") || undefined,
        },
      });
      const items = data.items ?? [];
      return {
        items,
        page: data.page ?? page,
        limit: data.limit ?? limit,
        total: data.total ?? items.length,
        unfilteredTotal: data.unfilteredTotal ?? data.total ?? items.length,
        hasMore:
          typeof data.hasMore === "boolean"
            ? data.hasMore
            : (page - 1) * limit + items.length < (data.total ?? items.length),
        categoryCounts: data.categoryCounts ?? [],
        metrics: data.metrics ?? {
          total: data.unfilteredTotal ?? 0,
          completed: 0,
          failed: 0,
          pending: 0,
          running: 0,
          skipped: 0,
          attempts: 0,
          rateLimited: 0,
          heuristic: 0,
        },
      };
    } catch (error) {
      if (isNotFoundApiError(error)) return null;
      throw error;
    }
  }

  async findSearchResultHistoryLinks(
    _userId: string,
    historyIds: string[],
    postIds: string[],
  ): Promise<Array<{ historyId: string; postId: string }>> {
    if (historyIds.length === 0 || postIds.length === 0) return [];
    const data = await engineData<{
      items?: Array<{ historyId: string; postId: string }>;
    }>("/api/search-history/links", {
      searchParams: {
        historyIds: historyIds.join(","),
        postIds: postIds.join(","),
      },
    });
    return data.items ?? [];
  }

  updateSearchResultStatus(): Promise<void> {
    return this.unavailable();
  }
  claimNextSearchResultAnalysis(): ReturnType<
    DataStore["claimNextSearchResultAnalysis"]
  > {
    return this.unavailable();
  }
  findSeenExternalPostIds(): ReturnType<DataStore["findSeenExternalPostIds"]> {
    return this.unavailable();
  }
  markPostsSeen(): Promise<void> {
    return this.unavailable();
  }
  deleteSearchHistory(): ReturnType<DataStore["deleteSearchHistory"]> {
    return this.unavailable();
  }
  upsertLocalLeads(): ReturnType<DataStore["upsertLocalLeads"]> {
    return this.unavailable();
  }

  async listLocalLeads(_userId: string): Promise<LocalBusinessLeadRecord[]> {
    const data = await engineData<{ items: LocalBusinessLeadRecord[] }>(
      "/api/local-leads",
    );
    return data.items ?? [];
  }

  async listLocalLeadsPage(
    _userId: string,
    query: LocalLeadListQuery,
  ): Promise<LocalLeadPageResult> {
    const page = clampInt(query.page, 1, 1, 10_000);
    const limit = clampInt(query.limit, 15, 1, 100);
    const data = await engineData<Partial<LocalLeadPageResult>>(
      "/api/local-leads",
      {
        searchParams: {
          page,
          limit,
          status: query.websiteStatus,
          contact: query.contact,
          q: clampText(query.query?.trim(), 100),
          sort: query.sort,
          placeIds:
            query.placeIds !== undefined
              ? query.placeIds.join(",")
              : undefined,
        },
      },
    );
    const items = data.items ?? [];
    const total = data.total ?? items.length;
    const scopeTotal = data.scopeTotal ?? total;
    return {
      items,
      page: data.page ?? page,
      limit: data.limit ?? limit,
      total,
      scopeTotal,
      hasMore:
        typeof data.hasMore === "boolean"
          ? data.hasMore
          : (page - 1) * limit + items.length < total,
      statusCounts: data.statusCounts ?? {
        all: scopeTotal,
        NO_WEBSITE: 0,
        SOCIAL_ONLY: 0,
        HAS_WEBSITE: 0,
      },
      contactCounts: data.contactCounts ?? {
        all: scopeTotal,
        contacted: 0,
        uncontacted: scopeTotal,
      },
    };
  }

  async listContactedLocalLeads(
    userId: string,
  ): Promise<LocalBusinessLeadRecord[]> {
    const leads = await this.listLocalLeads(userId);
    return leads.filter((lead) => lead.contacted);
  }

  updateLocalLeadContacted(): ReturnType<
    DataStore["updateLocalLeadContacted"]
  > {
    return this.unavailable();
  }
  deleteLocalLead(): ReturnType<DataStore["deleteLocalLead"]> {
    return this.unavailable();
  }
  listLocalLeadSearchAreas(): ReturnType<
    DataStore["listLocalLeadSearchAreas"]
  > {
    return this.unavailable();
  }
  recordLocalLeadSearchArea(): ReturnType<
    DataStore["recordLocalLeadSearchArea"]
  > {
    return this.unavailable();
  }
  upsertPost(): ReturnType<DataStore["upsertPost"]> {
    return this.unavailable();
  }
  getPost(): ReturnType<DataStore["getPost"]> {
    return this.unavailable();
  }
  upsertAnalysis(): ReturnType<DataStore["upsertAnalysis"]> {
    return this.unavailable();
  }
  getAnalysis(): ReturnType<DataStore["getAnalysis"]> {
    return this.unavailable();
  }
  getAnalysisByPost(): ReturnType<DataStore["getAnalysisByPost"]> {
    return this.unavailable();
  }
  setAnalysisFeedback(): ReturnType<DataStore["setAnalysisFeedback"]> {
    return this.unavailable();
  }
  listFeedbackExamples(): ReturnType<DataStore["listFeedbackExamples"]> {
    return this.unavailable();
  }

  async getUserLearningProfile(
    _userId: string,
  ): Promise<UserLearningProfile | null> {
    const data = await engineData<{ profile: UserLearningProfile | null }>(
      "/api/learning-profile",
    );
    if (!data.profile) return null;
    return {
      ...data.profile,
      preferences: normalizeLearnedPreferences(data.profile.preferences),
    };
  }

  saveUserLearningProfile(): ReturnType<DataStore["saveUserLearningProfile"]> {
    return this.unavailable();
  }
  listUserIdsWithFeedback(): ReturnType<DataStore["listUserIdsWithFeedback"]> {
    return this.unavailable();
  }

  async getSearchSchedule(_userId: string): Promise<SearchSchedule | null> {
    const data = await engineData<{ schedule: SearchSchedule | null }>(
      "/api/schedule",
    );
    return data.schedule ?? null;
  }

  saveSearchSchedule(): ReturnType<DataStore["saveSearchSchedule"]> {
    return this.unavailable();
  }
  updateSearchScheduleRun(): ReturnType<DataStore["updateSearchScheduleRun"]> {
    return this.unavailable();
  }
  listEnabledSearchSchedules(): ReturnType<
    DataStore["listEnabledSearchSchedules"]
  > {
    return this.unavailable();
  }
  createSearchScheduleRun(): ReturnType<DataStore["createSearchScheduleRun"]> {
    return this.unavailable();
  }
  updateSearchScheduleRunRecord(): ReturnType<
    DataStore["updateSearchScheduleRunRecord"]
  > {
    return this.unavailable();
  }

  private scheduleRunsFirstPage(): Promise<{
    items: SearchScheduleRun[];
    total: number;
  }> {
    if (!this.scheduleRunsPromise) {
      this.scheduleRunsPromise = engineData<
        PagedItems<SearchScheduleRun>
      >("/api/schedule/runs", {
        searchParams: { limit: 20, offset: 0 },
      })
        .then((data) => ({
          items: data.items ?? [],
          total: data.total ?? 0,
        }))
        .catch((error) => {
          this.scheduleRunsPromise = null;
          throw error;
        });
    }
    return this.scheduleRunsPromise;
  }

  async listSearchScheduleRuns(
    _userId: string,
    limit = 20,
    offset = 0,
  ): Promise<SearchScheduleRun[]> {
    const safeLimit = clampInt(limit, 20, 1, 100);
    const safeOffset = clampOffset(offset);
    if (safeOffset === 0 && safeLimit <= 20) {
      const data = await this.scheduleRunsFirstPage();
      return data.items.slice(0, safeLimit);
    }
    const data = await engineData<PagedItems<SearchScheduleRun>>(
      "/api/schedule/runs",
      {
        searchParams: {
          limit: safeLimit,
          offset: safeOffset,
        },
      },
    );
    return data.items ?? [];
  }

  async countSearchScheduleRuns(_userId: string): Promise<number> {
    const data = await this.scheduleRunsFirstPage();
    return data.total;
  }

  countSearchHistoryAutomationOutcomes(): ReturnType<
    DataStore["countSearchHistoryAutomationOutcomes"]
  > {
    return this.unavailable();
  }

  async listAutomationSentReplies(
    _userId: string,
    options: ListAutomationSentRepliesOptions = {},
  ): Promise<AutomationSentReply[]> {
    const request = engineData<
      PagedItems<AutomationSentReply> & { counts?: Partial<SentRepliesCounts> }
    >("/api/automation/sent-replies", {
      searchParams: {
        trigger: options.trigger ?? "all",
        limit: clampInt(options.limit, 10, 1, 100),
        offset: clampOffset(options.offset),
      },
    });
    this.sentRepliesCountsPromise = request
      .then((data) => {
        if (!data.counts) return null;
        const all = data.counts.all ?? data.total ?? 0;
        return {
          all,
          hourly: data.counts.hourly ?? 0,
          manual: data.counts.manual ?? 0,
        };
      })
      .catch(() => null);
    const data = await request;
    return data.items ?? [];
  }

  async countAutomationSentReplies(
    _userId: string,
    trigger: ListAutomationSentRepliesOptions["trigger"] = "all",
  ): Promise<number> {
    if (this.sentRepliesCountsPromise) {
      const counts = await this.sentRepliesCountsPromise;
      if (counts) {
        if (trigger === "hourly") return counts.hourly;
        if (trigger === "manual") return counts.manual;
        return counts.all;
      }
    }
    const data = await engineData<PagedItems<AutomationSentReply>>(
      "/api/automation/sent-replies",
      {
        searchParams: {
          trigger: trigger ?? "all",
          limit: 1,
          offset: 0,
        },
      },
    );
    return data.total ?? 0;
  }

  countAutomationSentRepliesSince(): ReturnType<
    DataStore["countAutomationSentRepliesSince"]
  > {
    return this.unavailable();
  }
  createLead(): ReturnType<DataStore["createLead"]> {
    return this.unavailable();
  }
  findLeadByPost(): ReturnType<DataStore["findLeadByPost"]> {
    return this.unavailable();
  }

  async listLeads(_userId: string): Promise<LeadListItem[]> {
    const items: LeadListItem[] = [];
    const limit = 100;
    for (let page = 1; page <= 10_000; page += 1) {
      const data = await engineData<
        PagedItems<LeadListItem> & { hasMore?: boolean }
      >("/api/leads", { searchParams: { page, limit } });
      const batch = data.items ?? [];
      items.push(...batch);
      if (!data.hasMore || batch.length === 0) break;
    }
    return items;
  }

  async getLeadDashboardSummary(
    _userId: string,
  ): Promise<LeadDashboardSummary> {
    const data = await engineData<LeadDashboardSummary>("/api/dashboard");
    return {
      total: data.total ?? 0,
      highPriority: data.highPriority ?? 0,
      inProgress: data.inProgress ?? 0,
      converted: data.converted ?? 0,
      statusCounts: data.statusCounts ?? {},
      priorityCounts: data.priorityCounts ?? {},
      categoryCounts: data.categoryCounts ?? {},
      recentLeads: data.recentLeads ?? [],
    };
  }

  async listLeadsPage(
    _userId: string,
    query: LeadListPageQuery,
  ): Promise<LeadListPageResult> {
    const page = clampInt(query.page, 1, 1, 10_000);
    const limit = clampInt(query.limit, 20, 1, 100);
    const data = await engineData<PagedItems<LeadListItem>>("/api/leads", {
      searchParams: {
        page,
        limit,
        q: clampText(query.query?.trim(), 100),
        status: query.status,
        priority: query.priority,
        category: query.category,
        source: query.source,
      },
    });
    const items = data.items ?? [];
    const total = typeof data.total === "number" ? data.total : items.length;
    return {
      items,
      page: data.page ?? page,
      limit: data.limit ?? limit,
      total,
      allTotal: data.allTotal,
      hasMore:
        typeof data.hasMore === "boolean"
          ? data.hasMore
          : (page - 1) * limit + items.length < total,
    };
  }

  async getLeadDetail(
    _userId: string,
    leadId: string,
  ): Promise<LeadDetail | null> {
    try {
      const data = await engineData<{ lead: LeadDetail }>(
        `/api/leads/${encodeURIComponent(leadId)}`,
      );
      return data.lead ?? null;
    } catch (error) {
      if (isNotFoundApiError(error)) return null;
      throw error;
    }
  }

  updateLead(): ReturnType<DataStore["updateLead"]> {
    return this.unavailable();
  }
  deleteLead(): ReturnType<DataStore["deleteLead"]> {
    return this.unavailable();
  }
  createReply(): ReturnType<DataStore["createReply"]> {
    return this.unavailable();
  }
  updateReply(): ReturnType<DataStore["updateReply"]> {
    return this.unavailable();
  }
  getReply(): ReturnType<DataStore["getReply"]> {
    return this.unavailable();
  }
  markReplySent(): ReturnType<DataStore["markReplySent"]> {
    return this.unavailable();
  }
  recordAutomationEvent(): ReturnType<DataStore["recordAutomationEvent"]> {
    return this.unavailable();
  }

  private eventFilterKey(
    options: Parameters<DataStore["countAutomationEvents"]>[1] = {},
  ): string {
    return `${clampText(options?.level, 20) ?? ""}|${clampText(options?.kind, 80) ?? ""}`;
  }

  async listAutomationEvents(
    _userId: string,
    options: Parameters<DataStore["listAutomationEvents"]>[1] = {},
  ): Promise<AutomationEventRecord[]> {
    const request = engineData<PagedItems<AutomationEventRecord>>(
      "/api/automation/events",
      {
        searchParams: {
          limit: clampInt(options?.limit, 20, 1, 200),
          offset: clampOffset(options?.offset),
          level: clampText(options?.level, 20),
          kind: clampText(options?.kind, 80),
        },
      },
    );
    const key = this.eventFilterKey(options);
    this.eventTotals.set(
      key,
      request.then((data) => data.total ?? 0).catch(() => 0),
    );
    const data = await request;
    return data.items ?? [];
  }

  async countAutomationEvents(
    _userId: string,
    options: Parameters<DataStore["countAutomationEvents"]>[1] = {},
  ): Promise<number> {
    const key = this.eventFilterKey(options);
    const cached = this.eventTotals.get(key);
    if (cached) return cached;
    const data = await engineData<PagedItems<AutomationEventRecord>>(
      "/api/automation/events",
      {
        searchParams: {
          limit: 1,
          offset: 0,
          level: clampText(options?.level, 20),
          kind: clampText(options?.kind, 80),
        },
      },
    );
    return data.total ?? 0;
  }

  recordAutomationAlert(): ReturnType<DataStore["recordAutomationAlert"]> {
    return this.unavailable();
  }

  async listAutomationAlerts(
    _userId: string,
    options: {
      includeResolved?: boolean;
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<AutomationAlertRecord[]> {
    const data = await engineData<PagedItems<AutomationAlertRecord>>(
      "/api/automation/alerts",
      {
        searchParams: {
          limit: clampInt(options?.limit, 20, 1, 200),
          offset: clampOffset(options?.offset),
          includeResolved: options?.includeResolved ? "true" : undefined,
        },
      },
    );
    return data.items ?? [];
  }

  async countAutomationAlerts(
    _userId: string,
    options: { includeResolved?: boolean } = {},
  ): Promise<number> {
    const data = await engineData<PagedItems<AutomationAlertRecord>>(
      "/api/automation/alerts",
      {
        searchParams: {
          limit: 1,
          offset: 0,
          includeResolved: options?.includeResolved ? "true" : undefined,
        },
      },
    );
    return data.total ?? 0;
  }

  resolveAutomationAlert(): ReturnType<DataStore["resolveAutomationAlert"]> {
    return this.unavailable();
  }
  claimAutomationReply(): ReturnType<DataStore["claimAutomationReply"]> {
    return this.unavailable();
  }
  completeAutomationReply(): Promise<void> {
    return this.unavailable();
  }
  releaseAutomationReply(): Promise<void> {
    return this.unavailable();
  }
  getAutomationReplyClaim(): ReturnType<
    DataStore["getAutomationReplyClaim"]
  > {
    return this.unavailable();
  }
  enqueueAutomationJob(): ReturnType<DataStore["enqueueAutomationJob"]> {
    return this.unavailable();
  }
  claimAutomationJob(): ReturnType<DataStore["claimAutomationJob"]> {
    return this.unavailable();
  }
  completeAutomationJob(): ReturnType<DataStore["completeAutomationJob"]> {
    return this.unavailable();
  }
  failAutomationJob(): ReturnType<DataStore["failAutomationJob"]> {
    return this.unavailable();
  }
  retryAutomationJob(): ReturnType<DataStore["retryAutomationJob"]> {
    return this.unavailable();
  }

  async listAutomationJobs(
    _userId: string,
    options: Parameters<DataStore["listAutomationJobs"]>[1] = {},
  ): Promise<AutomationJobRecord[]> {
    const request = engineData<PagedItems<AutomationJobRecord>>(
      "/api/automation/jobs",
      {
        searchParams: {
          limit: clampInt(options?.limit, 50, 1, 200),
          offset: clampOffset(options?.offset),
          status: options?.status,
          type: options?.type,
        },
      },
    );
    if (!options?.type) {
      const key = `${options?.status ?? "all"}|`;
      this.jobTotals.set(
        key,
        request.then((data) => data.total ?? 0).catch(() => 0),
      );
    }
    const data = await request;
    return data.items ?? [];
  }

  async countAutomationJobs(
    _userId: string,
    status?: Parameters<DataStore["countAutomationJobs"]>[1],
  ): Promise<number> {
    const key = `${status ?? "all"}|`;
    const cached = this.jobTotals.get(key);
    if (cached) return cached;
    const data = await engineData<PagedItems<AutomationJobRecord>>(
      "/api/automation/jobs",
      { searchParams: { limit: 1, offset: 0, status } },
    );
    return data.total ?? 0;
  }

  recoverOrphanedAutomationJobs(): ReturnType<
    DataStore["recoverOrphanedAutomationJobs"]
  > {
    return this.unavailable();
  }
  upsertReplyOutcome(): ReturnType<DataStore["upsertReplyOutcome"]> {
    return this.unavailable();
  }
  getReplyOutcome(): ReturnType<DataStore["getReplyOutcome"]> {
    return this.unavailable();
  }

  async listReplyOutcomes(
    _userId: string,
    options: { limit?: number; offset?: number } = {},
  ): Promise<ReplyOutcomeRecord[]> {
    const data = await engineData<PagedItems<ReplyOutcomeRecord>>(
      "/api/reply-outcomes",
      {
        searchParams: {
          limit: clampInt(options?.limit, 50, 1, 200),
          offset: clampOffset(options?.offset),
        },
      },
    );
    return data.items ?? [];
  }

  async countReplyOutcomes(_userId: string): Promise<number> {
    const data = await engineData<PagedItems<ReplyOutcomeRecord>>(
      "/api/reply-outcomes",
      { searchParams: { limit: 1, offset: 0 } },
    );
    return data.total ?? 0;
  }

  async deleteWorkspaceData(_userId: string): Promise<void> {
    await engineData<{ deleted: boolean }>("/api/workspace/data", {
      method: "DELETE",
    });
  }
}
