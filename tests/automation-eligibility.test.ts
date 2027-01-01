import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { ApiError } from "@/lib/api";
import { encryptSecret } from "@/lib/crypto";
import type {
  DataSource,
  LeadDetail,
  SearchHistoryRecord,
  SearchPlan,
  SearchSchedule,
} from "@/lib/domain";
import {
  getLeadAutoReplyEligibility,
  retryAutomatedReplyForLead,
  type LeadAutoReplyEligibility,
} from "@/lib/services/auto-reply-eligibility";
import {
  createAutomationSendState,
  handleScheduledAnalysisItem,
  reconcileRecurringReplyErrorAlert,
  sendAutomatedReplyForScheduledItem,
} from "@/lib/services/automation-reply";
import { DemoStore } from "@/lib/store/demo-store";
import type { UpsertAnalysisInput } from "@/lib/store/types";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-auto-reply-eligibility-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const ENCRYPTION_KEY = Buffer.alloc(32, 17).toString("base64");
const NOW = new Date("2026-12-25T10:00:00.000Z");
const ENV_KEYS = [
  "THREADS_META_API_ENABLED",
  "THREADS_APP_ID",
  "THREADS_APP_SECRET",
  "TOKEN_ENCRYPTION_KEY",
  "GROQ_API_KEY",
  "GROQ_API_KEYS",
  "GROQ_FALLBACK_MODELS",
  "AUTO_REPLY_MIN_INTERVAL_MS",
  "AUTO_REPLY_RATE_LIMIT_BACKOFF_MS",
  "AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS",
] as const;
const originalEnv = new Map<string, string | undefined>();
const originalFetch = globalThis.fetch;
let sequence = 0;

before(async () => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key]);
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  process.env.THREADS_META_API_ENABLED = "true";
  process.env.THREADS_APP_ID = "app-id";
  process.env.THREADS_APP_SECRET = "app-secret";
  process.env.TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.GROQ_API_KEY = " ";
  process.env.GROQ_FALLBACK_MODELS = "";
  process.env.AUTO_REPLY_MIN_INTERVAL_MS = "0";
  delete process.env.AUTO_REPLY_RATE_LIMIT_BACKOFF_MS;
  delete process.env.AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS;
  delete process.env.GROQ_API_KEYS;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(tempDir, { recursive: true, force: true });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function nextExternalPostId(): string {
  sequence += 1;
  return String(8000000000 + sequence);
}

function checkById(
  eligibility: LeadAutoReplyEligibility,
  id: string,
) {
  const check = eligibility.checks.find((item) => item.id === id);
  assert.ok(check, `Expected eligibility check ${id}`);
  return check;
}

async function seedLead(
  store: DemoStore,
  options: {
    now?: Date;
    userId?: string;
    source?: DataSource;
    permalink?: string | null;
    publishedAt?: string | null;
    content?: string;
    score?: number;
    isRelevant?: boolean;
    analysisOverrides?: Partial<UpsertAnalysisInput>;
    scheduleOverrides?: Partial<SearchSchedule>;
    withSchedule?: boolean;
    withHistory?: boolean;
    withConnection?: boolean;
    withDraft?: boolean;
    historyPlan?: SearchPlan;
  } = {},
) {
  const now = options.now ?? NOW;
  const userId = options.userId ?? `elig-${randomUUID()}`;
  const externalPostId = nextExternalPostId();
  const publishedAt =
    options.publishedAt === undefined
      ? "2026-12-24T02:00:00.000Z"
      : options.publishedAt;
  const post = await store.upsertPost({
    userId,
    source: options.source ?? "threads",
    externalPostId,
    authorIdentifier: "buyer",
    content:
      options.content ?? "Butuh jasa pembuatan website untuk toko kue saya.",
    permalink: options.permalink ?? null,
    publishedAt,
    retrievedAt: "2026-12-25T09:00:00.000Z",
  });
  const analysis = await store.upsertAnalysis({
    userId,
    postId: post.id,
    isRelevant: options.isRelevant ?? true,
    classification: "Website Development Needed",
    intent: "Needs a new website",
    businessContext: "A local bakery",
    requirements: ["Menu page"],
    intentScore: 80,
    relevanceScore: 85,
    specificityScore: 75,
    opportunityScore: 80,
    score: options.score ?? 82,
    priority: "High",
    explanation: "The author asks for a website.",
    suggestedReply: "Halo, siap bantu buat website-nya.",
    modelProvider: "groq:test-model",
    modelName: "test-model",
    promptVersion: "v9-test",
    goalMatch: true,
    goalMatchReason: "The author asks for a business website.",
    goalText: "butuh website",
    ...options.analysisOverrides,
  });
  const lead = await store.createLead(userId, post.id, analysis.id);
  const reply =
    options.withDraft === false
      ? null
      : await store.createReply({
          userId,
          leadId: lead.id,
          generatedContent:
            "Halo, siap bantu buat website-nya.\nhttps://alfikriportfolio.vercel.app/",
          modelProvider: "groq:test-model",
        });

  const schedule: SearchSchedule = {
    userId,
    enabled: true,
    goal: "butuh website",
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
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...options.scheduleOverrides,
  };
  if (options.withSchedule !== false) {
    await store.saveSearchSchedule(schedule);
  }

  let history: SearchHistoryRecord | null = null;
  if (options.withHistory !== false) {
    history = await store.createSearchHistory({
      userId,
      dataSource: "threads",
      keyword: schedule.goal || schedule.keywords.join(", "),
      parameters: {
        schedule: true,
        goal: schedule.goal,
        keywords: schedule.keywords,
        ...(options.historyPlan ? { plan: options.historyPlan } : {}),
      },
      status: "completed",
      resultCount: 1,
      errorMessage: null,
    });
    await store.setSearchHistoryResults(userId, history.id, [
      { postId: post.id, analysisStatus: "completed" },
    ]);
  }

  if (options.withConnection !== false) {
    await store.saveConnection({
      userId,
      provider: "threads",
      providerUserId: "threads-user-1",
      username: "owner_threads",
      accessTokenEncrypted: encryptSecret(
        "access-token-123",
        ENCRYPTION_KEY,
      ),
      tokenExpiresAt: "2030-01-01T00:00:00.000Z",
    });
  }

  return {
    userId,
    post,
    analysis,
    lead,
    reply,
    history,
    schedule,
    now,
  };
}

