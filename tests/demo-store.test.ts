import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { DemoStore } from "@/lib/store/demo-store";
import type {
  UpsertAnalysisInput,
  UpsertPostInput,
} from "@/lib/store/types";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-test-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

function postInput(
  userId: string,
  externalPostId: string,
  overrides: Partial<UpsertPostInput> = {},
): UpsertPostInput {
  return {
    userId,
    source: "demo",
    externalPostId,
    authorIdentifier: "owner",
    content: `Post ${externalPostId}`,
    permalink: null,
    publishedAt: null,
    retrievedAt: "2026-12-23T10:00:00.000Z",
    ...overrides,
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
    requirements: ["Menu page"],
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
    promptVersion: "v2.2",
    ...overrides,
  };
}

async function seedLead(
  store: DemoStore,
  userId: string,
  externalPostId: string,
) {
  const post = await store.upsertPost(postInput(userId, externalPostId));
  const analysis = await store.upsertAnalysis(analysisInput(userId, post.id));
  const lead = await store.createLead(userId, post.id, analysis.id);
  return { post, analysis, lead };
}

describe("DemoStore ownership isolation", () => {
  it("prevents User B from reading or changing User A's lead (TC-002)", async () => {
    const store = new DemoStore();
    const { post, analysis, lead } = await seedLead(store, "user-a", "a-1");

    assert.equal(await store.getLeadDetail("user-b", lead.id), null);
    assert.equal(await store.getAnalysis("user-b", analysis.id), null);
    assert.equal(await store.getPost("user-b", post.id), null);
    assert.equal(await store.updateLead("user-b", lead.id, { notes: "x" }), null);
    assert.equal(await store.deleteLead("user-b", lead.id), false);
    assert.equal((await store.listLeads("user-b")).length, 0);

    const detail = await store.getLeadDetail("user-a", lead.id);
    assert.ok(detail);
    assert.equal(detail.id, lead.id);
    assert.equal(detail.notes, "");
  });

  it("keeps search history private to its owner and deletes one record only", async () => {
    const store = new DemoStore();
    const left = await seedLead(store, "hist-a", "hist-post-a");
    const created = await store.createSearchHistory({
      userId: "hist-a",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 20, analyze: true },
      status: "completed",
      resultCount: 3,
      errorMessage: null,
      errorCode: null,
      completedAt: "2026-12-23T10:00:00.000Z",
    });
    const second = await store.createSearchHistory({
      userId: "hist-a",
      dataSource: "demo",
      keyword: "web app",
      parameters: { keywords: ["web app"], limit: 10, analyze: false },
      status: "empty",
      resultCount: 0,
      errorMessage: null,
      errorCode: null,
      completedAt: "2026-12-23T11:00:00.000Z",
    });

    assert.equal(await store.getSearchHistory("hist-b", created.id), null);
    assert.equal(await store.deleteSearchHistory("hist-b", created.id), false);
    assert.equal(await store.countSearchHistory("hist-a"), 2);

    const list = await store.listSearchHistory("hist-a", 10, 0);
    assert.deepEqual(
      list.map((item) => item.id),
      [second.id, created.id],
    );
    assert.equal((await store.listSearchHistory("hist-a", 1, 1))[0].id, created.id);

    assert.equal(await store.deleteSearchHistory("hist-a", created.id), true);
    assert.equal(await store.countSearchHistory("hist-a"), 1);
    assert.ok(await store.getSearchHistory("hist-a", second.id));

    // Deleting history never removes leads, posts, or analyses.
    const detail = await store.getLeadDetail("hist-a", left.lead.id);
    assert.ok(detail);
    assert.equal(detail.post.id, left.post.id);
    assert.equal(detail.analysis.id, left.analysis.id);
  });

  it("scopes duplicate source and post IDs to each owner (TC-008)", async () => {
    const store = new DemoStore();
    const first = await store.upsertPost(postInput("dup-a", "same-id"));
    const second = await store.upsertPost(
      postInput("dup-a", "same-id", {
        content: "Updated content",
        retrievedAt: "2026-12-23T12:00:00.000Z",
      }),
    );
    assert.equal(second.id, first.id);
    assert.equal(second.content, "Updated content");
    assert.equal(second.retrievedAt, "2026-12-23T12:00:00.000Z");

    const otherSource = await store.upsertPost(
      postInput("dup-a", "same-id", { source: "threads" }),
    );
    assert.notEqual(otherSource.id, first.id);

    const otherUser = await store.upsertPost(postInput("dup-b", "same-id"));
    assert.notEqual(otherUser.id, first.id);
    assert.equal(otherUser.content, "Post same-id");
  });
});

