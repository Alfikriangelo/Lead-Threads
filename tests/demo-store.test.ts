import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  sortByPublishedAtDesc,
  type SearchSchedule,
  type SearchScheduleRun,
} from "@/lib/domain";
import { emptyLearnedPreferences } from "@/lib/learning";
import { DemoStore } from "@/lib/store/demo-store";
import type {
  UpsertAnalysisInput,
  UpsertPostInput,
} from "@/lib/store/types";

const NOW = "2026-12-24T10:00:00.000Z";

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
    promptVersion: "v2.7",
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

  it("finds the newest queued or running search history and can exclude it", async () => {
    const store = new DemoStore();
    const base = {
      userId: "active-hist",
      dataSource: "demo" as const,
      keyword: "website",
      parameters: { keywords: ["website"], limit: 10, analyze: true },
      resultCount: 0,
      errorMessage: null,
      errorCode: null,
    };
    await store.createSearchHistory({
      ...base,
      status: "completed",
      completedAt: "2026-12-24T10:00:00.000Z",
    });
    const olderActive = await store.createSearchHistory({
      ...base,
      status: "running",
      completedAt: null,
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newerActive = await store.createSearchHistory({
      ...base,
      status: "queued",
      completedAt: null,
    });
    await store.createSearchHistory({
      ...base,
      userId: "someone-else",
      status: "queued",
      completedAt: null,
    });

    const latest = await store.findLatestActiveSearchHistory("active-hist");
    assert.equal(latest?.id, newerActive.id);
    const excluded = await store.findLatestActiveSearchHistory(
      "active-hist",
      newerActive.id,
    );
    assert.equal(excluded?.id, olderActive.id);
    assert.equal(await store.findLatestActiveSearchHistory("no-history"), null);
  });

  it("stores ordered search results per history and keeps them private to the owner", async () => {
    const store = new DemoStore();
    const postA = await store.upsertPost(postInput("res-a", "res-1"));
    const analysisA = await store.upsertAnalysis(
      analysisInput("res-a", postA.id),
    );
    const postB = await store.upsertPost(postInput("res-a", "res-2"));
    const history = await store.createSearchHistory({
      userId: "res-a",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 20, analyze: true },
      status: "completed",
      resultCount: 2,
      errorMessage: null,
      errorCode: null,
      completedAt: "2026-12-24T10:00:00.000Z",
    });

    await store.setSearchHistoryResults("res-a", history.id, [
      postB.id,
      postA.id,
      postB.id,
    ]);
    const results = await store.getSearchHistoryResults("res-a", history.id);
    assert.deepEqual(
      results.map((item) => item.post.id),
      [postB.id, postA.id],
    );
    assert.equal(results[0].analysis, null);
    assert.equal(results[0].leadId, null);
    assert.equal(results[1].analysis?.id, analysisA.id);
    assert.equal(results[1].leadId, null);

    // Other users cannot read or replace the result list.
    assert.deepEqual(await store.getSearchHistoryResults("res-b", history.id), []);
    await store.setSearchHistoryResults("res-b", history.id, [postA.id]);
    assert.deepEqual(
      (await store.getSearchHistoryResults("res-a", history.id)).map(
        (item) => item.post.id,
      ),
      [postB.id, postA.id],
    );

    const lead = await store.createLead("res-a", postA.id, analysisA.id);
    const withLead = await store.getSearchHistoryResults("res-a", history.id);
    assert.equal(withLead[1].leadId, lead.id);

    assert.equal(await store.deleteSearchHistory("res-a", history.id), true);
    assert.deepEqual(await store.getSearchHistoryResults("res-a", history.id), []);
    assert.ok(await store.getPost("res-a", postA.id));
    assert.ok(await store.getAnalysis("res-a", analysisA.id));
  });

  it("keeps deferred pending results unseen until analysis marks them seen", async () => {
    const store = new DemoStore();
    const prioritized = await store.upsertPost(
      postInput("deferred-a", "deferred-1"),
    );
    const deferred = await store.upsertPost(
      postInput("deferred-a", "deferred-2"),
    );
    const history = await store.createSearchHistory({
      userId: "deferred-a",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 20, analyze: true },
      status: "queued",
      resultCount: 2,
      errorMessage: null,
      errorCode: null,
      completedAt: null,
    });
    await store.setSearchHistoryResults("deferred-a", history.id, [
      {
        postId: prioritized.id,
        analysisStatus: "pending",
        analysisDeferred: false,
        seen: true,
      },
      {
        postId: deferred.id,
        analysisStatus: "pending",
        analysisDeferred: true,
        seen: false,
      },
    ]);

    const results = await store.getSearchHistoryResults(
      "deferred-a",
      history.id,
    );
    assert.equal(results[0].analysisDeferred, false);
    assert.equal(results[1].analysisDeferred, true);
    const seenBefore = await store.findSeenExternalPostIds(
      "deferred-a",
      "demo",
      ["deferred-1", "deferred-2"],
    );
    assert.deepEqual([...seenBefore], ["deferred-1"]);

    await store.markPostsSeen("deferred-a", [deferred.id]);
    const seenAfter = await store.findSeenExternalPostIds(
      "deferred-a",
      "demo",
      ["deferred-1", "deferred-2"],
    );
    assert.deepEqual([...seenAfter].sort(), ["deferred-1", "deferred-2"]);
  });

  it("returns search results newest published first and undated last", async () => {
    const store = new DemoStore();
    const older = await store.upsertPost(
      postInput("res-sort", "sort-old", {
        publishedAt: "2026-12-20T10:00:00.000Z",
      }),
    );
    const undated = await store.upsertPost(
      postInput("res-sort", "sort-none", { publishedAt: null }),
    );
    const newer = await store.upsertPost(
      postInput("res-sort", "sort-new", {
        publishedAt: "2026-12-22T10:00:00.000Z",
      }),
    );
    const history = await store.createSearchHistory({
      userId: "res-sort",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 20, analyze: false },
      status: "completed",
      resultCount: 3,
      errorMessage: null,
      errorCode: null,
      completedAt: "2026-12-24T10:00:00.000Z",
    });

    await store.setSearchHistoryResults("res-sort", history.id, [
      undated.id,
      older.id,
      newer.id,
    ]);
    const results = await store.getSearchHistoryResults("res-sort", history.id);
    assert.deepEqual(
      results.map((item) => item.post.id),
      [newer.id, older.id, undated.id],
    );
  });

  it("tracks per-result analysis status and keeps updates private to the owner", async () => {
    const store = new DemoStore();
    const post = await store.upsertPost(postInput("status-a", "status-1"));
    const history = await store.createSearchHistory({
      userId: "status-a",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 10, analyze: true },
      status: "queued",
      resultCount: 1,
      errorMessage: null,
      errorCode: null,
      completedAt: null,
    });
    assert.equal(history.completedAt, null);

    await store.setSearchHistoryResults("status-a", history.id, [
      {
        postId: post.id,
        analysisStatus: "pending",
        analysisAttempts: 0,
      },
    ]);
    await store.updateSearchResultStatus(
      "status-b",
      history.id,
      post.id,
      { analysisStatus: "completed", analysisAttempts: 99 },
    );
    await store.updateSearchResultStatus(
      "status-a",
      history.id,
      post.id,
      {
        analysisStatus: "failed",
        analysisErrorCode: "AI_RATE_LIMIT",
        analysisErrorMessage: "Wait before retrying.",
        analysisAttempts: 1,
      },
    );

    const results = await store.getSearchHistoryResults(
      "status-a",
      history.id,
    );
    assert.equal(results[0].analysisStatus, "failed");
    assert.equal(results[0].analysisErrorCode, "AI_RATE_LIMIT");
    assert.equal(results[0].analysisError, "Wait before retrying.");
    assert.equal(results[0].analysisAttempts, 1);

    assert.equal(
      await store.updateSearchHistory("status-b", history.id, {
        status: "completed",
      }),
      null,
    );
    const updated = await store.updateSearchHistory("status-a", history.id, {
      status: "partial",
      resultCount: 1,
      errorMessage: "AI analysis failed for 1 post.",
      errorCode: "AI_RATE_LIMIT",
      completedAt: "2026-12-24T11:00:00.000Z",
    });
    assert.equal(updated?.status, "partial");
    assert.equal(updated?.errorCode, "AI_RATE_LIMIT");
    assert.equal(updated?.completedAt, "2026-12-24T11:00:00.000Z");
  });

  it("leases queued analyses exclusively and reclaims expired leases", async () => {
    const store = new DemoStore();
    const post = await store.upsertPost(postInput("lease-a", "lease-1"));
    const history = await store.createSearchHistory({
      userId: "lease-a",
      dataSource: "demo",
      keyword: "website",
      parameters: { keywords: ["website"], limit: 10, analyze: true },
      status: "queued",
      resultCount: 1,
      errorMessage: null,
      errorCode: null,
      completedAt: null,
    });
    await store.setSearchHistoryResults("lease-a", history.id, [
      post.id,
    ]);

    const claimed = await store.claimNextSearchResultAnalysis(
      "lease-a",
      history.id,
      "2026-12-24T10:02:00.000Z",
      "2026-12-24T10:00:00.000Z",
    );
    assert.ok(claimed);
    assert.equal(claimed.attempts, 1);
    assert.equal(claimed.item.analysisStatus, "running");

    // An active lease cannot be claimed again, not even by another user.
    assert.equal(
      await store.claimNextSearchResultAnalysis(
        "lease-a",
        history.id,
        "2026-12-24T10:04:00.000Z",
        "2026-12-24T10:01:00.000Z",
      ),
      null,
    );
    assert.equal(
      await store.claimNextSearchResultAnalysis(
        "lease-b",
        history.id,
        "2026-12-24T10:04:00.000Z",
        "2026-12-24T10:01:00.000Z",
      ),
      null,
    );

    // After expiry the interrupted item is reclaimed and attempts increment.
    const reclaimed = await store.claimNextSearchResultAnalysis(
      "lease-a",
      history.id,
      "2026-12-24T10:05:00.000Z",
      "2026-12-24T10:03:00.000Z",
    );
    assert.ok(reclaimed);
    assert.equal(reclaimed.attempts, 2);

    const seen = await store.findSeenExternalPostIds("lease-a", "demo", [
      "lease-1",
      "lease-unknown",
    ]);
    assert.deepEqual([...seen], ["lease-1"]);
    assert.equal(
      (await store.findSeenExternalPostIds("lease-b", "demo", ["lease-1"]))
        .size,
      0,
    );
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

describe("published date ordering", () => {
  it("sorts newest first, places missing and invalid dates last, and is stable", () => {
    const items = [
      { id: "missing", publishedAt: null },
      { id: "old", publishedAt: "2026-12-20T10:00:00.000Z" },
      { id: "tie-a", publishedAt: "2026-12-22T10:00:00.000Z" },
      { id: "invalid", publishedAt: "not-a-date" },
      { id: "tie-b", publishedAt: "2026-12-22T10:00:00.000Z" },
      { id: "newest", publishedAt: "2026-12-23T08:00:00.000Z" },
      { id: "newest+offset", publishedAt: "2026-12-23T10:00:00.000+02:00" },
    ];
    assert.deepEqual(
      sortByPublishedAtDesc(items, (item) => item.publishedAt).map(
        (item) => item.id,
      ),
      ["newest", "newest+offset", "tie-a", "tie-b", "old", "missing", "invalid"],
    );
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

  it("tracks sent reply state and refuses to mark the same draft twice", async () => {
    const store = new DemoStore();
    const { lead } = await seedLead(store, "send-a", "send-1");
    const reply = await store.createReply({
      userId: "send-a",
      leadId: lead.id,
      generatedContent: "Initial draft",
      modelProvider: "demo-heuristic",
    });
    assert.equal(reply.sentAt, null);
    assert.equal(reply.remoteReplyId, null);

    const sent = await store.markReplySent("send-a", reply.id, {
      content: "Final sent text",
      sentAt: "2026-12-24T03:00:00.000Z",
      remoteReplyId: "remote-reply-1",
      sendSource: "manual",
    });
    assert.ok(sent);
    assert.equal(sent.generatedContent, "Final sent text");
    assert.equal(sent.sentAt, "2026-12-24T03:00:00.000Z");
    assert.equal(sent.remoteReplyId, "remote-reply-1");
    assert.equal(sent.sendSource, "manual");

    assert.equal(
      await store.markReplySent("send-a", reply.id, {
        content: "Duplicate",
        sentAt: "2026-12-24T04:00:00.000Z",
        remoteReplyId: "remote-reply-2",
        sendSource: "manual",
      }),
      null,
    );
    assert.equal(
      await store.markReplySent("send-b", reply.id, {
        content: "Wrong owner",
        sentAt: "2026-12-24T04:00:00.000Z",
        remoteReplyId: "remote-reply-3",
        sendSource: "manual",
      }),
      null,
    );

    const reloaded = await store.getReply("send-a", reply.id);
    assert.equal(reloaded?.generatedContent, "Final sent text");
    assert.equal(reloaded?.remoteReplyId, "remote-reply-1");
    const detail = await store.getLeadDetail("send-a", lead.id);
    assert.equal(detail?.replies[0].sentAt, "2026-12-24T03:00:00.000Z");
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

describe("DemoStore learning profiles and feedback", () => {
  it("sets feedback timestamp on setAnalysisFeedback", async () => {
    const store = new DemoStore();
    const post = await store.upsertPost(postInput("fb-a", "fb-1"));
    const analysis = await store.upsertAnalysis(
      analysisInput("fb-a", post.id),
    );
    const updated = await store.setAnalysisFeedback(
      "fb-a",
      analysis.id,
      "irrelevant",
    );
    assert.ok(updated);
    assert.equal(updated.feedback, "irrelevant");
    assert.ok(updated.feedbackUpdatedAt);

    const fetched = await store.getAnalysis("fb-a", analysis.id);
    assert.ok(fetched);
    assert.equal(fetched.feedback, "irrelevant");
    assert.ok(fetched.feedbackUpdatedAt);
  });

  it("resets feedback timestamp when analysis is re-upserted", async () => {
    const store = new DemoStore();
    const post = await store.upsertPost(postInput("fb-b", "fb-2"));
    const analysis = await store.upsertAnalysis(
      analysisInput("fb-b", post.id),
    );
    await store.setAnalysisFeedback("fb-b", analysis.id, "relevant");
    const before = (await store.getAnalysis("fb-b", analysis.id))!
      .feedbackUpdatedAt;

    const reUpserted = await store.upsertAnalysis(
      analysisInput("fb-b", post.id),
    );
    assert.equal(reUpserted.feedback, null);
    assert.equal(reUpserted.feedbackUpdatedAt, null);

    await store.setAnalysisFeedback("fb-b", analysis.id, "irrelevant");
    const after = (await store.getAnalysis("fb-b", analysis.id))!
      .feedbackUpdatedAt;
    assert.ok(after);
    assert.ok(after !== before || after.length > 0);
  });

  it("lists feedback examples joined with posts", async () => {
    const store = new DemoStore();
    const post = await store.upsertPost(postInput("fb-c", "fb-3"));
    const analysis = await store.upsertAnalysis(
      analysisInput("fb-c", post.id),
    );
    await store.setAnalysisFeedback("fb-c", analysis.id, "relevant");

    const examples = await store.listFeedbackExamples("fb-c");
    assert.equal(examples.length, 1);
    assert.equal(examples[0].analysis.id, analysis.id);
    assert.equal(examples[0].analysis.feedback, "relevant");
    assert.equal(examples[0].post.id, post.id);
    assert.equal(examples[0].post.content, "Post fb-3");
  });

  it("only lists feedback-labelled analyses for the owner", async () => {
    const store = new DemoStore();
    const postA = await store.upsertPost(postInput("fb-d", "fb-d-1"));
    const postB = await store.upsertPost(postInput("fb-e", "fb-e-1"));
    const analysisA = await store.upsertAnalysis(
      analysisInput("fb-d", postA.id),
    );
    const analysisB = await store.upsertAnalysis(
      analysisInput("fb-e", postB.id),
    );
    await store.setAnalysisFeedback("fb-d", analysisA.id, "relevant");
    await store.setAnalysisFeedback("fb-e", analysisB.id, "irrelevant");

    const examplesA = await store.listFeedbackExamples("fb-d");
    const examplesB = await store.listFeedbackExamples("fb-e");
    assert.equal(examplesA.length, 1);
    assert.equal(examplesB.length, 1);
    assert.equal(examplesA[0].analysis.id, analysisA.id);
    assert.equal(examplesB[0].analysis.id, analysisB.id);
  });

  it("returns null learning profile when none saved", async () => {
    const store = new DemoStore();
    const profile = await store.getUserLearningProfile("fb-f");
    assert.equal(profile, null);
  });

  it("saves and loads a learning profile", async () => {
    const store = new DemoStore();
    const prefs = emptyLearnedPreferences();
    prefs.irrelevantExamples.push({
      analysisId: "a1",
      postId: "p1",
      content: "need a web developer",
      classification: "Not Relevant",
      postIntent: null,
      topics: [],
      requirements: [],
      score: 10,
      feedbackAt: NOW,
    });

    const saved = await store.saveUserLearningProfile({
      userId: "fb-f",
      feedbackFingerprint: "abc123",
      feedbackCount: 1,
      relevantCount: 0,
      irrelevantCount: 1,
      lastLearnedAt: NOW,
      updatedAt: NOW,
      preferences: prefs,
    });
    assert.equal(saved.userId, "fb-f");
    assert.equal(saved.feedbackFingerprint, "abc123");
    assert.equal(saved.feedbackCount, 1);
    assert.equal(saved.irrelevantCount, 1);
    assert.equal(saved.preferences.irrelevantExamples.length, 1);

    const loaded = await store.getUserLearningProfile("fb-f");
    assert.ok(loaded);
    assert.equal(loaded!.feedbackFingerprint, "abc123");
    assert.equal(loaded!.preferences.irrelevantExamples.length, 1);
  });

  it("isolates learning profiles by user", async () => {
    const store = new DemoStore();
    await store.saveUserLearningProfile({
      userId: "fb-g",
      feedbackFingerprint: "user-g",
      feedbackCount: 1,
      relevantCount: 1,
      irrelevantCount: 0,
      lastLearnedAt: NOW,
      updatedAt: NOW,
      preferences: emptyLearnedPreferences(),
    });
    const profileG = await store.getUserLearningProfile("fb-g");
    const profileH = await store.getUserLearningProfile("fb-h");
    assert.ok(profileG);
    assert.equal(profileG!.userId, "fb-g");
    assert.equal(profileH, null);
  });

  it("lists user IDs that have feedback", async () => {
    const store = new DemoStore();
    const postA = await store.upsertPost(postInput("fb-h", "fb-h-1"));
    const postB = await store.upsertPost(postInput("fb-i", "fb-i-1"));
    const analysisA = await store.upsertAnalysis(
      analysisInput("fb-h", postA.id),
    );
    const analysisB = await store.upsertAnalysis(
      analysisInput("fb-i", postB.id),
    );
    await store.setAnalysisFeedback("fb-h", analysisA.id, "relevant");
    await store.setAnalysisFeedback("fb-i", analysisB.id, "irrelevant");

    const userIds = await store.listUserIdsWithFeedback();
    assert.ok(userIds.includes("fb-h"), "fb-h should have feedback");
    assert.ok(userIds.includes("fb-i"), "fb-i should have feedback");
  });

  it("deletes learning profiles on workspace data deletion", async () => {
    const store = new DemoStore();
    await store.saveUserLearningProfile({
      userId: "fb-j",
      feedbackFingerprint: "keep",
      feedbackCount: 1,
      relevantCount: 0,
      irrelevantCount: 1,
      lastLearnedAt: NOW,
      updatedAt: NOW,
      preferences: emptyLearnedPreferences(),
    });
    await store.deleteWorkspaceData("fb-j");
    assert.equal(await store.getUserLearningProfile("fb-j"), null);
  });
});

function scheduleFor(
  userId: string,
  overrides: Partial<SearchSchedule> = {},
): SearchSchedule {
  return {
    userId,
    enabled: true,
    goal: "Find website buyers",
    keywords: ["website"],
    source: "ckelepel_threads",
    language: "all",
    limit: 50,
    autoReply: true,
    maxRepliesPerRun: 3,
    lastRunAt: null,
    lastRunStatus: null,
    lastRunError: null,
    lastFetchedCount: 0,
    lastRepliedCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("DemoStore search schedules", () => {
  it("saves, updates, and isolates one schedule per user", async () => {
    const store = new DemoStore();
    const saved = await store.saveSearchSchedule(scheduleFor("sched-a"));
    assert.equal(saved.goal, "Find website buyers");
    assert.equal(saved.limit, 50);

    const updated = await store.saveSearchSchedule(
      scheduleFor("sched-a", {
        enabled: false,
        goal: "Updated goal",
        keywords: ["web app"],
        source: "threads",
        language: "en",
        autoReply: false,
        maxRepliesPerRun: 5,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-25T00:00:00.000Z",
      }),
    );
    assert.equal(updated.createdAt, NOW);
    assert.equal(updated.goal, "Updated goal");
    assert.equal(updated.enabled, false);
    assert.deepEqual(updated.keywords, ["web app"]);

    assert.deepEqual(await store.getSearchSchedule("sched-a"), updated);
    assert.equal(await store.getSearchSchedule("sched-b"), null);
    assert.equal((await store.listEnabledSearchSchedules()).length, 0);

    await store.saveSearchSchedule(scheduleFor("sched-b"));
    await store.saveSearchSchedule(scheduleFor("sched-c"));
    const enabled = await store.listEnabledSearchSchedules();
    assert.deepEqual(
      enabled.map((item) => item.userId),
      ["sched-b", "sched-c"],
    );
  });

  it("records the latest run summary and deletes it with workspace data", async () => {
    const store = new DemoStore();
    await store.saveSearchSchedule(scheduleFor("sched-run"));
    await store.saveSearchSchedule(scheduleFor("sched-keep"));
    assert.equal(
      await store.updateSearchScheduleRun("missing-user", {
        lastRunAt: NOW,
        lastRunStatus: "success",
        lastRunError: null,
        lastFetchedCount: 1,
        lastRepliedCount: 0,
      }),
      null,
    );

    const updated = await store.updateSearchScheduleRun("sched-run", {
      lastRunAt: NOW,
      lastRunStatus: "partial",
      lastRunError: "Auto-reply continues on the next hourly run.",
      lastFetchedCount: 12,
      lastRepliedCount: 2,
    });
    assert.equal(updated?.lastRunStatus, "partial");
    assert.equal(updated?.lastRunAt, NOW);
    assert.equal(updated?.lastFetchedCount, 12);
    assert.equal(updated?.lastRepliedCount, 2);
    assert.equal(
      updated?.lastRunError,
      "Auto-reply continues on the next hourly run.",
    );

    await store.deleteWorkspaceData("sched-run");
    assert.equal(await store.getSearchSchedule("sched-run"), null);
    assert.ok(await store.getSearchSchedule("sched-keep"));
  });

  it("stores automation run history newest first and deletes it with workspace data", async () => {
    const store = new DemoStore();
    const run = (
      id: string,
      userId: string,
      startedAt: string,
      overrides: Partial<SearchScheduleRun> = {},
    ): SearchScheduleRun => ({
      id,
      userId,
      trigger: "hourly",
      status: "success",
      goal: "Find website buyers",
      keywords: ["website"],
      source: "ckelepel_threads",
      autoReply: true,
      startedAt,
      finishedAt: startedAt,
      fetchedCount: 4,
      leadsSavedCount: 2,
      repliedCount: 1,
      analysisPending: false,
      searchHistoryId: null,
      errorMessage: null,
      ...overrides,
    });

    await store.createSearchScheduleRun(
      run("run-old", "hist-a", "2026-12-25T08:00:00.000Z"),
    );
    await store.createSearchScheduleRun(
      run("run-new", "hist-a", "2026-12-25T10:00:00.000Z", {
        trigger: "manual",
        status: "failed",
        errorMessage: "Temporary failure",
      }),
    );
    await store.createSearchScheduleRun(
      run("run-other", "hist-b", "2026-12-25T11:00:00.000Z"),
    );

    const listed = await store.listSearchScheduleRuns("hist-a");
    assert.deepEqual(listed.map((item) => item.id), ["run-new", "run-old"]);
    assert.equal(listed[0].trigger, "manual");
    assert.equal(listed[0].status, "failed");
    assert.equal(await store.countSearchScheduleRuns("hist-a"), 2);
    assert.equal(await store.countSearchScheduleRuns("hist-b"), 1);

    const page = await store.listSearchScheduleRuns("hist-a", 1, 1);
    assert.deepEqual(page.map((item) => item.id), ["run-old"]);

    await store.deleteWorkspaceData("hist-a");
    assert.equal(await store.countSearchScheduleRuns("hist-a"), 0);
    assert.equal(await store.countSearchScheduleRuns("hist-b"), 1);
  });

  it("updates schedule run records and counts history automation outcomes", async () => {
    const store = new DemoStore();
    const userId = "sched-outcome-user";
    await store.saveSearchSchedule(scheduleFor(userId));
    await store.createSearchScheduleRun({
      id: "run-outcome",
      userId,
      trigger: "hourly",
      status: "partial",
      goal: "Find website buyers",
      keywords: ["website"],
      source: "ckelepel_threads",
      autoReply: true,
      startedAt: "2026-12-25T08:00:00.000Z",
      finishedAt: "2026-12-25T08:00:30.000Z",
      fetchedCount: 3,
      leadsSavedCount: 0,
      repliedCount: 0,
      analysisPending: true,
      searchHistoryId: null,
      errorMessage: "Pending analysis",
    });

    const updated = await store.updateSearchScheduleRunRecord(
      userId,
      "run-outcome",
      {
        status: "success",
        leadsSavedCount: 2,
        repliedCount: 1,
        analysisPending: false,
        errorMessage: null,
      },
    );
    assert.ok(updated);
    assert.equal(updated.status, "success");
    assert.equal(updated.leadsSavedCount, 2);
    assert.equal(updated.repliedCount, 1);
    assert.equal(updated.analysisPending, false);
    assert.equal(updated.errorMessage, null);
    assert.equal(
      await store.updateSearchScheduleRunRecord("other-user", "run-outcome", {
        leadsSavedCount: 9,
      }),
      null,
    );

    const { post, analysis } = await seedLead(
      store,
      userId,
      "outcome-post-1",
    );
    const lead = await store.findLeadByPost(userId, post.id);
    assert.ok(lead);
    const history = await store.createSearchHistory({
      userId,
      dataSource: "demo",
      keyword: "website",
      parameters: {
        keywords: ["website"],
        limit: 20,
        analyze: true,
        schedule: true,
      },
      status: "completed",
      resultCount: 1,
      errorMessage: null,
    });
    await store.setSearchHistoryResults(userId, history.id, [post.id]);
    const autoReply = await store.createReply({
      userId,
      leadId: lead.id,
      generatedContent: "Auto reply",
      modelProvider: "demo-heuristic",
    });
    await store.markReplySent(userId, autoReply.id, {
      content: "Auto reply",
      sentAt: "2026-12-25T08:01:00.000Z",
      remoteReplyId: "remote-auto",
      sendSource: "hourly_automation",
    });
    const manualReply = await store.createReply({
      userId,
      leadId: lead.id,
      generatedContent: "Manual reply",
      modelProvider: "demo-heuristic",
    });
    await store.markReplySent(userId, manualReply.id, {
      content: "Manual reply",
      sentAt: "2026-12-25T08:02:00.000Z",
      remoteReplyId: "remote-manual",
      sendSource: "manual",
    });

    assert.deepEqual(
      await store.countSearchHistoryAutomationOutcomes(userId, history.id),
      { leadsSavedCount: 1, repliedCount: 1 },
    );
    assert.deepEqual(
      await store.countSearchHistoryAutomationOutcomes(
        "other-user",
        history.id,
      ),
      { leadsSavedCount: 0, repliedCount: 0 },
    );
    assert.ok(analysis.id);
  });
});
