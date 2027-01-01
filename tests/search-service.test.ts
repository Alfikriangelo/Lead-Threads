import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  AuthorizedDataConnector,
  ConnectorError,
  emptyConnectorStatus,
  type ConnectorPost,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "@/lib/connectors/types";
import { resetAiRequestLimiter } from "@/lib/ai/limiter";
import { emptyLearnedPreferences } from "@/lib/learning";
import { detectPostLanguage } from "@/lib/post-language";
import { hasIndonesianQuery, matchesSearchItemCriteria } from "@/lib/search-plan";
import {
  processNextSearchAnalysisBatch,
  processSearchAnalysisBatch,
  requestSearchAnalysisRetry,
  runSearch,
  runSearchAnalysis,
} from "@/lib/services/search";
import { saveLeadForUser } from "@/lib/services/leads";
import { getStore } from "@/lib/store";
import { DemoStore } from "@/lib/store/demo-store";
import { getWibDateString } from "@/lib/search-date-range";
import { searchSchema } from "@/lib/validation";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-search-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  process.env.GROQ_API_KEY = " ";
  // Keep the client-side limiter fast in tests while still exercising it.
  process.env.AI_ANALYSIS_CAP_PER_SEARCH = "25";
  process.env.AI_REQUESTS_PER_MIN = "120";
  process.env.AI_TOKEN_BUDGET_PER_MIN = "200000";
  process.env.AI_MIN_REQUEST_INTERVAL_MS = "0";
  process.env.AI_RETRY_BASE_DELAY_MS = "0";
  process.env.GROQ_FALLBACK_MODELS = "";
  delete process.env.AI_FALLBACK_HEURISTIC_ON_429;
  delete process.env.THREADS_CKELEPEL_ENABLED;
  delete process.env.THREADS_CKELEPEL_AUTHORIZATION_STATUS;
  delete process.env.THREADS_CKELEPEL_REVIEW_REFERENCE;
  delete process.env.THREADS_META_API_ENABLED;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

function groqAnalysis(overrides: Record<string, unknown> = {}) {
  return {
    is_relevant: true,
    category: "Website Development Needed",
    post_intent: "needs_service",
    topics: ["website"],
    intent: "Needs a new business website",
    business_context: "A local bakery",
    requirements: ["Menu page"],
    intent_score: 80,
    relevance_score: 85,
    specificity_score: 70,
    opportunity_score: 75,
    explanation: "The author asks for help building a website.",
    suggested_reply: "Happy to help with your bakery website.",
    ...overrides,
  };
}

function chatResponse(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content } }] }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

/**
 * Mocks Groq for goal-aware searches: planner calls get a valid plan and
 * analysis calls return a semantic goal verdict inferred from post content.
 */
function goalAwareGroqFetch(options: {
  analysis?: Record<string, unknown>;
  goalMatch?: (postContent: string) => boolean;
} = {}) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      messages?: Array<{ content?: string }>;
    };
    const system = String(body.messages?.[0]?.content ?? "");
    const user = String(body.messages?.[1]?.content ?? "");
    if (/search plan/i.test(system)) {
      const isIndonesian = /butuh|jasa|website/i.test(user);
      const queries = isIndonesian
        ? ["butuh website", "cari jasa website", "butuh jasa website", "bikin website"]
        : ["need a website", "butuh website", "looking for web developer", "need a web app"];
      return chatResponse(
        JSON.stringify({
          summary: "Find business owners who need a website.",
          queries,
          criteria: {
            intents: ["needs_service"],
            include_keywords: ["website"],
            exclude_keywords: [],
            relevant_only: true,
          },
        }),
      );
    }
    const post =
      /\[POST_CONTENT_START\]([\s\S]*?)\[POST_CONTENT_END\]/.exec(user)?.[1] ??
      "";
    const matches =
      options.goalMatch?.(post) ?? !/lowongan|recruiter|job opening/i.test(post);
    return chatResponse(
      JSON.stringify(
        groqAnalysis({
          ...(matches
            ? { goal_match: true, goal_match_reason: "The author needs a website." }
            : { goal_match: false, goal_match_reason: "Job posting, not a buyer request." }),
          ...options.analysis,
        }),
      ),
    );
  }) as typeof fetch;
}

function goalPlannerResponse(): Response {
  return chatResponse(
    JSON.stringify({
      summary: "Find business owners who need a website.",
      queries: [
        "butuh website",
        "cari jasa website",
        "butuh jasa website",
        "bikin website",
      ],
      criteria: {
        intents: ["needs_service"],
        include_keywords: ["website"],
        exclude_keywords: [],
        relevant_only: true,
      },
    }),
  );
}

async function withAiEnv(
  options: {
    key?: string;
    fallback?: string;
    cap?: string;
    fallbackModels?: string;
  },
  fn: () => Promise<void>,
) {
  const originalFetch = globalThis.fetch;
  const keys = [
    "GROQ_API_KEY",
    "AI_FALLBACK_HEURISTIC_ON_429",
    "AI_ANALYSIS_CAP_PER_SEARCH",
    "GROQ_FALLBACK_MODELS",
  ] as const;
  const previous = new Map<string, string | undefined>();
  for (const key of keys) previous.set(key, process.env[key]);

  if (options.key === undefined) delete process.env.GROQ_API_KEY;
  else process.env.GROQ_API_KEY = options.key;

  if (options.fallback === undefined) {
    delete process.env.AI_FALLBACK_HEURISTIC_ON_429;
  } else {
    process.env.AI_FALLBACK_HEURISTIC_ON_429 = options.fallback;
  }

  if (options.cap === undefined) {
    process.env.AI_ANALYSIS_CAP_PER_SEARCH = "25";
  } else {
    process.env.AI_ANALYSIS_CAP_PER_SEARCH = options.cap;
  }

  process.env.GROQ_FALLBACK_MODELS = options.fallbackModels ?? "";

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

class FixedPostsConnector extends AuthorizedDataConnector {
  readonly source = "demo" as const;
  readonly capabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: false,
    requiresAccount: false,
    isLive: false,
    testData: true,
  };

  constructor(private readonly posts: ConnectorPost[]) {
    super();
  }

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Fixed posts test",
      kind: "mock",
      state: "available",
      available: true,
      message: "Fixed posts test",
      testData: true,
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    return {
      posts: this.posts.slice(0, input.limit),
      hasMore: this.posts.length > input.limit,
    };
  }
}

async function saveLearningProfile(
  store: DemoStore,
  userId: string,
  mutate: (
    preferences: ReturnType<typeof emptyLearnedPreferences>,
  ) => void,
): Promise<void> {
  const preferences = emptyLearnedPreferences();
  mutate(preferences);
  await store.saveUserLearningProfile({
    userId,
    feedbackFingerprint: `test-${userId}`,
    feedbackCount: preferences.relevantCount + preferences.irrelevantCount,
    relevantCount: preferences.relevantCount,
    irrelevantCount: preferences.irrelevantCount,
    lastLearnedAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:00:00.000Z",
    preferences,
  });
}

function fixedPosts(): ConnectorPost[] {
  const base = Date.parse("2026-12-25T09:00:00.000Z");
  return [
    {
      externalPostId: "fixed-job",
      authorIdentifier: "recruiter",
      content: "Lowongan web developer, kirim CV sekarang.",
      permalink: null,
      publishedAt: new Date(base).toISOString(),
      retrievedAt: "2026-12-25T09:30:00.000Z",
    },
    {
      externalPostId: "fixed-buyer",
      authorIdentifier: "bakery_owner",
      content: "Butuh jasa pembuatan website untuk toko kue saya.",
      permalink: null,
      publishedAt: new Date(base - 60_000).toISOString(),
      retrievedAt: "2026-12-25T09:30:00.000Z",
    },
  ];
}

