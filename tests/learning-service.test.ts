import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { learnUserPreferences } from "@/lib/services/learning";
import { DemoStore } from "@/lib/store/demo-store";
import type {
  UpsertAnalysisInput,
  UpsertPostInput,
} from "@/lib/store/types";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-learning-service-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const NOW = new Date("2026-12-25T12:00:00.000Z");

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

function postInput(userId: string, externalPostId: string): UpsertPostInput {
  return {
    userId,
    source: "demo",
    externalPostId,
    authorIdentifier: "owner",
    content: `Post ${externalPostId}`,
    permalink: null,
    publishedAt: null,
    retrievedAt: "2026-12-25T09:00:00.000Z",
  };
}

function analysisInput(
  userId: string,
  postId: string,
  overrides: Partial<UpsertAnalysisInput> = {},
): UpsertAnalysisInput {
  return {
    userId,
    postId,
    isRelevant: true,
    classification: "Website Development Needed",
    intent: "Needs a website",
    businessContext: "A local business",
    requirements: ["Home page"],
    intentScore: 80,
    relevanceScore: 85,
    specificityScore: 70,
    opportunityScore: 75,
    score: 79,
    priority: "High",
    explanation: "The author asks for a website.",
    suggestedReply: "Happy to help!",
    modelProvider: "demo-heuristic",
    modelName: "heuristic",
    promptVersion: "v2.6",
    ...overrides,
  };
}

describe("manual learning retrain service", () => {
  it("reports no_feedback when the user has no labelled analyses", async () => {
    const store = new DemoStore();
    const result = await learnUserPreferences("learn-empty", {
      store,
      now: () => NOW,
    });
    assert.equal(result.learned, false);
    assert.equal(result.reason, "no_feedback");
    assert.equal(result.feedbackCount, 0);
    assert.equal(result.profile, null);
  });

  it("retrains immediately, updates counts, and skips unchanged feedback", async () => {
    const store = new DemoStore();
    const userId = "learn-manual";
    const relevantPost = await store.upsertPost(
      postInput(userId, "learn-relevant"),
    );
    const irrelevantPost = await store.upsertPost(
      postInput(userId, "learn-irrelevant"),
    );
    const relevantAnalysis = await store.upsertAnalysis(
      analysisInput(userId, relevantPost.id),
    );
    const irrelevantAnalysis = await store.upsertAnalysis(
      analysisInput(userId, irrelevantPost.id, {
        isRelevant: false,
        classification: "Not Relevant",
        postIntent: "other",
      }),
    );
    await store.setAnalysisFeedback(userId, relevantAnalysis.id, "relevant");
    await store.setAnalysisFeedback(userId, irrelevantAnalysis.id, "irrelevant");

    const first = await learnUserPreferences(userId, {
      store,
      now: () => NOW,
    });
    assert.equal(first.learned, true);
    assert.equal(first.reason, "learned");
    assert.equal(first.feedbackCount, 2);
    assert.equal(first.newFeedbackCount, 2);
    assert.ok(first.profile);
    assert.equal(first.profile!.relevantCount, 1);
    assert.equal(first.profile!.irrelevantCount, 1);
    assert.equal(first.profile!.lastLearnedAt, NOW.toISOString());

    const repeat = await learnUserPreferences(userId, {
      store,
      now: () => new Date("2026-12-25T13:00:00.000Z"),
    });
    assert.equal(repeat.learned, false);
    assert.equal(repeat.reason, "no_new_feedback");
    assert.equal(repeat.feedbackCount, 2);
    assert.equal(repeat.profile!.lastLearnedAt, NOW.toISOString());

    await store.setAnalysisFeedback(userId, relevantAnalysis.id, "irrelevant");
    const changed = await learnUserPreferences(userId, {
      store,
      now: () => new Date("2026-12-25T14:00:00.000Z"),
    });
    assert.equal(changed.learned, true);
    assert.equal(changed.reason, "learned");
    assert.equal(changed.profile!.relevantCount, 0);
    assert.equal(changed.profile!.irrelevantCount, 2);
    assert.equal(changed.profile!.lastLearnedAt, "2026-12-25T14:00:00.000Z");
  });
});