async function withPacingEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function installPublishFetch(onCall?: (url: string) => void): {
  calls: string[];
} {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    onCall?.(url);
    if (/\/conversation(?:\?|$)/.test(url)) {
      return jsonResponse({ data: [] });
    }
    if (url.endsWith("/threads")) {
      return jsonResponse({ id: "creation-1" });
    }
    return jsonResponse({ id: "remote-reply-1" });
  }) as typeof fetch;
  return { calls };
}

describe("lead auto-reply eligibility checklist", () => {
  it("blocks posts whose LLM goal verdict is false and never trusts heuristic provenance", async () => {
    const store = new DemoStore();
    const offenders = [
      "Butuh website portofolio kaya gini? Cek link di bio 😉",
      "Opus 5.6 nggak ada obat. Gue minta bikinin personal website, minta isinya project vibe codingan gue, jadinya begini. Sekarang udah online di febiyan.com.",
      "We could use your help. As part of our updated website, we’re building two new features: an Undo Trump tracker and a Justice Tracker.",
      "I’m looking for a volunteer developer for our academy’s website.",
    ];
    for (const content of offenders) {
      const seeded = await seedLead(store, {
        content,
        score: 92,
        analysisOverrides: {
          priority: "High",
          goalMatch: false,
          goalMatchReason: "Not a business owner buying a website.",
        },
      });
      const eligibility = await getLeadAutoReplyEligibility(
        seeded.userId,
        seeded.lead.id,
        { store, now: () => seeded.now },
      );
      assert.equal(eligibility.eligible, false, content);
      assert.equal(
        checkById(eligibility, "goal_match").passed,
        false,
        `goal mismatch must fail goal_match: ${content}`,
      );

      const outcome = await sendAutomatedReplyForScheduledItem({
        store,
        userId: seeded.userId,
        history: seeded.history!,
        item: {
          post: seeded.post,
          analysis: seeded.analysis,
          leadId: seeded.lead.id,
        },
        schedule: seeded.schedule,
        trigger: "hourly",
        now: () => seeded.now,
        deadlineAt: seeded.now.getTime() + 30_000,
      });
      assert.equal(outcome.kind, "skipped", content);
      const detail = await store.getLeadDetail(seeded.userId, seeded.lead.id);
      assert.equal(
        detail?.replies.filter((reply) => Boolean(reply.sentAt)).length,
        0,
        content,
      );
    }

    // Heuristic rows can never auto-send even if they carry a legacy goal flag.
    const heuristic = await seedLead(store, {
      analysisOverrides: {
        modelProvider: "demo-heuristic",
        modelName: "heuristic",
        goalMatch: true,
      },
    });
    const heuristicEligibility = await getLeadAutoReplyEligibility(
      heuristic.userId,
      heuristic.lead.id,
      { store, now: () => heuristic.now },
    );
    assert.equal(heuristicEligibility.eligible, false);
    assert.equal(
      checkById(heuristicEligibility, "goal_match").passed,
      false,
    );

    // A stored LLM verdict bound to a different saved goal is stale and blocks.
    const staleGoal = await seedLead(store, {
      analysisOverrides: { goalText: "butuh desain logo" },
    });
    const staleGoalEligibility = await getLeadAutoReplyEligibility(
      staleGoal.userId,
      staleGoal.lead.id,
      { store, now: () => staleGoal.now },
    );
    assert.equal(staleGoalEligibility.eligible, false);
    assert.equal(
      checkById(staleGoalEligibility, "goal_match").passed,
      false,
    );

    // An explicit LLM true verdict is authoritative; removed keyword guards
    // must not override it.
    const authoritative = await seedLead(store, {
      content: "I’m looking for a volunteer developer for our academy’s website.",
      analysisOverrides: {
        goalMatch: true,
        goalMatchReason: "The academy explicitly needs a developer for its website.",
      },
    });
    const authoritativeEligibility = await getLeadAutoReplyEligibility(
      authoritative.userId,
      authoritative.lead.id,
      { store, now: () => authoritative.now },
    );
    assert.equal(authoritativeEligibility.eligible, true);
  });

  it("does not save a scheduled post whose LLM goal verdict is false or heuristic", async () => {
    const store = new DemoStore();
    const cases = [
      { modelProvider: "groq:test-model", goalMatch: false },
      { modelProvider: "demo-heuristic", goalMatch: true },
      { modelProvider: "groq:test-model", goalMatch: null },
    ];
    for (const [index, analysisCase] of cases.entries()) {
      const userId = `guard-${randomUUID()}`;
      const post = await store.upsertPost({
        userId,
        source: "threads",
        externalPostId: nextExternalPostId(),
        authorIdentifier: "swdigitall",
        content: "Butuh website portofolio kaya gini? Cek link di bio 😉",
        permalink: null,
        publishedAt: "2026-12-24T02:00:00.000Z",
        retrievedAt: "2026-12-25T09:00:00.000Z",
      });
      const analysis = await store.upsertAnalysis({
        userId,
        postId: post.id,
        isRelevant: true,
        classification: "Website Development Needed",
        intent: "Needs a new website",
        businessContext: "A local bakery",
        requirements: ["Portfolio page"],
        intentScore: 90,
        relevanceScore: 90,
        specificityScore: 85,
        opportunityScore: 90,
        score: 92,
        priority: "High",
        explanation: "The author asks for a website.",
        suggestedReply: "Halo, siap bantu buat website-nya.",
        modelProvider: analysisCase.modelProvider,
        modelName: "test-model",
        promptVersion: "v9-test",
        goalMatch: analysisCase.goalMatch,
        goalMatchReason: "Test verdict.",
        goalText: "butuh website",
      });
      const schedule = {
        userId,
        enabled: true,
        goal: "butuh website",
        keywords: ["website"],
        source: "threads" as const,
        language: "all" as const,
        limit: 3,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: null,
        lastRunStatus: null,
        lastRunError: null,
        lastFetchedCount: 0,
        lastRepliedCount: 0,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      };
      const history = await store.createSearchHistory({
        userId,
        dataSource: "threads",
        keyword: schedule.goal,
        parameters: {
          schedule: true,
          goal: schedule.goal,
          keywords: schedule.keywords,
        },
        status: "completed",
        resultCount: 1,
        errorMessage: null,
      });
      await store.setSearchHistoryResults(userId, history.id, [
        { postId: post.id, analysisStatus: "completed" },
      ]);

      await handleScheduledAnalysisItem({
        store,
        userId,
        item: { post, analysis, leadId: null },
        context: {
          history,
          schedule,
          trigger: "hourly",
          allowDisabledSchedule: true,
          now: () => NOW,
          deadlineAt: NOW.getTime() + 30_000,
          state: createAutomationSendState(2),
        },
      });

      assert.equal(
        await store.findLeadByPost(userId, post.id),
        null,
        `case ${index} must not save lead`,
      );
      assert.equal(
        (await store.listAutomationJobs(userId, { type: "analysis" })).length,
        0,
        `case ${index} must not enqueue analysis job`,
      );
    }
  });

  it("reports ten passing checks for a compliant scheduled lead", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store);
    const eligibility = await getLeadAutoReplyEligibility(
      seeded.userId,
      seeded.lead.id,
      { store, now: () => seeded.now },
    );

    assert.equal(eligibility.eligible, true);
    assert.equal(eligibility.scheduleConfigured, true);
    assert.equal(eligibility.scheduleEnabled, true);
    assert.equal(eligibility.remainingReplies, 2);
    assert.equal(eligibility.maxRepliesPerRun, 2);
    assert.equal(eligibility.activeClaim, null);
    assert.equal(eligibility.leadId, seeded.lead.id);
    assert.equal(eligibility.postId, seeded.post.id);
    assert.equal(eligibility.checkedAt, seeded.now.toISOString());
    assert.deepEqual(
      eligibility.checks.map((check) => check.id),
      [
        "auto_send_setting",
        "scheduled_search",
        "goal_match",
        "freshness",
        "score_threshold",
        "lead_status",
        "no_sent_reply",
        "threads_send_ready",
        "claim_available",
        "reply_budget",
      ],
    );
    assert.equal(
      eligibility.checks.every((check) => check.passed),
      true,
    );
    assert.match(eligibility.summary, /Retry auto-reply/i);
    // The checklist never echoes connection secrets.
    assert.equal(
      JSON.stringify(eligibility).includes("access-token-123"),
      false,
    );
  });

  it("explains why auto-send is unavailable for each failed rule", async () => {
    const store = new DemoStore();

    // Auto-send setting off.
    const autoOff = await seedLead(store, {
      scheduleOverrides: { autoReply: false },
    });
    const autoOffEligibility = await getLeadAutoReplyEligibility(
      autoOff.userId,
      autoOff.lead.id,
      { store, now: () => autoOff.now },
    );
    assert.equal(autoOffEligibility.eligible, false);
    assert.equal(
      checkById(autoOffEligibility, "auto_send_setting").passed,
      false,
    );
    assert.equal(checkById(autoOffEligibility, "reply_budget").passed, true);

    // No saved schedule or history.
    const noSchedule = await seedLead(store, {
      withSchedule: false,
      withHistory: false,
    });
    const noScheduleEligibility = await getLeadAutoReplyEligibility(
      noSchedule.userId,
      noSchedule.lead.id,
      { store, now: () => noSchedule.now },
    );
    assert.equal(noScheduleEligibility.eligible, false);
    assert.equal(noScheduleEligibility.scheduleConfigured, false);
    assert.equal(noScheduleEligibility.remainingReplies, null);
    assert.equal(noScheduleEligibility.maxRepliesPerRun, null);
    assert.equal(
      checkById(noScheduleEligibility, "auto_send_setting").passed,
      false,
    );
    assert.equal(
      checkById(noScheduleEligibility, "scheduled_search").passed,
      false,
    );
    assert.equal(
      checkById(noScheduleEligibility, "goal_match").passed,
      false,
    );
    assert.equal(
      checkById(noScheduleEligibility, "reply_budget").passed,
      false,
    );

    // Schedule exists but the lead is not linked to a scheduled search.
    const noHistory = await seedLead(store, { withHistory: false });
    const noHistoryEligibility = await getLeadAutoReplyEligibility(
      noHistory.userId,
      noHistory.lead.id,
      { store, now: () => noHistory.now },
    );
    assert.equal(noHistoryEligibility.eligible, false);
    assert.equal(
      checkById(noHistoryEligibility, "scheduled_search").passed,
      false,
    );
    assert.equal(checkById(noHistoryEligibility, "goal_match").passed, false);

    // The LLM goal verdict is false even though the post was found by a
    // scheduled search.
    const goalMismatch = await seedLead(store, {
      content: "Butuh jasa desain logo untuk toko kue saya.",
      analysisOverrides: {
        goalMatch: false,
        goalMatchReason: "The author needs a logo, not a website.",
      },
    });
    const goalMismatchEligibility = await getLeadAutoReplyEligibility(
      goalMismatch.userId,
      goalMismatch.lead.id,
      { store, now: () => goalMismatch.now },
    );
    assert.equal(goalMismatchEligibility.eligible, false);
    assert.equal(
      checkById(goalMismatchEligibility, "scheduled_search").passed,
      true,
    );
    assert.equal(
      checkById(goalMismatchEligibility, "goal_match").passed,
      false,
    );

    // Older than the fresh 7-day window.
    const stale = await seedLead(store, {
      publishedAt: "2026-12-01T00:00:00.000Z",
    });
    const staleEligibility = await getLeadAutoReplyEligibility(
      stale.userId,
      stale.lead.id,
      { store, now: () => stale.now },
    );
    assert.equal(staleEligibility.eligible, false);
    assert.equal(checkById(staleEligibility, "freshness").passed, false);

    // Below the 75+ threshold.
    const lowScore = await seedLead(store, { score: 74 });
    const lowScoreEligibility = await getLeadAutoReplyEligibility(
      lowScore.userId,
      lowScore.lead.id,
      { store, now: () => lowScore.now },
    );
    assert.equal(lowScoreEligibility.eligible, false);
    assert.match(
      checkById(lowScoreEligibility, "score_threshold").detail,
      /Score 74\/100/,
    );

    // Not relevant analysis.
    const irrelevant = await seedLead(store, {
      isRelevant: false,
      score: 90,
    });
    const irrelevantEligibility = await getLeadAutoReplyEligibility(
      irrelevant.userId,
      irrelevant.lead.id,
      { store, now: () => irrelevant.now },
    );
    assert.equal(irrelevantEligibility.eligible, false);
    assert.match(
      checkById(irrelevantEligibility, "score_threshold").detail,
      /not relevant/i,
    );

    // Already contacted lead.
    const contacted = await seedLead(store);
    await store.updateLead(contacted.userId, contacted.lead.id, {
      status: "Contacted",
    });
    const contactedEligibility = await getLeadAutoReplyEligibility(
      contacted.userId,
      contacted.lead.id,
      { store, now: () => contacted.now },
    );
    assert.equal(contactedEligibility.eligible, false);
    assert.equal(
      checkById(contactedEligibility, "lead_status").passed,
      false,
    );

    // A sent reply blocks another automated reply.
    const sent = await seedLead(store);
    assert.ok(sent.reply);
    await store.markReplySent(sent.userId, sent.reply.id, {
      content: "Already sent",
      sentAt: "2026-12-25T09:45:00.000Z",
      remoteReplyId: "remote-old",
      sendSource: "manual",
    });
    const sentEligibility = await getLeadAutoReplyEligibility(
      sent.userId,
      sent.lead.id,
      { store, now: () => sent.now },
    );
    assert.equal(sentEligibility.eligible, false);
    assert.equal(checkById(sentEligibility, "no_sent_reply").passed, false);

    // Missing Threads connection makes sending unready.
    const unready = await seedLead(store, { withConnection: false });
    const unreadyEligibility = await getLeadAutoReplyEligibility(
      unready.userId,
      unready.lead.id,
      { store, now: () => unready.now },
    );
    assert.equal(unreadyEligibility.eligible, false);
    assert.equal(
      checkById(unreadyEligibility, "threads_send_ready").passed,
      false,
    );
    assert.match(
      checkById(unreadyEligibility, "threads_send_ready").detail,
      /Connect your Threads account/,
    );

    // Active reply lock blocks; expired lock is shown but not active.
    const locked = await seedLead(store);
    await store.claimAutomationReply({
      userId: locked.userId,
      postId: locked.post.id,
      leadId: locked.lead.id,
      historyId: locked.history!.id,
      nowIso: "2026-12-25T09:59:00.000Z",
      leaseExpiresAt: "2026-12-25T10:02:00.000Z",
    });
    const lockedEligibility = await getLeadAutoReplyEligibility(
      locked.userId,
      locked.lead.id,
      { store, now: () => locked.now },
    );
    assert.equal(lockedEligibility.eligible, false);
    assert.ok(lockedEligibility.activeClaim);
    assert.equal(
      checkById(lockedEligibility, "claim_available").passed,
      false,
    );

    const expiredLock = await seedLead(store);
    await store.claimAutomationReply({
      userId: expiredLock.userId,
      postId: expiredLock.post.id,
      leadId: expiredLock.lead.id,
      historyId: expiredLock.history!.id,
      nowIso: "2026-12-25T09:50:00.000Z",
      leaseExpiresAt: "2026-12-25T09:55:00.000Z",
    });
    const expiredEligibility = await getLeadAutoReplyEligibility(
      expiredLock.userId,
      expiredLock.lead.id,
      { store, now: () => expiredLock.now },
    );
    assert.equal(expiredEligibility.eligible, true);
    assert.equal(
      checkById(expiredEligibility, "claim_available").passed,
      true,
    );

    // Exhausted per-hour reply budget.
    const budget = await seedLead(store, {
      scheduleOverrides: {
        maxRepliesPerRun: 2,
        lastRunAt: "2026-12-25T09:30:00.000Z",
        lastRepliedCount: 2,
      },
    });
    const budgetEligibility = await getLeadAutoReplyEligibility(
      budget.userId,
      budget.lead.id,
      { store, now: () => budget.now },
    );
    assert.equal(budgetEligibility.eligible, false);
    assert.equal(budgetEligibility.remainingReplies, 0);
    assert.equal(budgetEligibility.maxRepliesPerRun, 2);
    assert.equal(checkById(budgetEligibility, "reply_budget").passed, false);
  });

  it("throws NOT_FOUND for leads outside the workspace", async () => {
    const store = new DemoStore();
    await assert.rejects(
      getLeadAutoReplyEligibility(`other-${randomUUID()}`, "missing-lead", {
        store,
        now: () => NOW,
      }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "NOT_FOUND" &&
        error.status === 404,
    );
  });
});

