import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import {
  AuthorizedDataConnector,
  emptyConnectorStatus,
  type ConnectorPost,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "@/lib/connectors/types";
import { encryptSecret } from "@/lib/crypto";
import type { DataSource, SearchSchedule } from "@/lib/domain";
import { isWithinWibDateRange } from "@/lib/search-date-range";
import {
  runScheduledAnalysisQueue,
  runScheduledSearches,
  runSearchSchedule,
} from "@/lib/services/scheduler";
import {
  processSearchAnalysisBatch,
  runSearch,
} from "@/lib/services/search";
import { DemoStore } from "@/lib/store/demo-store";
import { PORTFOLIO_URL, THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import { searchSchema } from "@/lib/validation";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-scheduler-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
const ENV_KEYS = [
  "THREADS_META_API_ENABLED",
  "THREADS_APP_ID",
  "THREADS_APP_SECRET",
  "TOKEN_ENCRYPTION_KEY",
] as const;
const originalFetch = globalThis.fetch;

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  process.env.GROQ_API_KEY = "test-key";
  process.env.AI_ANALYSIS_CAP_PER_SEARCH = "25";
  process.env.AI_REQUESTS_PER_MIN = "120";
  process.env.AI_TOKEN_BUDGET_PER_MIN = "200000";
  process.env.AI_MIN_REQUEST_INTERVAL_MS = "0";
  process.env.AI_RETRY_BASE_DELAY_MS = "0";
  process.env.AUTO_REPLY_MIN_INTERVAL_MS = "0";
  process.env.GROQ_FALLBACK_MODELS = "";
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) delete process.env[key];
  await fs.rm(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  globalThis.fetch = withGroqMock(originalFetch);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) delete process.env[key];
});

function setMetaEnv(): void {
  process.env.THREADS_META_API_ENABLED = "true";
  process.env.THREADS_APP_ID = "app-id";
  process.env.THREADS_APP_SECRET = "app-secret";
  process.env.TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}


function groqChatMock(init?: RequestInit): Response {
  const body = JSON.parse(String(init?.body ?? "{}")) as {
    messages?: Array<{ content?: string }>;
  };
  const system = String(body.messages?.[0]?.content ?? "");
  const user = String(body.messages?.[1]?.content ?? "");
  if (/search plan/i.test(system)) {
    return jsonResponse({
      choices: [
        {
          message: {
            content: JSON.stringify({
              summary: "Find business owners who need a website.",
              queries: [
                "butuh website",
                "need a website",
                "cari jasa website",
                "website untuk bisnis",
              ],
              criteria: {
                intents: ["needs_service"],
                include_keywords: ["website"],
                exclude_keywords: [],
                relevant_only: true,
              },
            }),
          },
        },
      ],
    });
  }
  if (/one Threads reply draft/i.test(system)) {
    return jsonResponse({
      choices: [
        {
          message: {
            content: JSON.stringify({
              reply:
                "Halo kak! Kebetulan saya bisa bantu buatkan website untuk toko kue kakak.\nSaya bisa buatkan free demo dulu sesuai kebutuhan bisnis kakak. Kalau tertarik, boleh DM ya kak 😊\nPortfolio: https://alfikriportfolio.vercel.app/",
            }),
          },
        },
      ],
    });
  }
  const post =
    /\[POST_CONTENT_START\]([\s\S]*?)\[POST_CONTENT_END\]/.exec(user)?.[1] ??
    "";
  const detailed = /budget|deadline/i.test(post);
  const isJob = /lowongan|kirim cv/i.test(post);
  const analysis = {
    is_relevant: !isJob,
    category: isJob ? "Not Relevant" : "Website Development Needed",
    post_intent: isJob ? "hiring" : "needs_service",
    topics: ["website"],
    intent: isJob ? "Hiring a web developer" : "Needs a business website",
    business_context: "A local bakery",
    requirements: ["Menu page"],
    intent_score: detailed ? 85 : 65,
    relevance_score: detailed ? 85 : 65,
    specificity_score: detailed ? 80 : 60,
    opportunity_score: detailed ? 80 : 60,
    explanation: "The post asks for website help.",
    suggested_reply: "Halo, siap bantu buat website-nya.",
    goal_match: !isJob,
    goal_match_reason: isJob
      ? "The author is hiring, not buying a website."
      : "The author is a business owner who needs a website.",
  };
  return jsonResponse({
    choices: [{ message: { content: JSON.stringify(analysis) } }],
  });
}

function withGroqMock(handler: typeof fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.groq.com/")) {
      return groqChatMock(init);
    }
    return handler(input, init);
  }) as typeof fetch;
}

function connectorPosts(count: number): ConnectorPost[] {
  const base = Date.parse("2099-12-25T09:00:00.000Z");
  return Array.from({ length: count }, (_, index) => ({
    externalPostId: String(1000 + index),
    authorIdentifier: `buyer_${index}`,
    content:
      "Butuh jasa pembuatan website untuk toko kue saya. Budget 5 juta, deadline minggu depan. Rekomendasi ada?",
    permalink: null,
    publishedAt: new Date(base - index * 60_000).toISOString(),
    retrievedAt: "2099-12-25T09:30:00.000Z",
  }));
}

class PoolConnector extends AuthorizedDataConnector {
  readonly source: DataSource;
  readonly capabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: false,
    requiresAccount: true,
    isLive: true,
    testData: false,
  };
  readonly requestedLimits: number[] = [];
  readonly requestedInputs: ConnectorSearchInput[] = [];

  constructor(
    private readonly posts: ConnectorPost[],
    source: DataSource = "threads",
  ) {
    super();
    this.source = source;
  }

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Test connector",
      kind: "authorized_api",
      state: "connected",
      available: true,
      message: "Test connector",
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    this.requestedLimits.push(input.limit);
    this.requestedInputs.push(input);
    const matching = this.posts.filter((post) =>
      isWithinWibDateRange(post.publishedAt, input.dateFrom, input.dateTo),
    );
    return {
      posts: matching.slice(0, input.limit),
      hasMore: matching.length > input.limit,
    };
  }
}

async function seedConnection(store: DemoStore, userId: string): Promise<void> {
  await store.saveConnection({
    userId,
    provider: "threads",
    providerUserId: "threads-user-1",
    username: "owner_threads",
    accessTokenEncrypted: encryptSecret("access-token-123", ENCRYPTION_KEY),
    tokenExpiresAt: "2101-01-01T00:00:00.000Z",
  });
}

function scheduleFor(
  userId: string,
  overrides: Partial<SearchSchedule> = {},
): SearchSchedule {
  return {
    userId,
    enabled: true,
    goal: "",
    keywords: ["website"],
    source: "threads",
    language: "all",
    limit: 3,
    autoReply: true,
    maxRepliesPerRun: 2,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    lastFetchedCount: 0,
    lastRepliedCount: 0,
    createdAt: "2099-12-25T00:00:00.000Z",
    updatedAt: "2099-12-25T00:00:00.000Z",
    ...overrides,
  };
}