describe("DemoStore lead lifecycle", () => {
  it("saves, lists, updates, and persists status and notes changes (TC-012, TC-013)", async () => {
    const store = new DemoStore();
    const post = await store.upsertPost(postInput("life-a", "life-1"));
    const analysis = await store.upsertAnalysis(
      analysisInput("life-a", post.id),
    );
    const lead = await store.createLead("life-a", post.id, analysis.id);
    const duplicate = await store.createLead("life-a", post.id, analysis.id);
    assert.equal(duplicate.id, lead.id);

    const list = await store.listLeads("life-a");
    assert.equal(list.length, 1);
    assert.equal(list[0].id, lead.id);
    assert.equal(list[0].post.id, post.id);

    const updated = await store.updateLead("life-a", lead.id, {
      status: "Qualified",
      notes: "Called on Tuesday.",
    });
    assert.equal(updated?.status, "Qualified");
    assert.equal(updated?.notes, "Called on Tuesday.");

    const reloaded = await store.getLeadDetail("life-a", lead.id);
    assert.equal(reloaded?.status, "Qualified");
    assert.equal(reloaded?.notes, "Called on Tuesday.");
  });

  it("deletes a lead with its notes and replies but keeps post and analysis (TC-014)", async () => {
    const store = new DemoStore();
    const { post, analysis, lead } = await seedLead(store, "del-a", "del-1");
    await store.updateLead("del-a", lead.id, { notes: "Remove me" });
    const reply = await store.createReply({
      userId: "del-a",
      leadId: lead.id,
      generatedContent: "Draft reply",
      modelProvider: "demo-heuristic",
    });
    assert.ok(await store.getReply("del-a", reply.id));

    assert.equal(await store.deleteLead("del-a", lead.id), true);
    assert.equal(await store.getLeadDetail("del-a", lead.id), null);
    assert.equal((await store.listLeads("del-a")).length, 0);
    assert.equal(await store.getReply("del-a", reply.id), null);
    assert.ok(await store.getPost("del-a", post.id));
    assert.ok(await store.getAnalysis("del-a", analysis.id));
    assert.equal(await store.deleteLead("del-a", lead.id), false);
  });

  it("deletes workspace data without touching another user's data", async () => {
    const store = new DemoStore();
    const kept = await seedLead(store, "keep-a", "keep-1");
    const cleared = await seedLead(store, "clear-a", "clear-1");
    await store.saveConnection({
      userId: "clear-a",
      provider: "threads",
      providerUserId: "threads-user",
      username: "clear_user",
      accessTokenEncrypted: "encrypted",
      tokenExpiresAt: null,
    });
    await store.createSearchHistory({
      userId: "clear-a",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 20, analyze: true },
      status: "completed",
      resultCount: 1,
      errorMessage: null,
    });

    await store.deleteWorkspaceData("clear-a");

    assert.equal(await store.getLeadDetail("clear-a", cleared.lead.id), null);
    assert.equal(await store.getPost("clear-a", cleared.post.id), null);
    assert.equal(await store.getAnalysis("clear-a", cleared.analysis.id), null);
    assert.equal(await store.getConnection("clear-a", "threads"), null);
    assert.equal(await store.countSearchHistory("clear-a"), 0);

    const keptDetail = await store.getLeadDetail("keep-a", kept.lead.id);
    assert.ok(keptDetail);
    assert.equal(keptDetail.post.id, kept.post.id);
  });
});