describe("manual retry auto-reply service", () => {
  it("sends once, persists claim/job/outcome/events, and refreshes eligibility", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store);
    const { calls } = installPublishFetch();

    const result = await retryAutomatedReplyForLead(
      seeded.userId,
      seeded.lead.id,
      {
        store,
        now: () => seeded.now,
        deadlineAt: seeded.now.getTime() + 30_000,
      },
    );

    assert.equal(result.outcome.kind, "sent");
    assert.ok(result.reply);
    assert.equal(result.reply.sentAt, seeded.now.toISOString());
    assert.equal(result.reply.sendSource, "manual_automation");
    assert.equal(result.reply.remoteReplyId, "remote-reply-1");
    assert.equal(calls.length, 3);
    assert.ok(calls.some((url) => /\/conversation(?:\?|$)/.test(url)));

    const detail = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.ok(detail);
    assert.equal(detail.status, "Contacted");
    assert.equal(
      detail.replies.filter((reply) => Boolean(reply.sentAt)).length,
      1,
    );

    const claim = await store.getAutomationReplyClaim(
      seeded.userId,
      seeded.post.id,
    );
    assert.ok(claim);
    assert.equal(claim.status, "sent");
    assert.equal(claim.replyId, result.reply.id);

    const outcome = await store.getReplyOutcome(
      seeded.userId,
      result.reply.id,
    );
    assert.ok(outcome);
    assert.equal(outcome.evaluation, "pending");
    assert.equal(outcome.sentAt, seeded.now.toISOString());
    assert.equal(outcome.leadId, seeded.lead.id);
    assert.equal(outcome.promptVersion, "v9-test");
    assert.equal(outcome.leadScore, 82);
    assert.equal(outcome.leadCategory, "Website Development Needed");
    assert.equal(outcome.modelProvider, "groq:test-model");

    const jobs = await store.listAutomationJobs(seeded.userId, {
      type: "reply",
    });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, "completed");
    assert.equal(
      jobs[0].dedupeKey,
      `reply:${seeded.history!.id}:${seeded.post.id}`,
    );
    assert.equal(jobs[0].attempts, 1);

    const events = await store.listAutomationEvents(seeded.userId, {
      limit: 10,
    });
    const kinds = events.map((event) => event.kind);
    assert.ok(kinds.includes("auto_reply_sent"));
    assert.ok(kinds.includes("auto_reply_manual_retry"));
    const retryEvent = events.find(
      (event) => event.kind === "auto_reply_manual_retry",
    );
    assert.equal(retryEvent?.metadata.outcome, "sent");
    assert.equal(retryEvent?.metadata.leadId, seeded.lead.id);

    // Refreshed eligibility now shows every blocking rule.
    assert.equal(result.eligibility.eligible, false);
    assert.equal(
      checkById(result.eligibility, "no_sent_reply").passed,
      false,
    );
    assert.equal(
      checkById(result.eligibility, "lead_status").passed,
      false,
    );
    assert.equal(
      checkById(result.eligibility, "claim_available").passed,
      false,
    );

    // A second retry is rejected without publishing anything.
    await assert.rejects(
      retryAutomatedReplyForLead(seeded.userId, seeded.lead.id, {
        store,
        now: () => seeded.now,
        deadlineAt: seeded.now.getTime() + 30_000,
      }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "AUTO_REPLY_NOT_ELIGIBLE" &&
        error.status === 409,
    );
    assert.equal(calls.length, 3);
    const afterSecond = await store.getLeadDetail(
      seeded.userId,
      seeded.lead.id,
    );
    assert.equal(
      afterSecond?.replies.filter((reply) => Boolean(reply.sentAt)).length,
      1,
    );
  });

  it("revives a dead-lettered reply job before sending", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store);
    const dedupeKey = `reply:${seeded.history!.id}:${seeded.post.id}`;
    const job = await store.enqueueAutomationJob({
      userId: seeded.userId,
      type: "reply",
      dedupeKey,
      maxAttempts: 1,
      availableAt: seeded.now.toISOString(),
      payload: { leadId: seeded.lead.id },
    });
    const claimed = await store.claimAutomationJob({
      userId: seeded.userId,
      types: ["reply"],
      jobId: job.id,
      nowIso: seeded.now.toISOString(),
      leaseExpiresAt: new Date(
        seeded.now.getTime() + 120_000,
      ).toISOString(),
    });
    assert.ok(claimed);
    const dead = await store.failAutomationJob(seeded.userId, job.id, {
      error: "Temporary provider outage",
      nowIso: seeded.now.toISOString(),
    });
    assert.equal(dead?.status, "dead_letter");

    const { calls } = installPublishFetch();
    const result = await retryAutomatedReplyForLead(
      seeded.userId,
      seeded.lead.id,
      {
        store,
        now: () => seeded.now,
        deadlineAt: seeded.now.getTime() + 30_000,
      },
    );
    assert.equal(result.outcome.kind, "sent");
    assert.equal(calls.length, 3);
    const jobs = await store.listAutomationJobs(seeded.userId, {
      type: "reply",
    });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].id, job.id);
    assert.equal(jobs[0].status, "completed");
    assert.equal(jobs[0].attempts, 1);
    assert.equal(jobs[0].lastError, null);
  });

  it("lets only one concurrent manual retry publish a reply", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store);
    const { calls } = installPublishFetch();

    const settled = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        retryAutomatedReplyForLead(seeded.userId, seeded.lead.id, {
          store,
          now: () => seeded.now,
          deadlineAt: seeded.now.getTime() + 30_000,
        }),
      ),
    );
    const fulfilled = settled.filter(
      (item): item is PromiseFulfilledResult<Awaited<ReturnType<typeof retryAutomatedReplyForLead>>> =>
        item.status === "fulfilled",
    );
    const rejected = settled.filter(
      (item): item is PromiseRejectedResult => item.status === "rejected",
    );
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 3);
    assert.equal(fulfilled[0].value.outcome.kind, "sent");
    for (const item of rejected) {
      assert.ok(item.reason instanceof ApiError);
      assert.ok(
        ["AUTO_REPLY_SKIPPED", "AUTO_REPLY_NOT_ELIGIBLE"].includes(
          item.reason.code,
        ),
        `Unexpected retry error code ${item.reason.code}`,
      );
    }
    assert.equal(calls.length, 3);
    const detail = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.equal(
      detail?.replies.filter((reply) => Boolean(reply.sentAt)).length,
      1,
    );
  });

  it("releases the claim and raises an alert on a global provider error", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store);
    globalThis.fetch = (async () => {
      return jsonResponse(
        { error: { message: "Provider rejected Bearer abcdefgh12345" } },
        401,
      );
    }) as typeof fetch;
    const schedule = await store.getSearchSchedule(seeded.userId);
    const history = await store.getSearchHistory(
      seeded.userId,
      seeded.history!.id,
    );
    const detail: LeadDetail | null = await store.getLeadDetail(
      seeded.userId,
      seeded.lead.id,
    );
    assert.ok(schedule);
    assert.ok(history);
    assert.ok(detail);

    const outcome = await sendAutomatedReplyForScheduledItem({
      store,
      userId: seeded.userId,
      history,
      item: {
        post: detail.post,
        analysis: detail.analysis,
        leadId: detail.id,
      },
      schedule,
      trigger: "hourly",
      now: () => seeded.now,
      deadlineAt: seeded.now.getTime() + 30_000,
    });
    assert.equal(outcome.kind, "global_error");

    const claim = await store.getAutomationReplyClaim(
      seeded.userId,
      seeded.post.id,
    );
    assert.equal(claim, null);
    const after = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.equal(after?.status, "New");
    assert.equal(
      after?.replies.filter((reply) => Boolean(reply.sentAt)).length,
      0,
    );
    assert.equal((await store.listReplyOutcomes(seeded.userId)).length, 0);

    const alerts = await store.listAutomationAlerts(seeded.userId);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].alertKey, "auto_reply_global_error");
    assert.equal(alerts[0].severity, "error");
    assert.equal(alerts[0].resolvedAt, null);
    assert.equal(JSON.stringify(alerts[0]).includes("abcdefgh12345"), false);

    const events = await store.listAutomationEvents(seeded.userId);
    assert.ok(events.some((event) => event.kind === "auto_reply_global_error"));
    assert.equal(JSON.stringify(events).includes("abcdefgh12345"), false);

    const jobs = await store.listAutomationJobs(seeded.userId, {
      type: "reply",
    });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, "pending");
    assert.equal(jobs[0].attempts, 1);
    assert.equal(jobs[0].leaseExpiresAt, null);
    assert.equal(jobs[0].lastError?.includes("abcdefgh12345"), false);
  });

  it("completes the analysis job and skips an unavailable reply target on a permanent failure", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store, {
      source: "ckelepel_threads",
      permalink: "https://www.threads.com/@buyer/post/DhUIr2iFmP0",
    });
    globalThis.fetch = (async () =>
      jsonResponse({ error: { message: "not found" } }, 404)) as typeof fetch;
    const detail = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.ok(detail);

    await handleScheduledAnalysisItem({
      store,
      userId: seeded.userId,
      item: {
        post: detail.post,
        analysis: detail.analysis,
        leadId: detail.id,
      },
      context: {
        history: seeded.history!,
        schedule: seeded.schedule,
        trigger: "hourly",
        allowDisabledSchedule: false,
        now: () => seeded.now,
        deadlineAt: seeded.now.getTime() + 30_000,
        state: createAutomationSendState(2),
      },
    });

    const analysisJobs = await store.listAutomationJobs(seeded.userId, {
      type: "analysis",
    });
    assert.equal(analysisJobs.length, 1);
    assert.equal(analysisJobs[0].status, "completed");
    const replyJobs = await store.listAutomationJobs(seeded.userId, {
      type: "reply",
    });
    assert.equal(replyJobs.length, 1);
    assert.equal(replyJobs[0].status, "completed");
    assert.equal(replyJobs[0].attempts, 1);
    assert.equal(replyJobs[0].lastError, null);

    const after = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.equal(after?.status, "New");
    assert.equal(
      after?.replies.filter((reply) => Boolean(reply.sentAt)).length,
      0,
    );
    assert.equal(
      await store.getAutomationReplyClaim(seeded.userId, seeded.post.id),
      null,
    );
    const errors = await store.listAutomationEvents(seeded.userId, {
      kind: "auto_reply_error",
    });
    assert.equal(errors.length, 0);
    const blocked = await store.listAutomationEvents(seeded.userId, {
      kind: "auto_reply_blocked",
    });
    assert.equal(blocked.length, 1);
    assert.equal(blocked[0].level, "warning");
    assert.match(blocked[0].message, /HTTP 404/);
    assert.equal(blocked[0].metadata.permanent, true);
    assert.equal((await store.listAutomationAlerts(seeded.userId)).length, 0);
  });

  it("keeps the reply job retryable for transient failures while completing analysis", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store);
    globalThis.fetch = (async (input) => {
      if (String(input).includes("/conversation?")) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({ error: { message: "unavailable" } }, 503);
    }) as typeof fetch;
    const detail = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.ok(detail);

    await handleScheduledAnalysisItem({
      store,
      userId: seeded.userId,
      item: {
        post: detail.post,
        analysis: detail.analysis,
        leadId: detail.id,
      },
      context: {
        history: seeded.history!,
        schedule: seeded.schedule,
        trigger: "hourly",
        allowDisabledSchedule: false,
        now: () => seeded.now,
        deadlineAt: seeded.now.getTime() + 30_000,
        state: createAutomationSendState(2),
      },
    });

    const analysisJobs = await store.listAutomationJobs(seeded.userId, {
      type: "analysis",
    });
    assert.equal(analysisJobs.length, 1);
    assert.equal(analysisJobs[0].status, "completed");
    const replyJobs = await store.listAutomationJobs(seeded.userId, {
      type: "reply",
    });
    assert.equal(replyJobs.length, 1);
    assert.equal(replyJobs[0].status, "pending");
    assert.equal(replyJobs[0].attempts, 1);
    assert.equal(replyJobs[0].leaseExpiresAt, null);
    assert.ok(replyJobs[0].lastError);

    const errors = await store.listAutomationEvents(seeded.userId, {
      kind: "auto_reply_error",
    });
    assert.equal(errors.length, 1);
    assert.equal(errors[0].metadata.permanent, false);
  });

  it("regenerates an unsent draft when reply quality feedback is newer than the draft", async () => {
    const store = new DemoStore();
    const seeded = await seedLead(store);
    assert.ok(seeded.reply);
    await store.updateReply(
      seeded.userId,
      seeded.reply.id,
      "STALE DRAFT written before the latest feedback.",
    );
    const other = await seedLead(store, {
      userId: seeded.userId,
      withSchedule: false,
      withHistory: false,
      withConnection: false,
    });
    assert.ok(other.reply);
    await store.upsertReplyOutcome({
      userId: seeded.userId,
      replyId: other.reply.id,
      leadId: other.lead.id,
      sentAt: new Date().toISOString(),
      evaluation: "bad",
      rejectionReason: "off_topic",
      rejectionNotes: "Only pitch when the post is a genuine buyer request.",
    });
    const { calls } = installPublishFetch();
    const detail = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.ok(detail);

    const outcome = await sendAutomatedReplyForScheduledItem({
      store,
      userId: seeded.userId,
      history: seeded.history!,
      item: {
        post: detail.post,
        analysis: detail.analysis,
        leadId: detail.id,
      },
      schedule: seeded.schedule,
      trigger: "hourly",
      now: () => seeded.now,
      deadlineAt: seeded.now.getTime() + 30_000,
    });
    assert.equal(outcome.kind, "sent");
    assert.ok(calls.length >= 2);

    const after = await store.getLeadDetail(seeded.userId, seeded.lead.id);
    assert.ok(after);
    const sent = after.replies.find((reply) => Boolean(reply.sentAt));
    assert.ok(sent);
    assert.equal(
      sent.generatedContent.includes("STALE DRAFT written before"),
      false,
    );
    assert.equal(after.replies.length, 2);
  });

  it("raises a recurring auto-reply alert after three recent errors and resolves it on a clean send", async () => {
    const store = new DemoStore();
    const userId = `recurring-${randomUUID()}`;
    globalThis.fetch = (async (input) => {
      if (String(input).includes("/conversation?")) {
        return jsonResponse({ data: [] });
      }
      return jsonResponse({ error: { message: "unavailable" } }, 503);
    }) as typeof fetch;

    let latestSchedule: SearchSchedule | null = null;
    for (let index = 0; index < 3; index += 1) {
      const seeded = await seedLead(store, { userId });
      latestSchedule = seeded.schedule;
      const detail = await store.getLeadDetail(seeded.userId, seeded.lead.id);
      assert.ok(detail);
      const outcome = await sendAutomatedReplyForScheduledItem({
        store,
        userId: seeded.userId,
        history: seeded.history!,
        item: {
          post: detail.post,
          analysis: detail.analysis,
          leadId: detail.id,
        },
        schedule: seeded.schedule,
        trigger: "hourly",
        now: () => seeded.now,
        deadlineAt: seeded.now.getTime() + 30_000,
      });
      assert.equal(outcome.kind, "error");
      const activeAlerts = await store.listAutomationAlerts(userId);
      if (index < 2) {
        assert.equal(
          activeAlerts.some(
            (alert) => alert.alertKey === "auto_reply_recurring_error",
          ),
          false,
        );
      } else {
        const alert = activeAlerts.find(
          (item) => item.alertKey === "auto_reply_recurring_error",
        );
        assert.ok(alert);
        assert.equal(alert.severity, "warning");
        assert.equal(alert.title, "Auto-reply failures are recurring");
        assert.equal(alert.metadata.count, 3);
      }
    }
    assert.ok(latestSchedule);

    // A clean send resolves a previously raised recurring-error alert.
    const clean = await seedLead(store);
    await store.recordAutomationAlert({
      userId: clean.userId,
      alertKey: "auto_reply_recurring_error",
      severity: "warning",
      title: "Auto-reply failures are recurring",
      message: "Previously failing.",
      metadata: { count: 3 },
    });
    installPublishFetch();
    const cleanDetail = await store.getLeadDetail(
      clean.userId,
      clean.lead.id,
    );
    assert.ok(cleanDetail);
    const sent = await sendAutomatedReplyForScheduledItem({
      store,
      userId: clean.userId,
      history: clean.history!,
      item: {
        post: cleanDetail.post,
        analysis: cleanDetail.analysis,
        leadId: cleanDetail.id,
      },
      schedule: clean.schedule,
      trigger: "hourly",
      now: () => clean.now,
      deadlineAt: clean.now.getTime() + 30_000,
    });
    assert.equal(sent.kind, "sent");
    const active = await store.listAutomationAlerts(clean.userId);
    assert.equal(
      active.some((alert) => alert.alertKey === "auto_reply_recurring_error"),
      false,
    );
    const all = await store.listAutomationAlerts(clean.userId, {
      includeResolved: true,
    });
    assert.ok(
      all.find((alert) => alert.alertKey === "auto_reply_recurring_error")
        ?.resolvedAt,
    );
  });

  it("paces automated replies between sends and blocks manual retry during the interval", async () => {
    await withPacingEnv(
      {
        AUTO_REPLY_MIN_INTERVAL_MS: "60000",
        AUTO_REPLY_RATE_LIMIT_BACKOFF_MS: "300000",
        AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS: "900000",
      },
      async () => {
        const store = new DemoStore();
        const base = new Date();
        const publishedAt = new Date(base.getTime() - 60 * 60_000).toISOString();
        const first = await seedLead(store, { now: base, publishedAt });
        const { calls } = installPublishFetch();
        const firstDetail = await store.getLeadDetail(
          first.userId,
          first.lead.id,
        );
        assert.ok(firstDetail);
        const firstOutcome = await sendAutomatedReplyForScheduledItem({
          store,
          userId: first.userId,
          history: first.history!,
          item: {
            post: firstDetail.post,
            analysis: firstDetail.analysis,
            leadId: firstDetail.id,
          },
          schedule: first.schedule,
          trigger: "hourly",
          now: () => base,
          deadlineAt: base.getTime() + 30_000,
        });
        assert.equal(firstOutcome.kind, "sent");
        assert.equal(calls.length, 3);

        const second = await seedLead(store, {
          userId: first.userId,
          now: base,
          publishedAt,
        });
        const secondDetail = await store.getLeadDetail(
          second.userId,
          second.lead.id,
        );
        assert.ok(secondDetail);
        const early = await sendAutomatedReplyForScheduledItem({
          store,
          userId: second.userId,
          history: second.history!,
          item: {
            post: secondDetail.post,
            analysis: secondDetail.analysis,
            leadId: secondDetail.id,
          },
          schedule: second.schedule,
          trigger: "hourly",
          now: () => base,
          deadlineAt: base.getTime() + 30_000,
        });
        assert.equal(early.kind, "incomplete");
        assert.equal(calls.length, 3);

        await assert.rejects(
          retryAutomatedReplyForLead(second.userId, second.lead.id, {
            store,
            now: () => base,
            deadlineAt: base.getTime() + 30_000,
          }),
          (error: unknown) =>
            error instanceof ApiError &&
            error.code === "AUTO_REPLY_BLOCKED" &&
            /pacing|Next allowed/i.test(error.message),
        );
        assert.equal(calls.length, 3);
        const stillUnsent = await store.getLeadDetail(
          second.userId,
          second.lead.id,
        );
        assert.equal(
          stillUnsent?.replies.filter((reply) => Boolean(reply.sentAt)).length,
          0,
        );

        const later = new Date(base.getTime() + 61_000);
        const laterOutcome = await sendAutomatedReplyForScheduledItem({
          store,
          userId: second.userId,
          history: second.history!,
          item: {
            post: secondDetail.post,
            analysis: secondDetail.analysis,
            leadId: secondDetail.id,
          },
          schedule: second.schedule,
          trigger: "hourly",
          now: () => later,
          deadlineAt: later.getTime() + 30_000,
        });
        assert.equal(laterOutcome.kind, "sent");
        assert.equal(calls.length, 6);
        const secondAfterSend = await store.getLeadDetail(
          second.userId,
          second.lead.id,
        );
        assert.equal(
          secondAfterSend?.replies.filter((reply) => Boolean(reply.sentAt))
            .length,
          1,
        );
      },
    );
  });

  it("persists rate-limit backoff, clears it after a later send, and resolves the global alert on success", async () => {
    await withPacingEnv(
      {
        AUTO_REPLY_MIN_INTERVAL_MS: "0",
        AUTO_REPLY_RATE_LIMIT_BACKOFF_MS: "300000",
        AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS: "900000",
      },
      async () => {
        const store = new DemoStore();
        const base = new Date();
        const publishedAt = new Date(base.getTime() - 60 * 60_000).toISOString();
        const seeded = await seedLead(store, { now: base, publishedAt });
        await store.recordAutomationEvent({
          userId: seeded.userId,
          kind: "auto_reply_global_error",
          level: "error",
          message: "Threads rate limit reached.",
          metadata: { code: "rate_limited", permanent: false },
        });
        await store.recordAutomationAlert({
          userId: seeded.userId,
          alertKey: "auto_reply_global_error",
          severity: "error",
          title: "Automated replies are halted",
          message: "Threads rate limit reached.",
          metadata: { code: "rate_limited" },
        });
        const { calls } = installPublishFetch();
        const detail = await store.getLeadDetail(
          seeded.userId,
          seeded.lead.id,
        );
        assert.ok(detail);

        const blockedAt = new Date(Date.now() + 1_000);
        const blocked = await sendAutomatedReplyForScheduledItem({
          store,
          userId: seeded.userId,
          history: seeded.history!,
          item: {
            post: detail.post,
            analysis: detail.analysis,
            leadId: detail.id,
          },
          schedule: seeded.schedule,
          trigger: "hourly",
          now: () => blockedAt,
          deadlineAt: blockedAt.getTime() + 30_000,
        });
        assert.equal(blocked.kind, "incomplete");
        assert.equal(calls.length, 0);
        const activeDuringBackoff = await store.listAutomationAlerts(
          seeded.userId,
        );
        assert.ok(
          activeDuringBackoff.some(
            (alert) => alert.alertKey === "auto_reply_global_error",
          ),
        );

        const afterBackoff = new Date(blockedAt.getTime() + 301_000);
        const sent = await sendAutomatedReplyForScheduledItem({
          store,
          userId: seeded.userId,
          history: seeded.history!,
          item: {
            post: detail.post,
            analysis: detail.analysis,
            leadId: detail.id,
          },
          schedule: seeded.schedule,
          trigger: "hourly",
          now: () => afterBackoff,
          deadlineAt: afterBackoff.getTime() + 30_000,
        });
        assert.equal(sent.kind, "sent");
        assert.equal(calls.length, 3);
        const remainingAlerts = await store.listAutomationAlerts(
          seeded.userId,
        );
        assert.equal(
          remainingAlerts.some(
            (alert) => alert.alertKey === "auto_reply_global_error",
          ),
          false,
        );
        const allAlerts = await store.listAutomationAlerts(seeded.userId, {
          includeResolved: true,
        });
        assert.ok(
          allAlerts.find(
            (alert) => alert.alertKey === "auto_reply_global_error",
          )?.resolvedAt,
        );

        // A success after the rate-limit event clears the stale backoff for
        // the next automated reply on this account.
        const second = await seedLead(store, {
          userId: seeded.userId,
          now: afterBackoff,
          publishedAt,
        });
        const secondDetail = await store.getLeadDetail(
          second.userId,
          second.lead.id,
        );
        assert.ok(secondDetail);
        const secondNow = new Date(afterBackoff.getTime() + 1_000);
        const secondSent = await sendAutomatedReplyForScheduledItem({
          store,
          userId: second.userId,
          history: second.history!,
          item: {
            post: secondDetail.post,
            analysis: secondDetail.analysis,
            leadId: secondDetail.id,
          },
          schedule: second.schedule,
          trigger: "hourly",
          now: () => secondNow,
          deadlineAt: secondNow.getTime() + 30_000,
        });
        assert.equal(secondSent.kind, "sent");
        assert.equal(calls.length, 6);
      },
    );
  });

  it("auto-resolves a global reply error alert after its cooldown expires", async () => {
    await withPacingEnv(
      {
        AUTO_REPLY_MIN_INTERVAL_MS: "0",
        AUTO_REPLY_RATE_LIMIT_BACKOFF_MS: "300000",
        AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS: "900000",
      },
      async () => {
        const store = new DemoStore();
        const rateLimitedUser = `global-cooldown-rate-${randomUUID()}`;
        await store.recordAutomationEvent({
          userId: rateLimitedUser,
          kind: "auto_reply_global_error",
          level: "error",
          message: "Threads rate limit reached.",
          metadata: { code: "rate_limited", permanent: false },
        });
        await store.recordAutomationAlert({
          userId: rateLimitedUser,
          alertKey: "auto_reply_global_error",
          severity: "error",
          title: "Automated replies are halted",
          message: "Threads rate limit reached.",
          metadata: { code: "rate_limited" },
        });
        const rateLimitedAlert = await store.listAutomationAlerts(
          rateLimitedUser,
          { includeResolved: true },
        );
        const rateLimitedAt = Math.max(
          ...rateLimitedAlert.map((alert) =>
            Date.parse(alert.lastSeenAt ?? alert.createdAt),
          ),
        );
        await reconcileRecurringReplyErrorAlert(
          store,
          rateLimitedUser,
          rateLimitedAt + 299_000,
        );
        assert.ok(
          (await store.listAutomationAlerts(rateLimitedUser)).some(
            (alert) => alert.alertKey === "auto_reply_global_error",
          ),
        );
        await reconcileRecurringReplyErrorAlert(
          store,
          rateLimitedUser,
          rateLimitedAt + 300_000,
        );
        assert.equal(
          (await store.listAutomationAlerts(rateLimitedUser)).some(
            (alert) => alert.alertKey === "auto_reply_global_error",
          ),
          false,
        );

        const otherGlobalUser = `global-cooldown-auth-${randomUUID()}`;
        await store.recordAutomationEvent({
          userId: otherGlobalUser,
          kind: "auto_reply_global_error",
          level: "error",
          message: "Your Threads connection is not authorized.",
          metadata: { code: "not_authorized", permanent: false },
        });
        await store.recordAutomationAlert({
          userId: otherGlobalUser,
          alertKey: "auto_reply_global_error",
          severity: "error",
          title: "Automated replies are halted",
          message: "Your Threads connection is not authorized.",
          metadata: { code: "not_authorized" },
        });
        const authAlert = await store.listAutomationAlerts(otherGlobalUser, {
          includeResolved: true,
        });
        const authAt = Math.max(
          ...authAlert.map((alert) =>
            Date.parse(alert.lastSeenAt ?? alert.createdAt),
          ),
        );
        await reconcileRecurringReplyErrorAlert(
          store,
          otherGlobalUser,
          authAt + 300_000,
        );
        assert.ok(
          (await store.listAutomationAlerts(otherGlobalUser)).some(
            (alert) => alert.alertKey === "auto_reply_global_error",
          ),
        );
        await reconcileRecurringReplyErrorAlert(
          store,
          otherGlobalUser,
          authAt + 900_000,
        );
        assert.equal(
          (await store.listAutomationAlerts(otherGlobalUser)).some(
            (alert) => alert.alertKey === "auto_reply_global_error",
          ),
          false,
        );
      },
    );
  });
});