describe("hourly search scheduler", () => {
  it("searches, analyzes, saves leads, and auto-sends up to the per-run cap", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-send-user";
    await seedConnection(store, userId);
    await store.saveSearchSchedule(scheduleFor(userId));
    const connector = new PoolConnector(connectorPosts(3), "threads");

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input, init) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.endsWith("/threads")) {
        assert.equal(init?.method, "POST");
      }
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    let currentTime = "2099-12-25T10:00:00.000Z";
    const first = await runScheduledSearches({
      store,
      connector,
      now: () => new Date(currentTime),
      budgetMs: 30_000,
    });

    assert.equal(first.schedulesChecked, 1);
    assert.equal(first.schedulesSucceeded, 1);
    assert.equal(first.schedulesPartial, 0);
    assert.equal(first.schedulesFailed, 0);
    assert.equal(first.totalFetched, 3);
    assert.equal(first.totalReplied, 2);
    assert.deepEqual(connector.requestedLimits, [9]);
    assert.equal(fetchCalls, 6);

    const history = await store.listSearchHistory(userId, 10, 0);
    assert.equal(history.length, 1);
    const firstHistory = history[0];
    assert.ok(firstHistory);
    assert.equal(firstHistory.parameters.schedule, true);
    assert.equal(firstHistory.parameters.keywords?.join(","), "website");
    assert.equal(firstHistory.parameters.dateFrom, "2099-12-19");
    assert.equal(firstHistory.parameters.dateTo, "2099-12-25");
    assert.equal(connector.requestedInputs[0].dateFrom, "2099-12-19");
    assert.equal(connector.requestedInputs[0].dateTo, "2099-12-25");

    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 3);
    let contacted = 0;
    let sentReplies = 0;
    for (const lead of leads) {
      const detail = await store.getLeadDetail(userId, lead.id);
      assert.ok(detail);
      if (detail.status === "Contacted") contacted += 1;
      for (const reply of detail.replies) {
        if (!reply.sentAt) continue;
        sentReplies += 1;
        assert.equal(reply.sentAt, currentTime);
        assert.equal(reply.sendSource, "hourly_automation");
        assert.ok(reply.remoteReplyId);
        assert.ok(reply.generatedContent.length <= THREADS_REPLY_MAX_CHARS);
        assert.equal(
          reply.generatedContent.split(PORTFOLIO_URL).length - 1,
          1,
        );
        assert.match(reply.generatedContent, /free demo/i);
      }
    }
    assert.equal(contacted, 2);
    assert.equal(sentReplies, 2);

    const insights = await store.listAutomationSentReplies(userId, {
      trigger: "hourly",
    });
    assert.equal(insights.length, 2);
    assert.equal(
      await store.countAutomationSentReplies(userId, "hourly"),
      2,
    );
    assert.equal(
      await store.countAutomationSentReplies(userId, "manual"),
      0,
    );
    assert.equal(
      await store.countAutomationSentReplies(userId),
      2,
    );
    for (const insight of insights) {
      assert.equal(insight.sendSource, "hourly_automation");
      assert.ok(insight.post.content.includes("website"));
      assert.ok(insight.replyContent.length > 0);
      assert.equal(insight.sentAt, currentTime);
      assert.ok(insight.leadId);
    }

    const schedule = await store.getSearchSchedule(userId);
    assert.equal(schedule?.lastRunStatus, "success");
    assert.equal(schedule?.lastFetchedCount, 3);
    assert.equal(schedule?.lastRepliedCount, 2);
    assert.equal(schedule?.lastRunAt, currentTime);

    const runsAfterFirst = await store.listSearchScheduleRuns(userId);
    assert.equal(runsAfterFirst.length, 1);
    assert.equal(runsAfterFirst[0].trigger, "hourly");
    assert.equal(runsAfterFirst[0].status, "success");
    assert.equal(runsAfterFirst[0].startedAt, currentTime);
    assert.equal(runsAfterFirst[0].finishedAt, currentTime);
    assert.equal(runsAfterFirst[0].fetchedCount, 3);
    assert.equal(runsAfterFirst[0].leadsSavedCount, 3);
    assert.equal(runsAfterFirst[0].repliedCount, 2);
    assert.equal(runsAfterFirst[0].analysisPending, false);
    assert.equal(runsAfterFirst[0].searchHistoryId, firstHistory.id);
    assert.deepEqual(runsAfterFirst[0].keywords, ["website"]);
    assert.equal(runsAfterFirst[0].errorMessage, null);

    // Next hour: the same posts are skipped as already seen, and the third
    // eligible lead is sent without double-sending the first two.
    currentTime = "2099-12-25T11:00:00.000Z";
    const second = await runScheduledSearches({
      store,
      connector,
      now: () => new Date(currentTime),
      budgetMs: 30_000,
    });
    assert.equal(second.totalFetched, 0);
    assert.equal(second.totalReplied, 1);
    assert.equal(second.results[0].repliedCount, 1);
    assert.equal(fetchCalls, 9);

    const contactsAfterSecond = (await store.listLeads(userId)).filter(
      (lead) => lead.status === "Contacted",
    );
    assert.equal(contactsAfterSecond.length, 3);
    assert.equal(
      await store.countAutomationSentReplies(userId, "hourly"),
      3,
    );
    const allInsights = await store.listAutomationSentReplies(userId, {
      limit: 2,
    });
    assert.equal(allInsights.length, 2);
    assert.equal(allInsights[0].sentAt, currentTime);

    // Third hour: nothing left to send, so no Meta API calls happen.
    currentTime = "2099-12-25T12:00:00.000Z";
    const third = await runScheduledSearches({
      store,
      connector,
      now: () => new Date(currentTime),
      budgetMs: 30_000,
    });
    assert.equal(third.totalFetched, 0);
    assert.equal(third.totalReplied, 0);
    assert.equal(third.schedulesSucceeded, 1);
    assert.equal(fetchCalls, 9);
    assert.deepEqual(connector.requestedLimits, [9, 9, 9]);
    const histories = await store.listSearchHistory(userId, 10, 0);
    assert.equal(histories.length, 3);
    assert.ok(histories.every((item) => item.parameters.schedule === true));
  });

  it("limits hourly searches to the recent WIB week so stale posts are ignored", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-freshness-user";
    await seedConnection(store, userId);
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        enabled: false,
        goal: "",
        keywords: ["website"],
        source: "threads",
        limit: 5,
        autoReply: false,
      }),
    );
    const base = connectorPosts(1)[0];
    const connector = new PoolConnector(
      [
        {
          ...base,
          externalPostId: "fresh-post",
          content:
            "Butuh jasa pembuatan website untuk toko kue saya. Budget 5 juta, deadline minggu depan. Rekomendasi ada?",
          publishedAt: "2099-12-24T02:00:00.000Z",
        },
        {
          ...base,
          externalPostId: "stale-post",
          content:
            "Need a landing page. If anyone interested message me. thanks -low budget",
          publishedAt: "2098-01-10T12:00:00.000Z",
        },
      ],
      "threads",
    );

    const summary = await runScheduledSearches({
      store,
      connector,
      schedules: [schedule],
      now: () => new Date("2099-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });

    assert.equal(summary.totalFetched, 1);
    assert.equal(connector.requestedInputs[0].dateFrom, "2099-12-19");
    assert.equal(connector.requestedInputs[0].dateTo, "2099-12-25");
    const histories = await store.listSearchHistory(userId, 10, 0);
    assert.equal(histories.length, 1);
    assert.equal(histories[0].parameters.dateFrom, "2099-12-19");
    assert.equal(histories[0].parameters.dateTo, "2099-12-25");
    const results = await store.getSearchHistoryResults(
      userId,
      histories[0].id,
    );
    assert.deepEqual(
      results.map((item) => item.post.externalPostId),
      ["fresh-post"],
    );
  });

  it("does not auto-send or save leads from older scheduled histories once they leave the 7-day window", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-stale-history-user";
    await seedConnection(store, userId);
    const freshSchedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        enabled: false,
        goal: "",
        keywords: ["website"],
        source: "threads",
        limit: 1,
        autoReply: false,
      }),
    );
    const connector = new PoolConnector(connectorPosts(1), "threads");
    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async () => {
      fetchCalls += 1;
      return jsonResponse({ id: `unexpected-${fetchCalls}` });
    }) as typeof fetch);

    const first = await runScheduledSearches({
      store,
      connector,
      schedules: [freshSchedule],
      now: () => new Date("2099-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });
    assert.equal(first.totalFetched, 1);
    assert.equal(first.totalReplied, 0);
    const lead = (await store.listLeads(userId))[0];
    assert.ok(lead);
    assert.equal(lead.status, "New");

    // Weeks later the old scheduled history still matches the saved goal, but
    // its post is outside the fresh 7-day window and must never be auto-sent.
    await store.saveSearchSchedule(
      scheduleFor(userId, {
        enabled: false,
        goal: "",
        keywords: ["website"],
        source: "threads",
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 3,
      }),
    );
    const staleRun = await runScheduledSearches({
      store,
      connector,
      schedules: [await store.getSearchSchedule(userId) as SearchSchedule],
      now: () => new Date("2100-01-15T10:00:00.000Z"),
      budgetMs: 30_000,
    });
    assert.equal(staleRun.totalFetched, 0);
    assert.equal(staleRun.totalReplied, 0);
    assert.equal(fetchCalls, 0);
    const detail = await store.getLeadDetail(userId, lead.id);
    assert.ok(detail);
    assert.equal(detail.status, "New");
    assert.equal(
      detail.replies.some((reply) => Boolean(reply.sentAt)),
      false,
    );
  });

  it("auto-sends only to leads scoring 75 or higher and still saves lower-scoring leads", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-score-gate-user";
    await seedConnection(store, userId);
    await store.saveSearchSchedule(
      scheduleFor(userId, { limit: 2, maxRepliesPerRun: 5 }),
    );

    const posts = connectorPosts(2).map((post, index) => ({
      ...post,
      content:
        index === 0
          ? "Butuh jasa pembuatan website untuk toko kue saya. Budget 5 juta, deadline minggu depan. Rekomendasi ada?"
          : "Butuh jasa pembuatan website untuk toko kue saya.",
    }));
    const connector = new PoolConnector(posts, "threads");

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const summary = await runScheduledSearches({
      store,
      connector,
      now: () => new Date("2099-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });

    const history = await store.listSearchHistory(userId, 10, 0);
    assert.equal(history.length, 1);
    const results = await store.getSearchHistoryResults(
      userId,
      history[0].id,
    );
    assert.equal(results.length, 2);
    const high = results.find(
      (item) => (item.analysis?.score ?? 0) >= 75,
    );
    const low = results.find((item) => (item.analysis?.score ?? 0) < 75);
    assert.ok(high, "fixture must include a High priority (75+) post");
    assert.ok(low, "fixture must include a below-75 relevant post");
    assert.equal(low.analysis?.isRelevant, true);

    // Both relevant posts become leads, but only the High priority post is
    // auto-replied; the low scorer stays New for manual follow-up.
    assert.equal(summary.totalFetched, 2);
    assert.equal(summary.totalReplied, 1);
    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 2);
    const highLead = leads.find((lead) => lead.postId === high.post.id);
    const lowLead = leads.find((lead) => lead.postId === low.post.id);
    assert.ok(highLead);
    assert.ok(lowLead);
    assert.equal(highLead.status, "Contacted");
    assert.equal(lowLead.status, "New");

    const highDetail = await store.getLeadDetail(userId, highLead.id);
    const lowDetail = await store.getLeadDetail(userId, lowLead.id);
    assert.ok(highDetail);
    assert.ok(lowDetail);
    assert.equal(
      highDetail.replies.filter((reply) => Boolean(reply.sentAt)).length,
      1,
    );
    assert.equal(lowDetail.replies.length, 0);
  });

  it("still saves leads and marks the run partial when auto-send is unavailable", async () => {
    const store = new DemoStore();
    const userId = "sched-no-meta-user";
    await store.saveSearchSchedule(
      scheduleFor(userId, {
        source: "ckelepel_threads",
        limit: 1,
        keywords: ["website"],
        autoReply: true,
        maxRepliesPerRun: 3,
      }),
    );
    const [post] = connectorPosts(1);
    const connector = new PoolConnector(
      [
        {
          ...post,
          permalink: "https://www.threads.com/@owner/post/DhUIr2iFmP0",
        },
      ],
      "ckelepel_threads",
    );
    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async () => {
      fetchCalls += 1;
      return jsonResponse({ id: "unexpected" });
    }) as typeof fetch);

    const summary = await runScheduledSearches({
      store,
      connector,
      now: () => new Date("2099-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });

    assert.equal(summary.totalFetched, 1);
    assert.equal(summary.totalReplied, 0);
    assert.equal(summary.schedulesPartial, 1);
    assert.equal(fetchCalls, 0);

    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].status, "New");
    const schedule = await store.getSearchSchedule(userId);
    assert.equal(schedule?.lastRunStatus, "partial");
    assert.match(
      schedule?.lastRunError ?? "",
      /sending replies is currently unavailable/i,
    );

    // Manual mode still allows the saved lead to be drafted later.
    const detail = await store.getLeadDetail(userId, leads[0].id);
    assert.ok(detail);
    assert.equal(detail.replies.length, 0);
  });

  it("reuses the saved goal each hour and only auto-sends posts from that goal", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-goal-scope-user";
    await seedConnection(store, userId);

    const oldGoal = "saya ingin mencari customer yang butuh website";
    const newGoal = "saya ingin mencari pemilik toko kue yang butuh website";
    await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: oldGoal,
        keywords: [],
        limit: 3,
        autoReply: false,
      }),
    );

    const oldPost = {
      ...connectorPosts(1)[0],
      externalPostId: "9001",
    };
    const newPost = {
      ...connectorPosts(1)[0],
      externalPostId: "9002",
    };
    const availablePosts: ConnectorPost[] = [oldPost];
    const connector = new PoolConnector(availablePosts, "threads");
    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const runThisSchedule = async (time: string) => {
      const schedule = await store.getSearchSchedule(userId);
      assert.ok(schedule);
      return runScheduledSearches({
        store,
        connector,
        schedules: [schedule],
        now: () => new Date(time),
        budgetMs: 30_000,
      });
    };

    const seedRun = await runThisSchedule("2099-12-25T10:00:00.000Z");
    assert.equal(seedRun.schedulesSucceeded, 1);
    assert.equal(seedRun.totalFetched, 1);
    assert.equal(seedRun.totalReplied, 0);
    assert.equal(fetchCalls, 0);
    const oldLead = (await store.listLeads(userId))[0];
    assert.ok(oldLead);
    assert.equal(oldLead.status, "New");

    // The user changes the goal. The next hour searches with the new saved
    // goal and must not auto-send to the still-unsent lead from the old goal.
    await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: newGoal,
        keywords: [],
        limit: 3,
        autoReply: true,
        maxRepliesPerRun: 3,
      }),
    );
    availablePosts.splice(0, availablePosts.length, newPost);
    const newRun = await runThisSchedule("2099-12-25T11:00:00.000Z");
    assert.equal(newRun.totalFetched, 1);
    assert.equal(newRun.totalReplied, 1);
    assert.equal(fetchCalls, 3);

    const oldDetail = await store.getLeadDetail(userId, oldLead.id);
    assert.ok(oldDetail);
    assert.equal(oldDetail.status, "New");
    assert.equal(
      oldDetail.replies.some((reply) => Boolean(reply.sentAt)),
      false,
      "old-goal lead must not be auto-sent",
    );

    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 2);
    const newLead = leads.find((lead) => lead.id !== oldLead.id);
    assert.ok(newLead);
    const newDetail = await store.getLeadDetail(userId, newLead.id);
    assert.ok(newDetail);
    assert.equal(newDetail.status, "Contacted");
    assert.equal(
      newDetail.replies.filter((reply) => Boolean(reply.sentAt)).length,
      1,
    );

    const historiesAfterNewGoal = await store.listSearchHistory(userId, 10, 0);
    assert.equal(historiesAfterNewGoal.length, 2);
    assert.equal(historiesAfterNewGoal[0].parameters.goal, newGoal);
    assert.equal(historiesAfterNewGoal[0].parameters.schedule, true);
    assert.equal(historiesAfterNewGoal[1].parameters.goal, oldGoal);

    // The following hour keeps searching with the same goal sentence and does
    // not resend the reply that was already published.
    const repeatRun = await runThisSchedule("2099-12-25T12:00:00.000Z");
    assert.equal(repeatRun.totalFetched, 0);
    assert.equal(repeatRun.totalReplied, 0);
    assert.equal(fetchCalls, 3);
    const historiesAfterRepeat = await store.listSearchHistory(userId, 10, 0);
    assert.equal(historiesAfterRepeat.length, 3);
    assert.equal(historiesAfterRepeat[0].parameters.goal, newGoal);
    assert.equal(historiesAfterRepeat[0].parameters.schedule, true);
    assert.notDeepEqual(
      historiesAfterRepeat[0].parameters.plan?.queries,
      historiesAfterRepeat[1].parameters.plan?.queries,
      "hourly scheduled goal searches rotate query variations deterministically",
    );
  });

  it("does not start a duplicate search while an active analysis is still leased, and records a partial run", async () => {
    const store = new DemoStore();
    const userId = "sched-active-drain-user";
    const schedule = scheduleFor(userId, {
      goal: "",
      keywords: ["website"],
      source: "threads",
      limit: 1,
      autoReply: false,
    });
    await store.saveSearchSchedule(schedule);
    const post = await store.upsertPost({
      userId,
      source: "threads",
      externalPostId: "lease-running-post",
      authorIdentifier: "buyer",
      content:
        "Butuh jasa pembuatan website untuk toko kue saya. Budget 5 juta, deadline minggu depan.",
      permalink: null,
      publishedAt: "2099-12-25T09:00:00.000Z",
      retrievedAt: "2099-12-25T09:30:00.000Z",
    });
    const history = await store.createSearchHistory({
      userId,
      dataSource: "threads",
      keyword: "website",
      parameters: {
        keywords: ["website"],
        limit: 1,
        analyze: true,
        schedule: true,
      },
      status: "running",
      resultCount: 1,
      errorMessage: null,
      errorCode: null,
      completedAt: null,
    });
    await store.setSearchHistoryResults(userId, history.id, [
      { postId: post.id, analysisStatus: "running" },
    ]);
    await store.updateSearchResultStatus(
      userId,
      history.id,
      post.id,
      {
        analysisStatus: "running",
        analysisAttempts: 1,
        leaseExpiresAt: "2099-12-25T14:00:00.000Z",
      },
    );

    const connector = new PoolConnector([], "threads");
    const result = await runSearchSchedule(schedule, {
      store,
      connector,
      now: () => new Date("2099-12-25T13:59:00.000Z"),
      budgetMs: 10_000,
    });

    assert.equal(result.status, "partial");
    assert.equal(result.analysisPending, true);
    assert.equal(result.fetchedCount, 0);
    assert.equal(connector.requestedLimits.length, 0);
    const histories = await store.listSearchHistory(userId, 10, 0);
    assert.equal(histories.length, 1);
    const runs = await store.listSearchScheduleRuns(userId);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, "partial");
    assert.equal(runs[0].analysisPending, true);
    assert.equal(runs[0].searchHistoryId, history.id);
    assert.ok(runs[0].startedAt);
    assert.ok(runs[0].finishedAt);
    const updatedSchedule = await store.getSearchSchedule(userId);
    assert.equal(updatedSchedule?.lastRunStatus, "partial");
    assert.equal(updatedSchedule?.lastRunAt, "2099-12-25T13:59:00.000Z");

    // Analysis-only deferrals are info-level, concise, and include real
    // completed/total progress plus a backlog ETA instead of the long notes.
    const runEvents = await store.listAutomationEvents(userId, {
      kind: "scheduled_search_run",
      limit: 10,
    });
    assert.equal(runEvents.length, 1);
    assert.equal(runEvents[0].level, "info");
    assert.match(
      runEvents[0].message,
      /^Background analysis continues \(0\/1 analyzed, about <1m remaining\)\.$/,
    );
    assert.equal(runEvents[0].metadata.analysisOnlyDeferral, true);
    assert.equal(runEvents[0].metadata.completed, 0);
    assert.equal(runEvents[0].metadata.total, 1);
    assert.equal(runEvents[0].metadata.backlogRemaining, 1);
    assert.equal(runEvents[0].metadata.backlogEtaMs, 6_000);
  });

  it("records a manual run separately from the hourly sweep and keeps its timestamps", async () => {
    const store = new DemoStore();
    const userId = "sched-manual-user";
    const schedule = scheduleFor(userId, {
      goal: "Find website buyers",
      keywords: [],
      source: "ckelepel_threads",
      limit: 2,
      autoReply: false,
    });
    await store.saveSearchSchedule(schedule);
    const connector = new PoolConnector(
      connectorPosts(2),
      "ckelepel_threads",
    );

    const result = await runSearchSchedule(schedule, {
      store,
      connector,
      now: () => new Date("2099-12-25T13:15:00.000Z"),
      budgetMs: 30_000,
      trigger: "manual",
    });

    assert.equal(result.status, "success", result.errorMessage);
    assert.equal(result.fetchedCount, 2);
    const runs = await store.listSearchScheduleRuns(userId);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].trigger, "manual");
    assert.equal(runs[0].status, "success");
    assert.equal(runs[0].goal, "Find website buyers");
    assert.equal(runs[0].autoReply, false);
    assert.equal(runs[0].startedAt, "2099-12-25T13:15:00.000Z");
    assert.equal(runs[0].finishedAt, "2099-12-25T13:15:00.000Z");
    assert.equal(runs[0].fetchedCount, 2);
    assert.equal(runs[0].leadsSavedCount, 2);
    assert.ok(runs[0].searchHistoryId);
  });

  it("auto-sends immediately when a background analysis batch classifies a matching scheduled post", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-immediate-send-user";
    await seedConnection(store, userId);
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: new Date(nowMs - 60_000).toISOString(),
        lastRepliedCount: 0,
      }),
    );
    const [basePost] = connectorPosts(1);
    const connector = new PoolConnector(
      [
        {
          ...basePost,
          publishedAt: new Date(nowMs - 30_000).toISOString(),
          retrievedAt: nowDate.toISOString(),
        },
      ],
      "threads",
    );

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const outcome = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads",
        limit: 1,
        analyze: true,
      }),
      { store, connector, scheduled: true },
    );
    assert.equal(outcome.status, "queued");

    // This simulates the workspace background resumer finishing the queued
    // analysis long after the hourly scheduler invocation has returned.
    const batch = await processSearchAnalysisBatch(userId, outcome.history.id, {
      store,
      now: () => nowMs,
    });
    assert.ok(batch);
    assert.equal(batch.done, true);

    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].status, "Contacted");
    const detail = await store.getLeadDetail(userId, leads[0].id);
    assert.ok(detail);
    const sent = detail.replies.filter((reply) => Boolean(reply.sentAt));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].sendSource, "hourly_automation");
    assert.equal(sent[0].remoteReplyId, "remote-reply-3");
    assert.equal(
      await store.countAutomationSentReplies(userId, "hourly"),
      1,
    );
    assert.equal(fetchCalls, 3);
  });

  it("queue worker drains pending scheduled analyses and auto-sends immediately", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-queue-drain-user";
    await seedConnection(store, userId);
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: new Date(nowMs - 60_000).toISOString(),
        lastRepliedCount: 0,
      }),
    );
    const [basePost] = connectorPosts(1);
    const connector = new PoolConnector(
      [
        {
          ...basePost,
          publishedAt: new Date(nowMs - 30_000).toISOString(),
          retrievedAt: nowDate.toISOString(),
        },
      ],
      "threads",
    );

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.includes("/conversation?")) return jsonResponse({ data: [] });
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const outcome = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads",
        limit: 1,
        analyze: true,
      }),
      { store, connector, scheduled: true },
    );
    assert.equal(outcome.status, "queued");
    assert.equal(fetchCalls, 0);

    const first = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs),
      budgetMs: 30_000,
    });
    assert.equal(first.schedulesChecked, 1);
    assert.equal(first.historiesProcessed, 1);
    assert.equal(first.totalProcessed, 1);
    assert.equal(first.totalPending, 0);
    assert.equal(first.totalReplied, 1);
    assert.equal(fetchCalls, 3);

    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].status, "Contacted");
    const detail = await store.getLeadDetail(userId, leads[0].id);
    assert.ok(detail);
    const sent = detail.replies.filter((reply) => Boolean(reply.sentAt));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].sendSource, "hourly_automation");
    assert.equal(
      await store.countAutomationSentReplies(userId, "hourly"),
      1,
    );
    const history = await store.getSearchHistory(userId, outcome.history.id);
    assert.equal(history?.status, "completed");
    const completionEvents = (
      await store.listAutomationEvents(userId, { limit: 20 })
    ).filter((event) => event.kind === "scheduled_analysis_completed");
    assert.equal(completionEvents.length, 1);
    assert.equal(completionEvents[0].level, "info");
    assert.match(
      completionEvents[0].message,
      /Background analysis finished automatically for 1 queued post/,
    );

    // A second queue tick finds nothing pending, never double-sends, and does
    // not duplicate the completion event.
    const second = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs + 60_000),
      budgetMs: 30_000,
    });
    assert.equal(second.totalProcessed, 0);
    assert.equal(second.totalReplied, 0);
    assert.equal(fetchCalls, 3);
    const completionEventsAfter = (
      await store.listAutomationEvents(userId, { limit: 20 })
    ).filter((event) => event.kind === "scheduled_analysis_completed");
    assert.equal(completionEventsAfter.length, 1);
  });

  it("reconciles a pending schedule run after the queue worker saves leads and auto-sends replies", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-queue-reconcile-user";
    await seedConnection(store, userId);
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const pendingMessage =
      "Some leads will be saved automatically as analysis continues. Auto-reply continues automatically as more posts finish analyzing. Some analyses are still queued and will continue automatically in the background.";
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: new Date(nowMs - 60_000).toISOString(),
        lastRepliedCount: 0,
      }),
    );
    const [basePost] = connectorPosts(1);
    const connector = new PoolConnector(
      [
        {
          ...basePost,
          publishedAt: new Date(nowMs - 30_000).toISOString(),
          retrievedAt: nowDate.toISOString(),
        },
      ],
      "threads",
    );

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.includes("/conversation?")) return jsonResponse({ data: [] });
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const outcome = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads",
        limit: 1,
        analyze: true,
      }),
      { store, connector, scheduled: true },
    );
    assert.equal(outcome.status, "queued");

    const startedAt = new Date(nowMs - 60_000).toISOString();
    const finishedAt = new Date(nowMs - 30_000).toISOString();
    await store.createSearchScheduleRun({
      id: "run-pending-reconcile",
      userId,
      trigger: "hourly",
      status: "partial",
      goal: "",
      keywords: ["website"],
      source: "threads",
      autoReply: true,
      startedAt,
      finishedAt,
      fetchedCount: 1,
      leadsSavedCount: 0,
      repliedCount: 0,
      analysisPending: true,
      searchHistoryId: outcome.history.id,
      errorMessage: pendingMessage,
    });

    const tick = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs),
      budgetMs: 30_000,
    });
    assert.equal(tick.totalProcessed, 1);
    assert.equal(tick.totalReplied, 1);

    const runs = await store.listSearchScheduleRuns(userId);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].leadsSavedCount, 1);
    assert.equal(runs[0].repliedCount, 1);
    assert.equal(runs[0].analysisPending, false);
    assert.equal(runs[0].status, "success");
    assert.equal(runs[0].errorMessage, null);
    const reconciledSchedule = await store.getSearchSchedule(userId);
    assert.equal(reconciledSchedule?.lastRunStatus, "success");
    assert.equal(reconciledSchedule?.lastRunError, null);
    assert.equal(reconciledSchedule?.lastRepliedCount, 1);
    assert.equal(reconciledSchedule?.lastRunAt, finishedAt);

    // Another minute tick does not double-count or duplicate the reply.
    const second = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs + 60_000),
      budgetMs: 30_000,
    });
    assert.equal(second.totalReplied, 0);
    const runsAfter = await store.listSearchScheduleRuns(userId);
    assert.equal(runsAfter[0].leadsSavedCount, 1);
    assert.equal(runsAfter[0].repliedCount, 1);
  });

  it("reconciles legacy pending runs whose history already completed in the background", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-legacy-reconcile-user";
    await seedConnection(store, userId);
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: new Date(nowMs - 60_000).toISOString(),
        lastRepliedCount: 0,
      }),
    );
    const [basePost] = connectorPosts(1);
    const connector = new PoolConnector(
      [
        {
          ...basePost,
          publishedAt: new Date(nowMs - 30_000).toISOString(),
          retrievedAt: nowDate.toISOString(),
        },
      ],
      "threads",
    );

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.includes("/conversation?")) return jsonResponse({ data: [] });
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const outcome = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads",
        limit: 1,
        analyze: true,
      }),
      { store, connector, scheduled: true },
    );
    assert.equal(outcome.status, "queued");

    // Analyze before the run row exists, like a workspace background resumer
    // that finished the queued history before reconciliation shipped.
    const batch = await processSearchAnalysisBatch(userId, outcome.history.id, {
      store,
      now: () => nowMs,
      automation: {
        trigger: "hourly",
        allowDisabledSchedule: true,
        deadlineAt: nowMs + 20_000,
      },
    });
    assert.ok(batch);
    assert.equal(batch.done, true);
    assert.equal((await store.listLeads(userId)).length, 1);

    await store.createSearchScheduleRun({
      id: "run-legacy-pending",
      userId,
      trigger: "hourly",
      status: "partial",
      goal: "",
      keywords: ["website"],
      source: "threads",
      autoReply: true,
      startedAt: new Date(nowMs - 60_000).toISOString(),
      finishedAt: new Date(nowMs - 30_000).toISOString(),
      fetchedCount: 1,
      leadsSavedCount: 0,
      repliedCount: 0,
      analysisPending: true,
      searchHistoryId: outcome.history.id,
      errorMessage:
        "Some analyses are still queued and will continue automatically in the background.",
    });

    const tick = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs + 60_000),
      budgetMs: 30_000,
    });
    assert.equal(tick.totalProcessed, 0);

    const runs = await store.listSearchScheduleRuns(userId);
    assert.equal(runs[0].leadsSavedCount, 1);
    assert.equal(runs[0].repliedCount, 1);
    assert.equal(runs[0].analysisPending, false);
    assert.equal(runs[0].status, "success");
    assert.equal(runs[0].errorMessage, null);
  });

  it("queue worker marks a lead contacted without replying when the account already commented", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-queue-already-commented-user";
    await seedConnection(store, userId);
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: new Date(nowMs - 60_000).toISOString(),
        lastRepliedCount: 0,
      }),
    );
    const [basePost] = connectorPosts(1);
    const connector = new PoolConnector(
      [
        {
          ...basePost,
          publishedAt: new Date(nowMs - 30_000).toISOString(),
          retrievedAt: nowDate.toISOString(),
        },
      ],
      "threads",
    );

    const calls: string[] = [];
    globalThis.fetch = withGroqMock((async (input) => {
      const url = String(input);
      calls.push(url);
      return jsonResponse({
        data: [{ id: "own-comment-1", is_reply_owned_by_me: true }],
      });
    }) as typeof fetch);

    const outcome = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads",
        limit: 1,
        analyze: true,
      }),
      { store, connector, scheduled: true },
    );
    assert.equal(outcome.status, "queued");

    const first = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs),
      budgetMs: 30_000,
    });
    assert.equal(first.totalProcessed, 1);
    assert.equal(first.totalReplied, 0);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/conversation\?/);

    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].status, "Contacted");
    const detail = await store.getLeadDetail(userId, leads[0].id);
    assert.ok(detail);
    assert.equal(
      detail.replies.filter((reply) => Boolean(reply.sentAt)).length,
      0,
    );
    assert.equal(
      await store.countAutomationSentReplies(userId, "hourly"),
      0,
    );
  });

  it("labels manual Run now auto-sends separately from hourly sends", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-manual-send-user";
    await seedConnection(store, userId);
    await store.saveSearchSchedule(
      scheduleFor(userId, {
        autoReply: true,
        maxRepliesPerRun: 1,
        limit: 1,
      }),
    );
    const connector = new PoolConnector(connectorPosts(1), "threads");

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const schedule = await store.getSearchSchedule(userId);
    assert.ok(schedule);
    const result = await runSearchSchedule(schedule, {
      store,
      connector,
      trigger: "manual",
      now: () => new Date("2099-12-25T13:15:00.000Z"),
      budgetMs: 30_000,
    });

    assert.equal(result.status, "success", result.errorMessage);
    assert.equal(result.repliedCount, 1);
    assert.equal(
      await store.countAutomationSentReplies(userId, "manual"),
      1,
    );
    assert.equal(
      await store.countAutomationSentReplies(userId, "hourly"),
      0,
    );
    const insights = await store.listAutomationSentReplies(userId, {
      trigger: "manual",
    });
    assert.equal(insights.length, 1);
    assert.equal(insights[0].sendSource, "manual_automation");
    assert.equal(insights[0].sentAt, "2099-12-25T13:15:00.000Z");
  });

  it("minute worker retries and sends a qualifying lead whose immediate send ran out of budget", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-immediate-retry-user";
    await seedConnection(store, userId);
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: new Date(nowMs - 60_000).toISOString(),
        lastRepliedCount: 0,
      }),
    );
    const [basePost] = connectorPosts(1);
    const connector = new PoolConnector(
      [
        {
          ...basePost,
          externalPostId: "9301",
          publishedAt: new Date(nowMs - 30_000).toISOString(),
          retrievedAt: nowDate.toISOString(),
        },
      ],
      "threads",
    );

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.includes("/conversation?")) return jsonResponse({ data: [] });
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const outcome = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads",
        limit: 1,
        analyze: true,
      }),
      { store, connector, scheduled: true },
    );
    assert.equal(outcome.status, "queued");

    // Simulate the scheduled analysis finishing right at the deadline: the
    // lead is saved, but the immediate auto-send cannot start before the
    // deadline and produces no draft or published reply.
    const batch = await processSearchAnalysisBatch(userId, outcome.history.id, {
      store,
      now: () => nowMs,
      automation: {
        trigger: "hourly",
        allowDisabledSchedule: true,
        deadlineAt: nowMs,
      },
    });
    assert.ok(batch);
    assert.equal(batch.done, true);
    assert.equal(fetchCalls, 0);

    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].status, "New");
    const beforeRetry = await store.getLeadDetail(userId, leads[0].id);
    assert.ok(beforeRetry);
    assert.equal(beforeRetry.replies.length, 0);

    const first = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs + 60_000),
      budgetMs: 30_000,
    });
    assert.equal(first.totalProcessed, 0);
    assert.equal(first.totalReplied, 1);
    assert.equal(fetchCalls, 3);

    const afterRetry = await store.getLeadDetail(userId, leads[0].id);
    assert.ok(afterRetry);
    assert.equal(afterRetry.status, "Contacted");
    const sent = afterRetry.replies.filter((reply) => Boolean(reply.sentAt));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].sendSource, "hourly_automation");

    // The following minute tick never sends a duplicate reply.
    const second = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs + 120_000),
      budgetMs: 30_000,
    });
    assert.equal(second.totalReplied, 0);
    assert.equal(fetchCalls, 3);
  });

  it("hourly sweep backfills a saved unreplied lead even when no new posts arrive", async () => {
    setMetaEnv();
    const store = new DemoStore();
    const userId = "sched-hourly-backfill-user";
    await seedConnection(store, userId);
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: new Date(nowMs - 60_000).toISOString(),
        lastRepliedCount: 0,
      }),
    );
    const [basePost] = connectorPosts(1);
    const firstConnector = new PoolConnector(
      [
        {
          ...basePost,
          externalPostId: "9401",
          publishedAt: new Date(nowMs - 30_000).toISOString(),
          retrievedAt: nowDate.toISOString(),
        },
      ],
      "threads",
    );

    let fetchCalls = 0;
    globalThis.fetch = withGroqMock((async (input) => {
      fetchCalls += 1;
      const url = String(input);
      if (url.includes("/conversation?")) return jsonResponse({ data: [] });
      if (url.endsWith("/threads_publish")) {
        return jsonResponse({ id: `remote-reply-${fetchCalls}` });
      }
      return jsonResponse({ id: `creation-${fetchCalls}` });
    }) as typeof fetch);

    const outcome = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads",
        limit: 1,
        analyze: true,
      }),
      { store, connector: firstConnector, scheduled: true },
    );
    assert.equal(outcome.status, "queued");
    const batch = await processSearchAnalysisBatch(userId, outcome.history.id, {
      store,
      now: () => nowMs,
      automation: {
        trigger: "hourly",
        allowDisabledSchedule: true,
        deadlineAt: nowMs,
      },
    });
    assert.ok(batch);
    assert.equal(batch.done, true);
    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].status, "New");

    const schedule = await store.getSearchSchedule(userId);
    assert.ok(schedule);
    const summary = await runScheduledSearches({
      store,
      connector: new PoolConnector([], "threads"),
      schedules: [schedule],
      now: () => new Date(nowMs + 60_000),
      budgetMs: 30_000,
    });
    assert.equal(summary.totalFetched, 0);
    assert.equal(summary.totalReplied, 1);
    assert.equal(fetchCalls, 3);
    const detail = await store.getLeadDetail(userId, leads[0].id);
    assert.ok(detail);
    assert.equal(detail.status, "Contacted");
    assert.equal(
      detail.replies.filter((reply) => Boolean(reply.sentAt)).length,
      1,
    );
  });

  it("queue worker recovers and executes a stale pending analysis job", async () => {
    const store = new DemoStore();
    const userId = `sched-recover-${crypto.randomUUID()}`;
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, {
        goal: "",
        keywords: ["website"],
        limit: 1,
        autoReply: false,
        lastRunAt: new Date(nowMs - 3_600_000).toISOString(),
      }),
    );
    const post = await store.upsertPost({
      userId,
      source: "threads",
      externalPostId: `recover-${nowMs}`,
      authorIdentifier: "buyer",
      content:
        "Butuh jasa pembuatan website untuk toko kue saya. Budget 5 juta.",
      permalink: null,
      publishedAt: new Date(nowMs - 30_000).toISOString(),
      retrievedAt: nowDate.toISOString(),
    });
    await store.upsertAnalysis({
      userId,
      postId: post.id,
      isRelevant: true,
      classification: "Website Development Needed",
      intent: "Needs a new website",
      businessContext: "A local bakery",
      requirements: ["Menu page"],
      intentScore: 80,
      relevanceScore: 85,
      specificityScore: 70,
      opportunityScore: 80,
      score: 82,
      priority: "High",
      explanation: "The author asks for a website.",
      suggestedReply: "Halo, siap bantu buat website-nya.",
      modelProvider: "groq:test-model",
      modelName: "test-model",
      promptVersion: "v9-test",
      goalMatch: true,
      goalMatchReason: "The author needs a business website.",
      goalText: "website",
    });
    const history = await store.createSearchHistory({
      userId,
      dataSource: "threads",
      keyword: "website",
      parameters: {
        keywords: ["website"],
        limit: 1,
        analyze: true,
        schedule: true,
      },
      status: "completed",
      resultCount: 1,
      errorMessage: null,
      errorCode: null,
      completedAt: new Date(nowMs - 30_000).toISOString(),
    });
    await store.setSearchHistoryResults(userId, history.id, [
      { postId: post.id, analysisStatus: "completed" },
    ]);
    const job = await store.enqueueAutomationJob({
      userId,
      type: "analysis",
      dedupeKey: `analysis:${history.id}:${post.id}`,
      maxAttempts: 3,
      availableAt: new Date(nowMs - 10 * 60_000).toISOString(),
      payload: { historyId: history.id, postId: post.id },
    });

    const first = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => nowDate,
      budgetMs: 30_000,
    });
    assert.equal(first.totalProcessed, 0);
    assert.equal(first.totalReplied, 0);

    const jobs = await store.listAutomationJobs(userId, { type: "analysis" });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].id, job.id);
    assert.equal(jobs[0].status, "completed");
    const leads = await store.listLeads(userId);
    assert.equal(leads.length, 1);
    assert.equal(leads[0].postId, post.id);

    const recoveryEvents = await store.listAutomationEvents(userId, {
      kind: "automation_job_recovered",
      limit: 10,
    });
    assert.equal(recoveryEvents.length, 1);
    assert.equal(recoveryEvents[0].level, "info");
    assert.equal(recoveryEvents[0].metadata.requeued, 1);
    assert.equal(recoveryEvents[0].metadata.analysisExecuted, 1);
    assert.equal(recoveryEvents[0].metadata.trigger, "hourly");

    // The queue tick surfaces stuck jobs before it recovers them; the next
    // clean tick resolves the alert.
    const activeAfterRecovery = await store.listAutomationAlerts(userId);
    assert.ok(
      activeAfterRecovery.some(
        (alert) => alert.alertKey === "automation_jobs_stale_pending",
      ),
    );
    const second = await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs + 60_000),
      budgetMs: 30_000,
    });
    assert.equal(second.totalProcessed, 0);
    const activeAfterCleanTick = await store.listAutomationAlerts(userId);
    assert.equal(
      activeAfterCleanTick.some(
        (alert) => alert.alertKey === "automation_jobs_stale_pending",
      ),
      false,
    );
    const recoveryEventsAfter = await store.listAutomationEvents(userId, {
      kind: "automation_job_recovered",
      limit: 10,
    });
    assert.equal(recoveryEventsAfter.length, 1);
  });

  it("queue worker raises and resolves dead-letter job alerts after retry", async () => {
    const store = new DemoStore();
    const userId = `sched-dead-alert-${crypto.randomUUID()}`;
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, { autoReply: false }),
    );
    const job = await store.enqueueAutomationJob({
      userId,
      type: "reply",
      dedupeKey: `reply:dead:${nowMs}`,
      maxAttempts: 1,
      availableAt: new Date(nowMs - 60_000).toISOString(),
      payload: { leadId: "lead-1" },
    });
    await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: job.id,
      nowIso: new Date(nowMs - 30_000).toISOString(),
      leaseExpiresAt: new Date(nowMs - 10_000).toISOString(),
    });
    await store.failAutomationJob(userId, job.id, {
      error: "Permanent failure",
      nowIso: new Date(nowMs - 5_000).toISOString(),
      deadLetter: true,
    });

    await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => nowDate,
      budgetMs: 30_000,
    });
    const raised = await store.listAutomationAlerts(userId);
    const alert = raised.find(
      (item) => item.alertKey === "automation_jobs_dead_letter",
    );
    assert.ok(alert);
    assert.equal(alert.severity, "warning");
    assert.equal(alert.metadata.count, 1);

    const retried = await store.retryAutomationJob(
      userId,
      job.id,
      nowDate.toISOString(),
    );
    assert.equal(retried?.status, "pending");
    await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => new Date(nowMs + 60_000),
      budgetMs: 30_000,
    });
    const active = await store.listAutomationAlerts(userId);
    assert.equal(
      active.some(
        (item) => item.alertKey === "automation_jobs_dead_letter",
      ),
      false,
    );
    const resolved = await store.listAutomationAlerts(userId, {
      includeResolved: true,
    });
    assert.ok(
      resolved.find(
        (item) => item.alertKey === "automation_jobs_dead_letter",
      )?.resolvedAt,
    );
  });

  it("resolves a stale recurring reply-error alert once the error window has passed", async () => {
    const store = new DemoStore();
    const userId = `sched-stale-recurring-${crypto.randomUUID()}`;
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, { autoReply: false }),
    );
    await store.recordAutomationAlert({
      userId,
      alertKey: "auto_reply_recurring_error",
      severity: "warning",
      title: "Auto-reply failures are recurring",
      message: "3 replies failed in the last hour. Latest: The requested resource does not exist",
      metadata: { count: 3 },
    });
    for (let index = 0; index < 3; index += 1) {
      await store.recordAutomationEvent({
        userId,
        kind: "auto_reply_error",
        level: "error",
        message: "The requested resource does not exist",
        metadata: { permanent: false },
      });
    }

    const later = new Date(Date.now() + 2 * 60 * 60 * 1000);
    await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => later,
      budgetMs: 30_000,
    });

    const active = await store.listAutomationAlerts(userId);
    assert.equal(
      active.some((alert) => alert.alertKey === "auto_reply_recurring_error"),
      false,
    );
    const all = await store.listAutomationAlerts(userId, {
      includeResolved: true,
    });
    assert.ok(
      all.find((alert) => alert.alertKey === "auto_reply_recurring_error")
        ?.resolvedAt,
    );
  });

  it("clears stale dead-lettered reply jobs whose Threads target is permanently unavailable", async () => {
    const store = new DemoStore();
    const userId = `sched-dead-permanent-${crypto.randomUUID()}`;
    const nowDate = new Date();
    const nowMs = nowDate.getTime();
    const schedule = await store.saveSearchSchedule(
      scheduleFor(userId, { autoReply: false }),
    );
    const job = await store.enqueueAutomationJob({
      userId,
      type: "reply",
      dedupeKey: `reply:dead-permanent:${nowMs}`,
      maxAttempts: 1,
      availableAt: new Date(nowMs - 60_000).toISOString(),
      payload: { leadId: "lead-1" },
    });
    await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: job.id,
      nowIso: new Date(nowMs - 30_000).toISOString(),
      leaseExpiresAt: new Date(nowMs - 10_000).toISOString(),
    });
    await store.failAutomationJob(userId, job.id, {
      error: "The requested resource does not exist",
      nowIso: new Date(nowMs - 5_000).toISOString(),
      deadLetter: true,
    });

    await runScheduledAnalysisQueue({
      store,
      schedules: [schedule],
      now: () => nowDate,
      budgetMs: 30_000,
    });

    const jobs = await store.listAutomationJobs(userId, { type: "reply" });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, "completed");
    assert.equal(jobs[0].lastError, null);
    const alerts = await store.listAutomationAlerts(userId);
    assert.equal(
      alerts.some((item) => item.alertKey === "automation_jobs_dead_letter"),
      false,
    );
    const blocked = await store.listAutomationEvents(userId, {
      kind: "auto_reply_blocked",
    });
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].metadata.permanent, true);
    assert.match(blocked[0].message, /requested resource does not exist/i);
  });

  it("reconciles stale schedule summaries without overwriting newer runs", async () => {
    const store = new DemoStore();
    const nowMs = Date.now();
    const runFinishedAt = new Date(nowMs - 120_000).toISOString();
    const createCompletedHistoryAndRun = async (
      userId: string,
      runId: string,
    ) => {
      const history = await store.createSearchHistory({
        userId,
        dataSource: "threads",
        keyword: "website",
        parameters: {
          keywords: ["website"],
          limit: 1,
          analyze: true,
          schedule: true,
        },
        status: "completed",
        resultCount: 0,
        errorMessage: null,
        errorCode: null,
        completedAt: runFinishedAt,
      });
      await store.setSearchHistoryResults(userId, history.id, []);
      await store.createSearchScheduleRun({
        id: runId,
        userId,
        trigger: "hourly",
        status: "success",
        goal: "",
        keywords: ["website"],
        source: "threads",
        autoReply: false,
        startedAt: new Date(Date.parse(runFinishedAt) - 30_000).toISOString(),
        finishedAt: runFinishedAt,
        fetchedCount: 0,
        leadsSavedCount: 0,
        repliedCount: 0,
        analysisPending: false,
        searchHistoryId: history.id,
        errorMessage: null,
      });
      return history;
    };

    const staleUserId = `sched-summary-stale-${crypto.randomUUID()}`;
    const staleSchedule = await store.saveSearchSchedule(
      scheduleFor(staleUserId, {
        autoReply: false,
        lastRunAt: runFinishedAt,
        lastRunStatus: "partial",
        lastRunError:
          "Some analyses are still queued and will continue automatically in the background.",
        lastRepliedCount: 0,
      }),
    );
    await createCompletedHistoryAndRun(staleUserId, "run-stale-summary");

    const newerUserId = `sched-summary-newer-${crypto.randomUUID()}`;
    const newerLastRunAt = new Date(nowMs - 30_000).toISOString();
    const newerSchedule = await store.saveSearchSchedule(
      scheduleFor(newerUserId, {
        autoReply: false,
        lastRunAt: newerLastRunAt,
        lastRunStatus: "failed",
        lastRunError: "Newer manual failure",
        lastRepliedCount: 2,
      }),
    );
    await createCompletedHistoryAndRun(newerUserId, "run-newer-summary");

    await runScheduledAnalysisQueue({
      store,
      schedules: [staleSchedule, newerSchedule],
      now: () => new Date(nowMs),
      budgetMs: 30_000,
    });

    const healed = await store.getSearchSchedule(staleUserId);
    assert.equal(healed?.lastRunStatus, "success");
    assert.equal(healed?.lastRunError, null);
    assert.equal(healed?.lastRunAt, runFinishedAt);
    const preserved = await store.getSearchSchedule(newerUserId);
    assert.equal(preserved?.lastRunStatus, "failed");
    assert.equal(preserved?.lastRunError, "Newer manual failure");
    assert.equal(preserved?.lastRunAt, newerLastRunAt);
    assert.equal(preserved?.lastRepliedCount, 2);
  });
});