describe("search orchestration", () => {
  it("queues search results quickly, then analyzes them with the heuristic and records history", async () => {
    const input = searchSchema.parse({
      keywords: ["web app", "online store"],
      source: "mock",
      limit: 4,
    });
    const outcome = await runSearch("search-user-1", input);

    assert.equal(outcome.source, "demo");
    assert.equal(outcome.status, "queued");
    assert.equal(outcome.history.status, "queued");
    assert.equal(outcome.history.completedAt, null);
    assert.ok(outcome.items.length > 0);
    assert.ok(outcome.items.length <= 4);
    assert.ok(outcome.note && /sample dataset/i.test(outcome.note));
    for (const item of outcome.items) {
      assert.equal(item.post.source, "demo");
      assert.ok(item.post.retrievedAt?.endsWith("Z"));
      assert.equal(item.analysis, null);
      assert.equal(item.analysisStatus, "pending");
      assert.equal(item.analysisError, null);
      assert.equal(item.analysisAttempts, 0);
      assert.equal(item.leadId, null);
    }

    const summary = await runSearchAnalysis(
      "search-user-1",
      outcome.history.id,
    );
    assert.ok(summary);
    assert.equal(summary.history.status, "completed");
    assert.equal(summary.history.errorMessage, null);
    assert.equal(summary.history.resultCount, summary.items.length);
    assert.ok(summary.history.completedAt?.endsWith("Z"));
    for (const item of summary.items) {
      assert.ok(item.analysis);
      assert.equal(item.analysis.modelProvider, "demo-heuristic");
      assert.equal(item.analysis.modelName, "heuristic");
      assert.equal(item.analysis.promptVersion, "v3.1");
      assert.equal(item.analysisStatus, "completed");
      assert.equal(item.analysisError, null);
      assert.equal(item.analysisAttempts, 1);
      assert.equal(item.leadId, null);
    }
    assert.equal(summary.metrics.completed, summary.items.length);
    assert.equal(summary.metrics.attempts, summary.items.length);

    assert.equal(summary.history.userId, "search-user-1");
    assert.equal(summary.history.dataSource, "demo");
    assert.equal(summary.history.keyword, "web app, online store");
    assert.deepEqual(summary.history.parameters.keywords, [
      "web app",
      "online store",
    ]);
    assert.equal(summary.history.parameters.limit, 4);
    assert.equal(summary.history.parameters.analyze, true);

    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-1", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].id, outcome.history.id);
    assert.equal(history[0].status, "completed");

    const storedResults = await getStore().then((store) =>
      store.getSearchHistoryResults("search-user-1", outcome.history.id),
    );
    assert.deepEqual(
      storedResults.map((item) => item.post.id),
      outcome.items.map((item) => item.post.id),
    );
    assert.ok(storedResults.every((item) => item.analysis !== null));
    assert.ok(storedResults.every((item) => item.analysisStatus === "completed"));
    assert.ok(storedResults.every((item) => item.analysisAttempts === 1));
    assert.ok(storedResults.every((item) => item.leadId === null));
  });

  it("returns and stores search results ordered by newest published date", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "demo",
      limit: 10,
      analyze: false,
    });
    const outcome = await runSearch("search-user-sort", input);
    assert.ok(outcome.items.length >= 3);
    const times = outcome.items.map((item) =>
      item.post.publishedAt ? Date.parse(item.post.publishedAt) : null,
    );
    for (let index = 1; index < times.length; index += 1) {
      const previous = times[index - 1];
      const current = times[index];
      if (previous === null) {
        assert.equal(current, null);
      } else if (current !== null) {
        assert.ok(previous >= current);
      }
    }
    assert.equal(outcome.items[0].post.externalPostId, "demo-031");

    const storedResults = await getStore().then((store) =>
      store.getSearchHistoryResults("search-user-sort", outcome.history.id),
    );
    assert.deepEqual(
      storedResults.map((item) => item.post.id),
      outcome.items.map((item) => item.post.id),
    );
  });

  it("plans a goal search, asks the LLM for a goal verdict, and keeps manual results visible", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      globalThis.fetch = goalAwareGroqFetch();
      const input = searchSchema.parse({
        goal: "saya ingin mencari customer yang butuh website",
        source: "demo",
        limit: 10,
      });
      const outcome = await runSearch("search-user-goal", input);
      assert.equal(
        outcome.history.parameters.goal,
        "saya ingin mencari customer yang butuh website",
      );
      assert.ok(outcome.history.parameters.plan);
      assert.equal(outcome.history.parameters.plan.source, "ai");
      assert.deepEqual(
        outcome.history.parameters.keywords,
        outcome.history.parameters.plan.queries,
      );
      assert.ok(
        outcome.history.parameters.plan.queries.some((query) =>
          /website/i.test(query),
        ),
      );
      assert.ok(outcome.items.length > 0);
      assert.ok(outcome.items.every((item) => item.analysisStatus === "pending"));
      assert.equal(outcome.history.status, "queued");

      const summary = await runSearchAnalysis(
        "search-user-goal",
        outcome.history.id,
      );
      assert.ok(summary);
      assert.equal(summary.history.status, "completed");
      assert.ok(summary.items.length > 0);
      assert.equal(summary.items.length, outcome.items.length);
      for (const item of summary.items) {
        assert.equal(item.analysisStatus, "completed");
        assert.equal(item.analysis?.promptVersion, "v3.1");
        assert.equal(
          item.analysis?.goalText,
          "saya ingin mencari customer yang butuh website",
        );
        assert.equal(typeof item.analysis?.goalMatch, "boolean");
      }
      const plan = outcome.history.parameters.plan;
      assert.ok(plan);
      assert.ok(
        summary.items.some((item) =>
          matchesSearchItemCriteria(item, plan.criteria),
        ),
      );
      assert.ok(
        summary.items.some(
          (item) => !matchesSearchItemCriteria(item, plan.criteria),
        ),
        "manual goal searches keep analyzed non-matching posts visible",
      );
    });
  });

  it("keeps all analyzed goal results visible while binding LLM goal verdicts to the saved goal", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      globalThis.fetch = goalAwareGroqFetch({
        goalMatch: (content) => !/lowongan/i.test(content),
      });
      const store = new DemoStore();
      const connector = new FixedPostsConnector(fixedPosts());
      const goal = "saya ingin mencari customer yang butuh website";
      const input = searchSchema.parse({
        goal,
        source: "demo",
        limit: 10,
      });

      const manual = await runSearch("goal-manual-user", input, {
        store,
        connector,
      });
      const manualSummary = await runSearchAnalysis(
        "goal-manual-user",
        manual.history.id,
        { store },
      );
      assert.ok(manualSummary);
      assert.deepEqual(
        manualSummary.items.map((item) => item.post.externalPostId).sort(),
        ["fixed-buyer", "fixed-job"],
        "manual goal search keeps analyzed posts visible for review",
      );
      const manualBuyer = manualSummary.items.find(
        (item) => item.post.externalPostId === "fixed-buyer",
      );
      const manualJob = manualSummary.items.find(
        (item) => item.post.externalPostId === "fixed-job",
      );
      assert.equal(manualBuyer?.analysis?.goalMatch, true);
      assert.equal(manualBuyer?.analysis?.goalText, goal);
      assert.equal(manualJob?.analysis?.goalMatch, false);
      assert.equal(manualJob?.analysis?.goalText, goal);

      const scheduled = await runSearch("goal-scheduled-user", input, {
        store,
        connector,
        scheduled: true,
      });
      const scheduledSummary = await runSearchAnalysis(
        "goal-scheduled-user",
        scheduled.history.id,
        { store },
      );
      assert.ok(scheduledSummary);
      assert.deepEqual(
        scheduledSummary.items.map((item) => item.post.externalPostId).sort(),
        ["fixed-buyer", "fixed-job"],
        "scheduled goal searches keep LLM-judged mismatches visible for review",
      );
    });
  });

  it("re-analyzes stored heuristic, unverified, and goal-mismatched analyses against the current goal", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      globalThis.fetch = goalAwareGroqFetch();
      const goal = "saya ingin mencari customer yang butuh website";
      const store = new DemoStore();
      const cases: Array<{
        label: string;
        modelProvider: string;
        goalMatch: boolean | null;
        goalText: string;
      }> = [
        {
          label: "heuristic",
          modelProvider: "demo-heuristic",
          goalMatch: true,
          goalText: goal,
        },
        {
          label: "missing-verdict",
          modelProvider: "groq:test-model",
          goalMatch: null,
          goalText: goal,
        },
        {
          label: "goal-mismatch",
          modelProvider: "groq:test-model",
          goalMatch: true,
          goalText: "butuh desain logo",
        },
      ];
      for (const testCase of cases) {
        const userId = `goal-reanalysis-${testCase.label}-${crypto.randomUUID()}`;
        const connector = new FixedPostsConnector([
          fixedPosts().find((post) => post.externalPostId === "fixed-buyer")!,
        ]);
        const outcome = await runSearch(
          userId,
          searchSchema.parse({ goal, source: "demo", limit: 5 }),
          { store, connector },
        );
        const initial = await store.getSearchHistoryResults(
          userId,
          outcome.history.id,
        );
        const post = initial[0].post;
        await store.upsertAnalysis({
          userId,
          postId: post.id,
          isRelevant: true,
          classification: "Website Development Needed",
          intent: "Stale analysis",
          businessContext: "A local bakery",
          requirements: ["Menu page"],
          intentScore: 90,
          relevanceScore: 90,
          specificityScore: 85,
          opportunityScore: 90,
          score: 95,
          priority: "High",
          explanation: "Stale explanation.",
          suggestedReply: "Stale draft.",
          modelProvider: testCase.modelProvider,
          modelName: "stale-model",
          promptVersion: "v3.0",
          goalMatch: testCase.goalMatch,
          goalMatchReason: "Stale verdict.",
          goalText: testCase.goalText,
        });

        const summary = await runSearchAnalysis(userId, outcome.history.id, {
          store,
        });
        assert.ok(summary, testCase.label);
        assert.equal(summary.history.status, "completed", testCase.label);
        const item = summary.items.find(
          (candidate) => candidate.post.id === post.id,
        );
        assert.ok(item, testCase.label);
        assert.equal(item.analysisStatus, "completed", testCase.label);
        assert.match(
          item.analysis?.modelProvider ?? "",
          /^groq:/,
          testCase.label,
        );
        assert.equal(item.analysis?.goalMatch, true, testCase.label);
        assert.equal(item.analysis?.goalText, goal, testCase.label);
        assert.equal(item.analysis?.promptVersion, "v3.1", testCase.label);
        assert.notEqual(item.analysis?.intent, "Stale analysis", testCase.label);
        assert.notEqual(item.analysis?.explanation, "Stale explanation.", testCase.label);
      }
    });
  });

  it("persists stale goal re-analysis failures instead of storing another heuristic fallback", async () => {
    await withAiEnv({ key: "test-key", fallback: "true" }, async () => {
      const goal = "saya ingin mencari customer yang butuh website";
      const store = new DemoStore();
      const connector = new FixedPostsConnector([
        fixedPosts().find((post) => post.externalPostId === "fixed-buyer")!,
      ]);
      let analysisCalls = 0;
      globalThis.fetch = (async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ content?: string }>;
        };
        const system = String(body.messages?.[0]?.content ?? "");
        if (/search plan/i.test(system)) return goalPlannerResponse();
        analysisCalls += 1;
        return new Response(
          JSON.stringify({ error: { message: "rate limited" } }),
          { status: 429 },
        );
      }) as typeof fetch;

      const userId = `goal-failure-${crypto.randomUUID()}`;
      const outcome = await runSearch(
        userId,
        searchSchema.parse({ goal, source: "demo", limit: 5 }),
        { store, connector },
      );
      const initial = await store.getSearchHistoryResults(
        userId,
        outcome.history.id,
      );
      const post = initial[0].post;
      await store.upsertAnalysis({
        userId,
        postId: post.id,
        isRelevant: true,
        classification: "Website Development Needed",
        intent: "Stale heuristic analysis",
        businessContext: null,
        requirements: [],
        intentScore: 80,
        relevanceScore: 80,
        specificityScore: 70,
        opportunityScore: 75,
        score: 82,
        priority: "High",
        explanation: "Stale heuristic explanation.",
        suggestedReply: "Stale draft.",
        modelProvider: "demo-heuristic",
        modelName: "heuristic",
        promptVersion: "v3.0",
        goalMatch: null,
        goalMatchReason: null,
        goalText: goal,
      });

      const summary = await runSearchAnalysis(userId, outcome.history.id, {
        store,
      });
      assert.ok(summary);
      assert.ok(analysisCalls > 0);
      assert.equal(summary.history.status, "partial");
      assert.equal(summary.history.errorCode, "AI_RATE_LIMIT");
      assert.equal(
        summary.metrics.heuristic,
        1,
        "the stale heuristic row remains visible until a successful LLM re-analysis replaces it",
      );
      const failed = summary.items.find((item) => item.post.id === post.id);
      assert.ok(failed);
      assert.equal(failed.analysisStatus, "failed");
      assert.equal(failed.analysisErrorCode, "AI_RATE_LIMIT");
      assert.equal(failed.analysisAttempts, 1);
      assert.equal(
        failed.analysis?.modelProvider,
        "demo-heuristic",
        "the failed re-analysis must not overwrite or replace the stale row with another heuristic",
      );
      const stored = await store.getAnalysisByPost(userId, post.id);
      assert.equal(stored?.modelProvider, "demo-heuristic");
      assert.equal(stored?.intent, "Stale heuristic analysis");
    });
  });

  it("fails a goal analysis that omits the boolean goal verdict instead of falling back", async () => {
    await withAiEnv({ key: "test-key", fallback: "true" }, async () => {
      const goal = "saya ingin mencari customer yang butuh website";
      const store = new DemoStore();
      const connector = new FixedPostsConnector([
        fixedPosts().find((post) => post.externalPostId === "fixed-buyer")!,
      ]);
      let analysisCalls = 0;
      globalThis.fetch = (async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ content?: string }>;
        };
        const system = String(body.messages?.[0]?.content ?? "");
        if (/search plan/i.test(system)) return goalPlannerResponse();
        analysisCalls += 1;
        return chatResponse(JSON.stringify(groqAnalysis()));
      }) as typeof fetch;

      const userId = `goal-missing-verdict-${crypto.randomUUID()}`;
      const outcome = await runSearch(
        userId,
        searchSchema.parse({ goal, source: "demo", limit: 5 }),
        { store, connector },
      );
      const summary = await runSearchAnalysis(userId, outcome.history.id, {
        store,
      });
      assert.ok(summary);
      assert.ok(analysisCalls > 0);
      assert.equal(summary.history.status, "partial");
      assert.equal(summary.history.errorCode, "AI_ANALYSIS_PARTIAL");
      assert.equal(summary.metrics.heuristic, 0);
      assert.equal(summary.items.length, 1);
      assert.equal(summary.items[0].analysis, null);
      assert.equal(summary.items[0].analysisStatus, "failed");
      assert.equal(summary.items[0].analysisErrorCode, "AI_INVALID_RESPONSE");
      assert.match(
        summary.items[0].analysisError ?? "",
        /goal match verdict/i,
      );
    });
  });

  it("prioritizes promising candidates when the analysis cap is smaller than the result page", async () => {
    await withAiEnv({ key: "test-key", cap: "1" }, async () => {
      globalThis.fetch = goalAwareGroqFetch();
      const store = new DemoStore();
      const connector = new FixedPostsConnector([
        {
          externalPostId: "fixed-job",
          authorIdentifier: "recruiter",
          content: "Lowongan admin, kirim CV sekarang.",
          permalink: null,
          publishedAt: "2026-12-25T09:00:00.000Z",
          retrievedAt: "2026-12-25T09:30:00.000Z",
        },
        fixedPosts().find((post) => post.externalPostId === "fixed-buyer")!,
      ]);
      const outcome = await runSearch(
        "goal-priority-user",
        searchSchema.parse({
          goal: "saya ingin mencari customer yang butuh website",
          source: "demo",
          limit: 2,
        }),
        { store, connector },
      );
      assert.equal(outcome.items.length, 2);
      const byId = new Map(
        outcome.items.map((item) => [item.post.externalPostId, item]),
      );
      assert.equal(byId.get("fixed-buyer")?.analysisStatus, "pending");
      assert.equal(byId.get("fixed-buyer")?.analysisDeferred, false);
      assert.equal(byId.get("fixed-job")?.analysisStatus, "pending");
      assert.equal(byId.get("fixed-job")?.analysisDeferred, true);
      assert.equal(byId.get("fixed-job")?.analysisErrorCode, null);
      assert.match(outcome.note ?? "", /queued for background analysis/);

      const seenBefore = await store.findSeenExternalPostIds(
        "goal-priority-user",
        "demo",
        ["fixed-buyer", "fixed-job"],
      );
      assert.deepEqual([...seenBefore], ["fixed-buyer"]);

      const summary = await runSearchAnalysis(
        "goal-priority-user",
        outcome.history.id,
        { store },
      );
      assert.ok(summary);
      assert.equal(summary.history.status, "completed");
      assert.equal(summary.metrics.completed, 2);
      assert.equal(summary.metrics.skipped, 0);
      assert.equal(summary.metrics.attempts, 2);
      const seenAfter = await store.findSeenExternalPostIds(
        "goal-priority-user",
        "demo",
        ["fixed-buyer", "fixed-job"],
      );
      assert.deepEqual([...seenAfter].sort(), ["fixed-buyer", "fixed-job"]);
    });
  });

  it("personalizes the next search plan and candidate priority from learned feedback", async () => {
    await withAiEnv({ cap: "1" }, async () => {
      const store = new DemoStore();
      const userId = "goal-learned-priority-user";
      await saveLearningProfile(store, userId, (preferences) => {
        preferences.relevantCount = 1;
        preferences.preferredTopics = ["kasir"];
        preferences.preferredKeywords = ["qris"];
        preferences.relevanceCauses = ["Butuh website kasir dengan QRIS"];
      });
      const base = Date.parse("2026-12-25T09:00:00.000Z");
      const connector = new FixedPostsConnector([
        {
          externalPostId: "plain-buyer",
          authorIdentifier: "plain_owner",
          content: "Butuh jasa pembuatan website untuk toko kue saya.",
          permalink: null,
          publishedAt: new Date(base).toISOString(),
          retrievedAt: "2026-12-25T09:30:00.000Z",
        },
        {
          externalPostId: "learned-buyer",
          authorIdentifier: "kasir_owner",
          content: "Butuh website kasir custom dengan QRIS untuk toko saya.",
          permalink: null,
          publishedAt: new Date(base - 60_000).toISOString(),
          retrievedAt: "2026-12-25T09:30:00.000Z",
        },
      ]);
      const outcome = await runSearch(
        userId,
        searchSchema.parse({
          goal: "saya ingin mencari customer yang butuh website",
          source: "demo",
          limit: 2,
        }),
        { store, connector },
      );
      const plan = outcome.history.parameters.plan;
      assert.ok(plan);
      assert.ok(
        plan.queries.some((query) => /kasir|qris/i.test(query)),
        `expected learned query in plan: ${JSON.stringify(plan.queries)}`,
      );
      assert.ok(plan.criteria.includeKeywords.includes("kasir"));
      assert.ok(plan.criteria.includeKeywords.includes("qris"));
      const byId = new Map(
        outcome.items.map((item) => [item.post.externalPostId, item]),
      );
      assert.equal(byId.get("learned-buyer")?.analysisDeferred, false);
      assert.equal(byId.get("plain-buyer")?.analysisDeferred, true);
    });
  });

  it("ranks scheduled candidates with learned preferences before applying the limit", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      globalThis.fetch = goalAwareGroqFetch();
      const store = new DemoStore();
      const userId = "goal-learned-scheduled-user";
      await saveLearningProfile(store, userId, (preferences) => {
        preferences.relevantCount = 1;
        preferences.preferredTopics = ["kasir"];
        preferences.preferredKeywords = ["qris"];
      });
      const base = Date.parse("2026-12-25T09:00:00.000Z");
      const connector = new FixedPostsConnector([
        {
          externalPostId: "plain-buyer",
          authorIdentifier: "plain_owner",
          content: "Butuh jasa pembuatan website untuk toko kue saya.",
          permalink: null,
          publishedAt: new Date(base).toISOString(),
          retrievedAt: "2026-12-25T09:30:00.000Z",
        },
        {
          externalPostId: "learned-buyer",
          authorIdentifier: "kasir_owner",
          content: "Butuh website kasir custom dengan QRIS untuk toko saya.",
          permalink: null,
          publishedAt: new Date(base - 60_000).toISOString(),
          retrievedAt: "2026-12-25T09:30:00.000Z",
        },
      ]);
      const outcome = await runSearch(
        userId,
        searchSchema.parse({
          goal: "saya ingin mencari customer yang butuh website",
          source: "demo",
          limit: 1,
        }),
        { store, connector, scheduled: true },
      );
      assert.deepEqual(
        outcome.items.map((item) => item.post.externalPostId),
        ["learned-buyer"],
      );
      const summary = await runSearchAnalysis(userId, outcome.history.id, {
        store,
      });
      assert.ok(summary);
      assert.deepEqual(
        summary.items.map((item) => item.post.externalPostId),
        ["learned-buyer"],
      );
      assert.equal(summary.items[0]?.analysisStatus, "completed");
      assert.equal(summary.items[0]?.analysis?.goalMatch, true);
    });
  });

  it("applies the selected post language to planning and results", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      globalThis.fetch = goalAwareGroqFetch();
      const input = searchSchema.parse({
        goal: "saya ingin mencari orang yang butuh website",
        source: "demo",
        limit: 10,
        language: "id",
      });
      const outcome = await runSearch("search-user-language-id", input);
      assert.equal(outcome.history.parameters.language, "id");
      assert.ok(outcome.history.parameters.plan);
      assert.ok(
        outcome.history.parameters.plan.queries.every(hasIndonesianQuery),
      );
      assert.ok(outcome.items.length > 0);
      for (const item of outcome.items) {
        assert.equal(detectPostLanguage(item.post.content), "id");
      }

      const summary = await runSearchAnalysis(
        "search-user-language-id",
        outcome.history.id,
      );
      assert.ok(summary);
      assert.equal(summary.history.status, "completed");
      assert.ok(summary.items.length > 0);
      for (const item of summary.items) {
        assert.equal(item.analysisStatus, "completed");
        assert.equal(detectPostLanguage(item.post.content), "id");
      }
      assert.ok(
        summary.items.some((item) => item.analysis?.postIntent === "needs_service"),
      );
    });
  });

  it("filters keyword search results by the selected post language", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "demo",
      limit: 20,
      analyze: false,
      language: "en",
    });
    const outcome = await runSearch("search-user-language-en", input);
    assert.equal(outcome.history.parameters.language, "en");
    assert.ok(outcome.items.length > 0);
    for (const item of outcome.items) {
      assert.equal(detectPostLanguage(item.post.content), "en");
    }
  });

  it("skips AI analysis when analyze is false", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "demo",
      limit: 2,
      analyze: false,
    });
    const outcome = await runSearch("search-user-2", input);
    assert.ok(outcome.items.length > 0);
    assert.equal(outcome.status, "completed");
    for (const item of outcome.items) {
      assert.equal(item.analysis, null);
      assert.equal(item.analysisError, null);
      assert.equal(item.analysisStatus, "skipped");
    }
    assert.equal(outcome.history.parameters.analyze, false);

    const storedResults = await getStore().then((store) =>
      store.getSearchHistoryResults("search-user-2", outcome.history.id),
    );
    assert.deepEqual(
      storedResults.map((item) => item.post.id),
      outcome.items.map((item) => item.post.id),
    );
    assert.ok(storedResults.every((item) => item.analysis === null));
    assert.ok(storedResults.every((item) => item.analysisStatus === "skipped"));
  });

  it("never returns posts that already appeared in earlier searches (TC-008)", async () => {
    const firstInput = searchSchema.parse({
      keywords: ["web app"],
      source: "demo",
      limit: 2,
      analyze: false,
    });
    const first = await runSearch("search-user-3", firstInput);
    assert.ok(first.items.length > 0);
    const firstExternalIds = new Set(
      first.items.map((item) => item.post.externalPostId),
    );

    const second = await runSearch("search-user-3", {
      ...firstInput,
      limit: 10,
    });
    assert.ok(second.items.length > 0);
    assert.ok(
      second.items.every(
        (item) => !firstExternalIds.has(item.post.externalPostId),
      ),
    );

    const third = await runSearch("search-user-3", firstInput);
    assert.equal(third.status, "empty");
    assert.deepEqual(third.items, []);
    assert.match(third.note ?? "", /previously seen|earlier searches/i);
  });

  it("applies WIB date filters to search results and records them in history", async () => {
    const input = searchSchema.parse({
      keywords: ["website", "web"],
      source: "demo",
      limit: 10,
      analyze: false,
      dateFrom: "2026-12-22",
      dateTo: "2026-12-22",
    });
    const outcome = await runSearch("search-user-4", input);
    assert.ok(outcome.items.length > 0);
    for (const item of outcome.items) {
      assert.ok(item.post.publishedAt);
      assert.equal(
        getWibDateString(new Date(item.post.publishedAt)),
        "2026-12-22",
      );
    }
    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-4", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].status, "completed");
    assert.equal(history[0].parameters.dateFrom, "2026-12-22");
    assert.equal(history[0].parameters.dateTo, "2026-12-22");
  });

  it("blocks disabled third-party sources and records a safe error code", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "ckelepel_threads",
      limit: 5,
    });
    await assert.rejects(
      runSearch("search-user-5", input),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "disabled" &&
        !error.message.includes("REV-"),
    );
    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-5", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].status, "failed");
    assert.equal(history[0].errorCode, "SOURCE_DISABLED");
    assert.equal(history[0].resultCount, 0);
  });

  it("rejects the optional Meta Threads API source while it is disabled", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "threads_authorized_api",
      limit: 2,
    });
    await assert.rejects(
      runSearch("search-user-5b", input),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "disabled",
    );
    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-5b", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].status, "failed");
    assert.equal(history[0].errorCode, "SOURCE_DISABLED");
    assert.ok(/Live Threads search/.test(history[0].errorMessage ?? ""));
  });

  it("keeps posts with null analysis and marks partial when AI fails (TC-009)", async () => {
    await withAiEnv({ key: "test-key", fallback: "false" }, async () => {
      globalThis.fetch = (async () =>
        chatResponse("{bad json")) as typeof fetch;
      const input = searchSchema.parse({
        keywords: ["web app"],
        source: "demo",
        limit: 1,
      });
      const outcome = await runSearch("search-user-6", input);
      assert.equal(outcome.status, "queued");
      assert.equal(outcome.items[0].analysis, null);
      assert.equal(outcome.items[0].analysisStatus, "pending");

      const summary = await runSearchAnalysis(
        "search-user-6",
        outcome.history.id,
      );
      assert.ok(summary);
      assert.equal(summary.items.length, 1);
      assert.equal(summary.items[0].analysis, null);
      assert.ok(summary.items[0].analysisError);
      assert.equal(summary.items[0].analysisStatus, "failed");
      assert.equal(summary.items[0].analysisErrorCode, "AI_INVALID_RESPONSE");
      assert.equal(summary.items[0].analysisAttempts, 1);
      assert.equal(summary.history.status, "partial");
      assert.equal(summary.history.errorCode, "AI_ANALYSIS_PARTIAL");
      assert.match(
        summary.history.errorMessage ?? "",
        /AI analysis failed for 1 of 1 post/,
      );
      assert.equal(summary.history.resultCount, 1);
      assert.equal(summary.metrics.failed, 1);

      // Failed posts can still be saved as leads and receive a deterministic
      // relevant/not-relevant classification.
      const lead = await saveLeadForUser("search-user-6", summary.items[0].post.id);
      const detail = await getStore().then((store) =>
        store.getLeadDetail("search-user-6", lead.id),
      );
      assert.ok(detail);
      assert.equal(detail.analysis.modelProvider, "demo-heuristic");
      assert.equal(detail.analysis.promptVersion, "v3.1");
      assert.equal(typeof detail.analysis.isRelevant, "boolean");
      assert.ok(detail.analysis.classification.length > 0);
      if (!detail.analysis.isRelevant) {
        assert.ok(
          detail.analysis.classification === "Not Relevant" ||
            detail.analysis.classification === "General Business Discussion",
        );
      }
    });
  });

  it("falls back to the heuristic so failed inference still gets relevant/not-relevant", async () => {
    await withAiEnv({ key: "test-key", fallback: "true" }, async () => {
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return chatResponse("{bad json");
      }) as typeof fetch;
      const input = searchSchema.parse({
        keywords: ["web app"],
        source: "demo",
        limit: 1,
      });
      const outcome = await runSearch("search-user-heuristic-invalid", input);
      const summary = await runSearchAnalysis(
        "search-user-heuristic-invalid",
        outcome.history.id,
      );
      assert.ok(summary);
      assert.equal(calls, 2);
      assert.equal(summary.history.status, "completed");
      assert.equal(summary.items[0].analysisStatus, "completed");
      assert.equal(
        summary.items[0].analysis?.modelProvider,
        "demo-heuristic",
      );
      assert.equal(typeof summary.items[0].analysis?.isRelevant, "boolean");
      assert.equal(summary.metrics.heuristic, 1);
    });
  });

  it("sends every queued post to the full LLM without a local prefilter short-circuit", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return chatResponse(JSON.stringify(groqAnalysis()));
      }) as typeof fetch;
      const input = searchSchema.parse({
        keywords: ["fancy website"],
        source: "demo",
        limit: 1,
      });
      const outcome = await runSearch("search-user-prefilter", input);
      assert.equal(outcome.items.length, 1);
      const summary = await runSearchAnalysis(
        "search-user-prefilter",
        outcome.history.id,
      );
      assert.ok(summary);
      assert.equal(calls, 1);
      assert.equal(summary.items[0].analysisStatus, "completed");
      assert.match(summary.items[0].analysis?.modelProvider ?? "", /^groq:/);
      assert.equal(summary.items[0].analysis?.isRelevant, true);
      assert.equal(summary.metrics.heuristic, 0);
    });
  });

  it("uses a fallback model and stores its provenance", async () => {
    await withAiEnv(
      { key: "test-key", fallbackModels: "fallback-model" },
      async () => {
        const models: string[] = [];
        globalThis.fetch = (async (_input, init) => {
          const body = JSON.parse(String(init?.body)) as { model: string };
          models.push(body.model);
          if (body.model === "fallback-model") {
            return chatResponse(JSON.stringify(groqAnalysis()));
          }
          return new Response(
            JSON.stringify({ error: { message: "rate limited" } }),
            { status: 429, headers: { "Retry-After": "120" } },
          );
        }) as typeof fetch;
        const input = searchSchema.parse({
          keywords: ["web app"],
          source: "demo",
          limit: 1,
        });
        const outcome = await runSearch("search-user-model-fallback", input);
        const summary = await runSearchAnalysis(
          "search-user-model-fallback",
          outcome.history.id,
        );
        assert.ok(summary);
        assert.deepEqual(models, ["openai/gpt-oss-20b", "fallback-model"]);
        assert.equal(summary.items[0].analysisStatus, "completed");
        assert.equal(
          summary.items[0].analysis?.modelProvider,
          "groq:fallback-model",
        );
        assert.equal(
          summary.items[0].analysis?.modelName,
          "fallback-model",
        );
      },
    );
  });

  it("falls back to the labeled local heuristic after exhausted 429 retries", async () => {
    await withAiEnv(
      { key: "test-key", fallback: "true" },
      async () => {
        let calls = 0;
        globalThis.fetch = (async () => {
          calls += 1;
          return new Response(
            JSON.stringify({ error: { message: "rate limited" } }),
            { status: 429 },
          );
        }) as typeof fetch;
        const input = searchSchema.parse({
          keywords: ["web app"],
          source: "demo",
          limit: 1,
        });
        const outcome = await runSearch("search-user-fallback", input);
        const summary = await runSearchAnalysis(
          "search-user-fallback",
          outcome.history.id,
        );
        assert.ok(summary);
        assert.equal(calls, 4);
        assert.equal(summary.history.status, "completed");
        assert.equal(summary.history.errorCode, null);
        assert.equal(summary.items[0].analysisStatus, "completed");
        assert.equal(
          summary.items[0].analysis?.modelProvider,
          "demo-heuristic",
        );
        assert.equal(summary.items[0].analysis?.modelName, "heuristic");
        assert.equal(summary.metrics.heuristic, 1);
        assert.equal(summary.metrics.rateLimited, 0);
      },
    );
  });

  it("falls back to the heuristic on 429 when Retry-After exceeds the batch budget", async () => {
    await withAiEnv(
      { key: "test-key", fallback: "true" },
      async () => {
        let calls = 0;
        globalThis.fetch = (async () => {
          calls += 1;
          return new Response(
            JSON.stringify({ error: { message: "rate limited" } }),
            { status: 429, headers: { "Retry-After": "120" } },
          );
        }) as typeof fetch;
        const input = searchSchema.parse({
          keywords: ["web app"],
          source: "demo",
          limit: 1,
        });
        const outcome = await runSearch("search-user-budget-429", input);
        const batch = await processSearchAnalysisBatch(
          "search-user-budget-429",
          outcome.history.id,
          { budgetMs: 45_000 },
        );
        assert.ok(batch);
        assert.equal(batch.done, true);
        assert.equal(batch.items.length, 1);
        assert.equal(batch.history.status, "completed");
        assert.equal(batch.items[0].analysisStatus, "completed");
        assert.equal(
          batch.items[0].analysis?.modelProvider,
          "demo-heuristic",
        );
        assert.equal(calls, 1);
      },
    );
  });

  it("records rate-limit failures and retries only failed analyses", async () => {
    await withAiEnv(
      { key: "test-key", fallback: "false" },
      async () => {
        let mode: "rate" | "ok" = "rate";
        let calls = 0;
        globalThis.fetch = (async () => {
          calls += 1;
          if (mode === "rate") {
            return new Response(
              JSON.stringify({ error: { message: "rate limited" } }),
              { status: 429 },
            );
          }
          return chatResponse(JSON.stringify(groqAnalysis()));
        }) as typeof fetch;

        const input = searchSchema.parse({
          keywords: ["web app"],
          source: "demo",
          limit: 1,
        });
        const outcome = await runSearch("search-user-retry", input);
        const first = await runSearchAnalysis(
          "search-user-retry",
          outcome.history.id,
        );
        assert.ok(first);
        assert.equal(calls, 4);
        assert.equal(first.history.status, "partial");
        assert.equal(first.history.errorCode, "AI_RATE_LIMIT");
        assert.match(first.history.errorMessage ?? "", /rate limiting/i);
        assert.equal(first.items[0].analysis, null);
        assert.equal(first.items[0].analysisStatus, "failed");
        assert.equal(first.items[0].analysisErrorCode, "AI_RATE_LIMIT");
        assert.equal(first.items[0].analysisAttempts, 1);
        assert.equal(first.metrics.rateLimited, 1);

        const retryRequest = await requestSearchAnalysisRetry(
          "search-user-retry",
          outcome.history.id,
        );
        assert.equal(retryRequest.eligible, 1);
        assert.equal(retryRequest.queued, true);
        assert.equal(retryRequest.alreadyRunning, false);
        assert.equal(retryRequest.history.status, "queued");

        mode = "ok";
        const retried = await runSearchAnalysis(
          "search-user-retry",
          outcome.history.id,
          { retry: true },
        );
        assert.ok(retried);
        assert.equal(calls, 5);
        assert.equal(retried.history.status, "completed");
        assert.equal(retried.history.errorCode, null);
        assert.equal(retried.items[0].analysisStatus, "completed");
        assert.equal(retried.items[0].analysis?.classification, "Website Development Needed");
        assert.equal(retried.items[0].analysisAttempts, 2);

        // A second retry has nothing left to process and must not call AI again.
        const noop = await runSearchAnalysis(
          "search-user-retry",
          outcome.history.id,
          { retry: true },
        );
        assert.ok(noop);
        assert.equal(calls, 5);
        assert.equal(noop.items[0].analysis?.id, retried.items[0].analysis?.id);
        assert.equal(noop.items[0].analysisAttempts, 2);
      },
    );
  });

  it("reuses successful analyses across re-runs and searches without overwriting them", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      let calls = 0;
      let intent = "First analysis";
      globalThis.fetch = (async () => {
        calls += 1;
        return chatResponse(JSON.stringify(groqAnalysis({ intent })));
      }) as typeof fetch;
      const input = searchSchema.parse({
        // Unique sample keyword so the repeated search has no unseen match.
        keywords: ["physiotherapy"],
        source: "demo",
        limit: 1,
      });
      const outcome = await runSearch("search-user-idem", input);
      const first = await runSearchAnalysis(
        "search-user-idem",
        outcome.history.id,
      );
      assert.ok(first);
      assert.equal(calls, 1);
      assert.equal(first.items[0].analysis?.intent, "First analysis");
      const analysisId = first.items[0].analysis?.id;

      intent = "Should not overwrite";
      const again = await runSearchAnalysis(
        "search-user-idem",
        outcome.history.id,
        { retry: true },
      );
      assert.ok(again);
      assert.equal(calls, 1);
      assert.equal(again.items[0].analysis?.id, analysisId);
      assert.equal(again.items[0].analysis?.intent, "First analysis");
      assert.equal(again.items[0].analysisAttempts, 1);

      const repeated = await runSearch("search-user-idem", input);
      assert.equal(calls, 1);
      assert.equal(repeated.status, "empty");
      assert.deepEqual(repeated.items, []);
      assert.match(repeated.note ?? "", /earlier searches/i);
    });
  });

  it("processes analysis in bounded batches and resumes the remaining queue", async () => {
    const input = searchSchema.parse({
      keywords: ["web app"],
      source: "demo",
      limit: 2,
    });
    const outcome = await runSearch("search-user-batch", input);
    assert.equal(outcome.status, "queued");

    const stalled = await processSearchAnalysisBatch(
      "search-user-batch",
      outcome.history.id,
      { budgetMs: 1 },
    );
    assert.ok(stalled);
    assert.equal(stalled.processed, 0);
    assert.equal(stalled.remaining, 2);
    assert.equal(stalled.done, false);
    assert.equal(stalled.history.status, "queued");
    assert.ok(stalled.items.every((item) => item.analysisStatus === "pending"));

    const finished = await processSearchAnalysisBatch(
      "search-user-batch",
      outcome.history.id,
      { budgetMs: 60_000, minItemBudgetMs: 0 },
    );
    assert.ok(finished);
    assert.equal(finished.done, true);
    assert.equal(finished.processed, 2);
    assert.equal(finished.remaining, 0);
    assert.equal(finished.history.status, "completed");
    assert.ok(finished.items.every((item) => item.analysisStatus === "completed"));
    assert.ok(finished.items.every((item) => item.analysisAttempts === 1));
  });

  it("defers an analysis back to pending when the limiter would wait past the deadline", async () => {
    const previous = {
      requests: process.env.AI_REQUESTS_PER_MIN,
      tokens: process.env.AI_TOKEN_BUDGET_PER_MIN,
      interval: process.env.AI_MIN_REQUEST_INTERVAL_MS,
    };
    process.env.AI_REQUESTS_PER_MIN = "1";
    process.env.AI_TOKEN_BUDGET_PER_MIN = "200000";
    process.env.AI_MIN_REQUEST_INTERVAL_MS = "0";
    resetAiRequestLimiter();
    try {
      await withAiEnv({ key: "test-key", fallback: "true" }, async () => {
        let calls = 0;
        globalThis.fetch = (async () => {
          calls += 1;
          return chatResponse(JSON.stringify(groqAnalysis()));
        }) as typeof fetch;

        const input = searchSchema.parse({
          keywords: ["web app"],
          source: "demo",
          limit: 2,
        });
        const outcome = await runSearch(
          "search-user-limiter-deadline",
          input,
        );
        assert.equal(outcome.items.length, 2);

        const batch = await processSearchAnalysisBatch(
          "search-user-limiter-deadline",
          outcome.history.id,
          { budgetMs: 45_000, minItemBudgetMs: 0 },
        );
        assert.ok(batch);
        assert.equal(calls, 1);
        assert.equal(batch.done, false);
        assert.equal(batch.deferred, true);
        assert.equal(batch.remaining, 1);
        assert.equal(batch.backlogEtaMs, 60_000);
        const statuses = batch.items
          .map((item) => item.analysisStatus)
          .sort();
        assert.deepEqual(statuses, ["completed", "pending"]);
        const pending = batch.items.find(
          (item) => item.analysisStatus === "pending",
        );
        assert.ok(pending);
        assert.equal(pending.analysis, null);
        assert.equal(pending.analysisErrorCode, null);
        assert.equal(pending.analysisAttempts, 1);
      });
    } finally {
      if (previous.requests === undefined) {
        delete process.env.AI_REQUESTS_PER_MIN;
      } else {
        process.env.AI_REQUESTS_PER_MIN = previous.requests;
      }
      if (previous.tokens === undefined) {
        delete process.env.AI_TOKEN_BUDGET_PER_MIN;
      } else {
        process.env.AI_TOKEN_BUDGET_PER_MIN = previous.tokens;
      }
      if (previous.interval === undefined) {
        delete process.env.AI_MIN_REQUEST_INTERVAL_MS;
      } else {
        process.env.AI_MIN_REQUEST_INTERVAL_MS = previous.interval;
      }
      resetAiRequestLimiter();
    }
  });

  it("reclaims a stale running analysis after its lease expires", async () => {
    const input = searchSchema.parse({
      keywords: ["web app"],
      source: "demo",
      limit: 1,
    });
    const outcome = await runSearch("search-user-stale", input);
    const store = await getStore();
    await store.updateSearchResultStatus(
      "search-user-stale",
      outcome.history.id,
      outcome.items[0].post.id,
      {
        analysisStatus: "running",
        analysisAttempts: 0,
        leaseExpiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
    );

    const finished = await processSearchAnalysisBatch(
      "search-user-stale",
      outcome.history.id,
      { budgetMs: 60_000, minItemBudgetMs: 0 },
    );
    assert.ok(finished);
    assert.equal(finished.done, true);
    assert.equal(finished.items[0].analysisStatus, "completed");
    assert.equal(finished.items[0].analysisAttempts, 1);
    assert.equal(finished.items[0].analysisLeaseExpiresAt, null);
  });

  it("resumes abandoned queued searches in the background queue", async () => {
    const userId = "search-user-resume-queue";
    const older = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["landing page"],
        source: "demo",
        limit: 1,
      }),
    );
    const newer = await runSearch(
      userId,
      searchSchema.parse({
        keywords: ["coffee"],
        source: "demo",
        limit: 1,
      }),
    );
    assert.equal(older.status, "queued");
    assert.equal(newer.status, "queued");

    const excluded = await processNextSearchAnalysisBatch(userId, {
      excludeHistoryId: newer.history.id,
      budgetMs: 60_000,
      minItemBudgetMs: 0,
    });
    assert.ok(excluded.history);
    assert.equal(excluded.history.id, older.history.id);
    assert.equal(excluded.history.status, "completed");
    assert.equal(excluded.done, true);
    // The only remaining active history is the excluded one, so the watcher
    // stops instead of racing the results view that owns it.
    assert.equal(excluded.hasActive, false);

    const latest = await processNextSearchAnalysisBatch(userId, {
      budgetMs: 60_000,
      minItemBudgetMs: 0,
    });
    assert.ok(latest.history);
    assert.equal(latest.history.id, newer.history.id);
    assert.equal(latest.history.status, "completed");
    assert.equal(latest.done, true);
    assert.equal(latest.hasActive, false);

    const idle = await processNextSearchAnalysisBatch(userId);
    assert.equal(idle.history, null);
    assert.equal(idle.processed, 0);
    assert.equal(idle.hasActive, false);
  });

  it("finalizes a legacy queued search with no stored result rows", async () => {
    const userId = "search-user-legacy-queue";
    const store = await getStore();
    const legacy = await store.createSearchHistory({
      userId,
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 20, analyze: true },
      status: "queued",
      resultCount: 10,
      errorMessage: null,
      errorCode: null,
      completedAt: null,
    });

    const result = await processNextSearchAnalysisBatch(userId, {
      budgetMs: 60_000,
      minItemBudgetMs: 0,
    });
    assert.ok(result.history);
    assert.equal(result.history.id, legacy.id);
    assert.equal(result.history.status, "empty");
    assert.equal(result.history.resultCount, 0);
    assert.equal(result.history.completedAt !== null, true);
    assert.equal(result.done, true);
    assert.equal(result.hasActive, false);
  });

  it("finalizes a queued history when AI analysis was disabled", async () => {
    const userId = "search-user-disabled-queue";
    const store = await getStore();
    const history = await store.createSearchHistory({
      userId,
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 20, analyze: false },
      status: "queued",
      resultCount: 0,
      errorMessage: null,
      errorCode: null,
      completedAt: null,
    });

    const result = await processSearchAnalysisBatch(userId, history.id, {
      budgetMs: 60_000,
      minItemBudgetMs: 0,
    });
    assert.ok(result);
    assert.equal(result.history.status, "empty");
    assert.equal(result.done, true);
    assert.equal(result.history.completedAt !== null, true);
  });

  it("defers extra posts beyond the analysis cap and drains them in background batches", async () => {
    await withAiEnv({ cap: "1" }, async () => {
      const input = searchSchema.parse({
        keywords: ["web app"],
        source: "demo",
        limit: 2,
      });
      const outcome = await runSearch("search-user-cap", input);
      assert.equal(outcome.items.length, 2);
      assert.equal(outcome.items[0].analysisStatus, "pending");
      assert.equal(outcome.items[0].analysisDeferred, false);
      assert.equal(outcome.items[1].analysisStatus, "pending");
      assert.equal(outcome.items[1].analysisDeferred, true);
      assert.equal(outcome.items[1].analysisErrorCode, null);
      assert.match(outcome.note ?? "", /queued for background analysis/);

      const summary = await runSearchAnalysis(
        "search-user-cap",
        outcome.history.id,
      );
      assert.ok(summary);
      assert.equal(summary.history.status, "completed");
      assert.equal(summary.items[0].analysisStatus, "completed");
      assert.equal(summary.items[1].analysisStatus, "completed");
      assert.equal(summary.metrics.completed, 2);
      assert.equal(summary.metrics.skipped, 0);
      assert.equal(summary.metrics.attempts, 2);
    });
  });

  it("retries legacy ANALYSIS_LIMIT skipped rows as pending", async () => {
    const store = new DemoStore();
    const post = await store.upsertPost({
      userId: "legacy-cap-user",
      source: "demo",
      externalPostId: "legacy-cap-post",
      authorIdentifier: "buyer",
      content: "Need a website for my bakery",
      permalink: null,
      publishedAt: "2026-12-25T09:00:00.000Z",
      retrievedAt: "2026-12-25T09:00:00.000Z",
    });
    const history = await store.createSearchHistory({
      userId: "legacy-cap-user",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 10, analyze: true },
      status: "completed",
      resultCount: 1,
      errorMessage: null,
      errorCode: null,
      completedAt: "2026-12-25T09:00:00.000Z",
    });
    await store.setSearchHistoryResults("legacy-cap-user", history.id, [
      {
        postId: post.id,
        analysisStatus: "skipped",
        analysisErrorCode: "ANALYSIS_LIMIT",
        analysisErrorMessage: "AI analysis covers up to 1 posts.",
        analysisAttempts: 0,
      },
    ]);

    const retry = await requestSearchAnalysisRetry(
      "legacy-cap-user",
      history.id,
    );
    assert.equal(retry.eligible, 1);
    assert.equal(retry.queued, true);
    const reset = await store.getSearchHistoryResults(
      "legacy-cap-user",
      history.id,
    );
    assert.equal(reset[0].analysisStatus, "pending");
    assert.equal(reset[0].analysisErrorCode, null);
  });

  it("runs bounded parallel analysis for manual batches without exceeding the concurrency cap", async () => {
    await withAiEnv({ key: "test-key" }, async () => {
      resetAiRequestLimiter();
      let active = 0;
      let maxActive = 0;
      globalThis.fetch = (async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 40));
        active -= 1;
        return chatResponse(JSON.stringify(groqAnalysis()));
      }) as typeof fetch;
      const input = searchSchema.parse({
        keywords: ["web app"],
        source: "demo",
        limit: 5,
      });
      const outcome = await runSearch("search-user-parallel", input);
      assert.equal(outcome.status, "queued");

      const batch = await processSearchAnalysisBatch(
        "search-user-parallel",
        outcome.history.id,
        { budgetMs: 60_000, minItemBudgetMs: 0 },
      );
      assert.ok(batch);
      assert.equal(batch.done, true);
      assert.equal(batch.processed, 5);
      assert.equal(batch.backlogEtaMs, null);
      assert.equal(maxActive, 3);
    });
  });

  it("stops claiming items after consecutive rate limits and defers the rest", async () => {
    await withAiEnv({ key: "test-key", fallback: "false" }, async () => {
      resetAiRequestLimiter();
      globalThis.fetch = (async () => {
        return new Response(
          JSON.stringify({ error: { message: "rate limited" } }),
          { status: 429 },
        );
      }) as typeof fetch;
      const input = searchSchema.parse({
        keywords: ["web app"],
        source: "demo",
        limit: 5,
      });
      const outcome = await runSearch("search-user-circuit", input);
      assert.equal(outcome.status, "queued");

      const batch = await processSearchAnalysisBatch(
        "search-user-circuit",
        outcome.history.id,
        { budgetMs: 60_000, minItemBudgetMs: 0 },
      );
      assert.ok(batch);
      // The provider keeps rejecting requests: the batch stops after the
      // threshold instead of burning every queued item into a failure.
      assert.equal(batch.deferred, true);
      assert.equal(batch.done, false);
      assert.equal(batch.processed, 3);
      assert.equal(batch.remaining, 2);
      const failed = batch.items.filter(
        (item) => item.analysisStatus === "failed",
      );
      const pending = batch.items.filter(
        (item) => item.analysisStatus === "pending",
      );
      assert.equal(failed.length, 3);
      assert.equal(pending.length, 2);
      assert.ok(
        failed.every((item) => item.analysisErrorCode === "AI_RATE_LIMIT"),
      );
      assert.ok(
        pending.every(
          (item) => item.analysisErrorCode === null && item.analysis === null,
        ),
      );
    });
  });

  it("keeps analysis sequential when an immediate automation context is active", async () => {
    const store = new DemoStore();
    const userId = "search-user-scheduled-sequential";
    await store.saveSearchSchedule({
      userId,
      enabled: true,
      goal: "",
      keywords: ["web app"],
      source: "demo",
      language: "all",
      limit: 3,
      autoReply: false,
      maxRepliesPerRun: 2,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunError: null,
      lastFetchedCount: 0,
      lastRepliedCount: 0,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    });
    await withAiEnv({ key: "test-key" }, async () => {
      resetAiRequestLimiter();
      let active = 0;
      let maxActive = 0;
      globalThis.fetch = (async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 40));
        active -= 1;
        return chatResponse(JSON.stringify(groqAnalysis()));
      }) as typeof fetch;
      const input = searchSchema.parse({
        keywords: ["web app"],
        source: "demo",
        limit: 3,
      });
      const outcome = await runSearch(userId, input, {
        store,
        scheduled: true,
      });
      assert.equal(outcome.history.parameters.schedule, true);
      assert.equal(outcome.status, "queued");

      const batch = await processSearchAnalysisBatch(
        userId,
        outcome.history.id,
        {
          budgetMs: 60_000,
          minItemBudgetMs: 0,
          concurrency: 5,
          store,
          automation: { trigger: "hourly" },
        },
      );
      assert.ok(batch);
      assert.equal(batch.done, true);
      assert.equal(batch.processed, 3);
      assert.equal(maxActive, 1);
    });
  });
});
