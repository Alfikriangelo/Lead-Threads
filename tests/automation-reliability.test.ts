import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { AutomationMetadata } from "@/lib/domain";
import {
  isRetryableAutomationJob,
  prioritizeAutomationJobsForDisplay,
} from "@/lib/automation-jobs";
import {
  sanitizeAutomationMetadata,
  sanitizeAutomationText,
} from "@/lib/observability";
import { DemoStore } from "@/lib/store/demo-store";
import { SupabaseStore } from "@/lib/store/supabase-store";
import type {
  ClaimAutomationJobInput,
  ClaimAutomationReplyInput,
} from "@/lib/store/types";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-automation-reliability-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const originalEnv = new Map<string, string | undefined>();
const ENV_KEYS = ["APP_MODE", "DEMO_DATA_FILE"] as const;

before(async () => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key]);
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(tempDir, { recursive: true, force: true });
});

function nextIso(msFromNow: number): string {
  return new Date(Date.now() + msFromNow).toISOString();
}

async function seedLeadReply(
  store: DemoStore,
  userId: string,
  options: { externalPostId?: string; modelProvider?: string } = {},
) {
  const post = await store.upsertPost({
    userId,
    source: "threads",
    externalPostId: options.externalPostId ?? "9876543210",
    authorIdentifier: "owner",
    content: "Butuh jasa pembuatan website untuk toko kue.",
    permalink: "https://www.threads.com/@owner/post/DhUIr2iFmP0",
    publishedAt: "2026-12-24T00:00:00.000Z",
    retrievedAt: "2026-12-24T00:00:00.000Z",
  });
  const analysis = await store.upsertAnalysis({
    userId,
    postId: post.id,
    isRelevant: true,
    classification: "Website Development Needed",
    intent: "Needs a new website",
    businessContext: null,
    requirements: [],
    intentScore: 80,
    relevanceScore: 85,
    specificityScore: 70,
    opportunityScore: 75,
    score: 82,
    priority: "High",
    explanation: "The author asks for a website.",
    suggestedReply: "Halo, siap bantu buat website-nya.",
    modelProvider: "groq:test-model",
    modelName: "test-model",
    promptVersion: "v9-test",
  });
  const lead = await store.createLead(userId, post.id, analysis.id);
  const reply = await store.createReply({
    userId,
    leadId: lead.id,
    generatedContent: "Halo, siap bantu buat website-nya.",
    modelProvider: options.modelProvider ?? "groq:test-model",
  });
  return { post, analysis, lead, reply };
}

describe("automation observability sanitization", () => {
  it("redacts every credential-like value and control characters", () => {
    const text = sanitizeAutomationText(
      "  first gsk_secret111 then Bearer abcdefgh12345 and gsk_second222\ntrailing  ",
    );
    assert.equal(text.includes("gsk_secret111"), false);
    assert.equal(text.includes("abcdefgh12345"), false);
    assert.equal(text.includes("gsk_second222"), false);
    assert.equal((text.match(/\[redacted\]/g) ?? []).length, 3);
    assert.equal(/[\u0000-\u001f\u007f]/.test(text), false);

    const long = sanitizeAutomationText("x".repeat(400), 80);
    assert.equal(long.length, 80);
    assert.equal(sanitizeAutomationText(123 as unknown), "");
  });

  it("keeps only short non-secret metadata primitives", () => {
    const metadata = sanitizeAutomationMetadata({
      apiKey: "gsk_secret",
      accessToken: "token-value",
      cookie: "sessionid=abc",
      password: "hunter2",
      authorization: "Bearer abcdefgh12345",
      payload: "raw body",
      email: "buyer@example.com",
      inlineSecret: "Authorization: Bearer abcdefgh12345",
      nested: { unsafe: true },
      tooLong: "a".repeat(241),
      clean: "auto reply sent",
      count: 3,
      ok: true,
      nullable: null,
      notFinite: Number.NaN,
    });
    assert.deepEqual(metadata, {
      clean: "auto reply sent",
      count: 3,
      ok: true,
      nullable: null,
    });
  });

  it("records, filters, deduplicates, resolves, and persists events and alerts", async () => {
    const store = new DemoStore();
    const userId = `obs-user-${crypto.randomUUID()}`;
    const otherUser = `obs-other-${crypto.randomUUID()}`;

    const event = await store.recordAutomationEvent({
      userId,
      kind: "auto reply failed",
      level: "error",
      message:
        "Upstream rejected Bearer abcdefgh12345 with gsk_secretkey999 and details",
      metadata: {
        leadId: "lead-1",
        apiKey: "gsk_secretkey999",
        token: "never-store",
        safeCount: 2,
      },
    });
    assert.equal(event.kind, "auto_reply_failed");
    assert.equal(event.level, "error");
    assert.equal(event.message.includes("abcdefgh12345"), false);
    assert.equal(event.message.includes("gsk_secretkey999"), false);
    assert.deepEqual(event.metadata, { leadId: "lead-1", safeCount: 2 });

    await store.recordAutomationEvent({
      userId,
      kind: "auto_reply_sent",
      level: "info",
      message: "Automated reply sent.",
    });
    await store.recordAutomationEvent({
      userId: otherUser,
      kind: "auto_reply_sent",
      level: "info",
      message: "Other user.",
    });

    const errorEvents = await store.listAutomationEvents(userId, {
      level: "error",
    });
    assert.equal(errorEvents.length, 1);
    assert.equal(errorEvents[0].id, event.id);
    const kindEvents = await store.listAutomationEvents(userId, {
      kind: "auto_reply_sent",
      limit: 1,
    });
    assert.equal(kindEvents.length, 1);
    assert.equal(kindEvents[0].message, "Automated reply sent.");
    assert.equal(await store.countAutomationEvents(userId), 2);
    assert.equal(
      await store.countAutomationEvents(userId, { level: "error" }),
      1,
    );
    assert.equal(
      await store.countAutomationEvents(userId, { kind: "auto_reply_sent" }),
      1,
    );

    // A fresh store instance reads persisted observability rows.
    const reloaded = new DemoStore();
    assert.equal(await reloaded.countAutomationEvents(userId), 2);
    assert.equal(await reloaded.countAutomationEvents(otherUser), 1);
    assert.equal(
      await reloaded.countAutomationEvents(otherUser, { level: "error" }),
      0,
    );

    const alert = await store.recordAutomationAlert({
      userId,
      alertKey: "scheduled_search_failed",
      severity: "error",
      title: "Run failed Bearer abcdefgh12345",
      message: "Check connection gsk_secretkey999",
      metadata: { apiKey: "gsk_secretkey999", trigger: "hourly" },
    });
    assert.equal(alert.resolvedAt, null);
    assert.equal(alert.title.includes("abcdefgh12345"), false);
    assert.equal(alert.message.includes("gsk_secretkey999"), false);
    assert.deepEqual(alert.metadata, { trigger: "hourly" });

    const updated = await store.recordAutomationAlert({
      userId,
      alertKey: "scheduled_search_failed",
      severity: "warning",
      title: "Still failing",
      message: "Retrying next hour.",
      metadata: { trigger: "manual" },
    });
    assert.equal(updated.id, alert.id);
    assert.equal(updated.severity, "warning");
    assert.equal(updated.title, "Still failing");
    assert.equal(updated.firstSeenAt, alert.firstSeenAt);
    assert.equal(updated.resolvedAt, null);

    assert.equal(
      await store.resolveAutomationAlert(userId, "scheduled_search_failed"),
      true,
    );
    assert.equal(
      await store.resolveAutomationAlert(userId, "scheduled_search_failed"),
      false,
    );
    assert.equal(await store.resolveAutomationAlert(userId, "missing"), false);
    assert.equal((await store.listAutomationAlerts(userId)).length, 0);
    const allAlerts = await store.listAutomationAlerts(userId, {
      includeResolved: true,
    });
    assert.equal(allAlerts.length, 1);
    assert.ok(allAlerts[0].resolvedAt);
    assert.equal((await store.listAutomationAlerts(otherUser)).length, 0);
  });
});

describe("atomic auto-reply claims", () => {
  it("allows only one concurrent claim, recovers expired leases, and blocks sent posts", async () => {
    const store = new DemoStore();
    const userId = `claim-user-${crypto.randomUUID()}`;
    const postId = "post-claim-1";
    const nowIso = nextIso(0);
    const leaseFuture = nextIso(120_000);
    const leasePast = nextIso(-1_000);

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        store.claimAutomationReply({
          userId,
          postId,
          leadId: `lead-${index}`,
          historyId: `history-${index}`,
          nowIso,
          leaseExpiresAt: leaseFuture,
        }),
      ),
    );
    const winners = results.filter((claim) => claim !== null);
    assert.equal(winners.length, 1);
    assert.equal(winners[0].status, "claimed");
    assert.equal(winners[0].postId, postId);

    // Active lease blocks other workers.
    const blocked = await store.claimAutomationReply({
      userId,
      postId,
      leadId: "lead-new",
      historyId: "history-new",
      nowIso,
      leaseExpiresAt: leaseFuture,
    });
    assert.equal(blocked, null);

    // Lease recovery reclaims the claim and resets prior ownership fields.
    const recovered = await store.claimAutomationReply({
      userId,
      postId,
      leadId: "lead-recovered",
      historyId: "history-recovered",
      nowIso: nextIso(180_000),
      leaseExpiresAt: nextIso(300_000),
    });
    assert.ok(recovered);
    assert.equal(recovered.leadId, "lead-recovered");
    assert.equal(recovered.historyId, "history-recovered");
    assert.equal(recovered.replyId, null);

    await store.completeAutomationReply(userId, postId, {
      replyId: "reply-sent",
    });
    const sent = await store.getAutomationReplyClaim(userId, postId);
    assert.ok(sent);
    assert.equal(sent.status, "sent");
    assert.equal(sent.replyId, "reply-sent");
    assert.equal(sent.leaseExpiresAt, null);

    // A sent post can never be claimed again, even with an expired lease.
    assert.equal(
      await store.claimAutomationReply({
        userId,
        postId,
        leadId: "lead-again",
        historyId: "history-again",
        nowIso,
        leaseExpiresAt: leasePast,
      }),
      null,
    );

    // Releasing only clears uncompleted claims; sent claims remain.
    await store.releaseAutomationReply(userId, postId);
    assert.equal(
      (await store.getAutomationReplyClaim(userId, postId))?.status,
      "sent",
    );

    // Expired claimed lease with an explicit expired lease on reclaim.
    const postId2 = "post-claim-2";
    const first = await store.claimAutomationReply({
      userId,
      postId: postId2,
      leadId: "lead-2",
      historyId: "history-2",
      nowIso: nextIso(-5_000),
      leaseExpiresAt: leasePast,
    });
    assert.ok(first);
    const reclaimed = await store.claimAutomationReply({
      userId,
      postId: postId2,
      leadId: "lead-2b",
      historyId: "history-2b",
      nowIso,
      leaseExpiresAt: leaseFuture,
    });
    assert.ok(reclaimed);
    assert.equal(reclaimed.leadId, "lead-2b");

    await store.releaseAutomationReply(userId, postId2);
    assert.equal(await store.getAutomationReplyClaim(userId, postId2), null);
    // Released claims can be claimed again.
    const afterRelease = await store.claimAutomationReply({
      userId,
      postId: postId2,
      leadId: "lead-2c",
      historyId: "history-2c",
      nowIso,
      leaseExpiresAt: leaseFuture,
    });
    assert.ok(afterRelease);

    assert.equal(
      await store.getAutomationReplyClaim(
        `another-${crypto.randomUUID()}`,
        postId,
      ),
      null,
    );
  });
});

describe("durable automation jobs", () => {
  it("deduplicates enqueue, sanitizes payloads, and claims due jobs atomically", async () => {
    const store = new DemoStore();
    const userId = `job-user-${crypto.randomUUID()}`;
    const dueIso = nextIso(-1_000);
    const futureIso = nextIso(60_000);
    const leaseIso = nextIso(120_000);

    const job = await store.enqueueAutomationJob({
      userId,
      type: "analysis",
      dedupeKey: "analysis:history-1:post-1",
      maxAttempts: 3,
      availableAt: dueIso,
      payload: {
        historyId: "history-1",
        accessToken: "never-store",
        nested: { raw: "skip" },
      } as unknown as AutomationMetadata,
    });
    assert.equal(job.status, "pending");
    assert.equal(job.attempts, 0);
    assert.equal(job.maxAttempts, 3);
    assert.deepEqual(job.payload, { historyId: "history-1" });

    const duplicate = await store.enqueueAutomationJob({
      userId,
      type: "reply",
      dedupeKey: "analysis:history-1:post-1",
      maxAttempts: 10,
      availableAt: futureIso,
      payload: { changed: true },
    });
    assert.equal(duplicate.id, job.id);
    assert.equal(duplicate.type, "analysis");
    assert.equal(duplicate.maxAttempts, 3);

    const futureJob = await store.enqueueAutomationJob({
      userId,
      type: "reply",
      dedupeKey: "reply:history-1:post-1",
      maxAttempts: 4,
      availableAt: futureIso,
      payload: { postId: "post-1" },
    });

    const [claimA, claimB, claimC] = await Promise.all([
      store.claimAutomationJob({
        userId,
        types: ["analysis"],
        nowIso: dueIso,
        leaseExpiresAt: leaseIso,
      }),
      store.claimAutomationJob({
        userId,
        types: ["analysis"],
        nowIso: dueIso,
        leaseExpiresAt: leaseIso,
      }),
      store.claimAutomationJob({
        userId,
        types: ["reply"],
        nowIso: dueIso,
        leaseExpiresAt: leaseIso,
      }),
    ]);
    const analysisClaims = [claimA, claimB].filter(
      (claimed) => claimed !== null,
    );
    assert.equal(analysisClaims.length, 1);
    assert.equal(analysisClaims[0].id, job.id);
    assert.equal(analysisClaims[0].status, "running");
    assert.equal(analysisClaims[0].attempts, 1);
    assert.equal(claimC, null);

    // Active lease prevents re-claim until expiry.
    assert.equal(
      await store.claimAutomationJob({
        userId,
        types: ["analysis"],
        nowIso: dueIso,
        leaseExpiresAt: leaseIso,
      }),
      null,
    );

    // Targeted jobId claim can claim an available pending reply job.
    const targeted = await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: futureJob.id,
      nowIso: futureIso,
      leaseExpiresAt: leaseIso,
    });
    assert.ok(targeted);
    assert.equal(targeted.id, futureJob.id);
    assert.equal(targeted.attempts, 1);
    assert.equal(
      await store.claimAutomationJob({
        userId,
        types: ["reply"],
        jobId: futureJob.id,
        nowIso: futureIso,
        leaseExpiresAt: leaseIso,
      }),
      null,
    );

    // Expired running lease can be reclaimed.
    const leaseExpiredIso = nextIso(130_000);
    const reclaimed = await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: futureJob.id,
      nowIso: leaseExpiredIso,
      leaseExpiresAt: nextIso(300_000),
    });
    assert.ok(reclaimed);
    assert.equal(reclaimed.attempts, 2);

    const completed = await store.completeAutomationJob(userId, job.id);
    assert.ok(completed);
    assert.equal(completed.status, "completed");
    assert.equal(completed.leaseExpiresAt, null);
    assert.ok(completed.completedAt);

    const jobs = await store.listAutomationJobs(userId, {
      type: "analysis",
    });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].id, job.id);
    assert.equal(await store.countAutomationJobs(userId), 2);
    assert.equal(await store.countAutomationJobs(userId, "completed"), 1);
    assert.equal(await store.countAutomationJobs(userId, "pending"), 0);
  });

  it("retries failed jobs with backoff, dead-letters exhausted jobs, and can revive them", async () => {
    const store = new DemoStore();
    const userId = `job-fail-user-${crypto.randomUUID()}`;
    const t0 = "2030-01-01T00:00:00.000Z";
    const job = await store.enqueueAutomationJob({
      userId,
      type: "reply",
      dedupeKey: "reply:history:post",
      maxAttempts: 2,
      availableAt: t0,
    });

    const first = await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: job.id,
      nowIso: t0,
      leaseExpiresAt: "2030-01-01T00:02:00.000Z",
    });
    assert.ok(first);
    assert.equal(first.attempts, 1);

    const failed = await store.failAutomationJob(userId, job.id, {
      error: "Provider said Bearer abcdefgh12345 gsk_secretkey123 rejected",
      nowIso: t0,
    });
    assert.ok(failed);
    assert.equal(failed.status, "pending");
    assert.equal(failed.attempts, 1);
    assert.equal(failed.leaseExpiresAt, null);
    assert.equal(failed.lastError?.includes("abcdefgh12345"), false);
    assert.equal(failed.lastError?.includes("gsk_secretkey123"), false);
    // Default retry delay for attempt 1 is 60 seconds.
    assert.equal(failed.availableAt, "2030-01-01T00:01:00.000Z");

    assert.equal(
      await store.claimAutomationJob({
        userId,
        types: ["reply"],
        jobId: job.id,
        nowIso: "2030-01-01T00:00:30.000Z",
        leaseExpiresAt: "2030-01-01T00:02:30.000Z",
      }),
      null,
    );

    const second = await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: job.id,
      nowIso: "2030-01-01T00:01:00.000Z",
      leaseExpiresAt: "2030-01-01T00:03:00.000Z",
    });
    assert.ok(second);
    assert.equal(second.attempts, 2);

    const dead = await store.failAutomationJob(userId, job.id, {
      error: "Still failing",
      nowIso: "2030-01-01T00:01:00.000Z",
    });
    assert.ok(dead);
    assert.equal(dead.status, "dead_letter");
    assert.equal(dead.attempts, 2);
    assert.equal(dead.completedAt, null);
    assert.equal(
      await store.claimAutomationJob({
        userId,
        types: ["reply"],
        jobId: job.id,
        nowIso: "2099-01-01T00:00:00.000Z",
        leaseExpiresAt: "2099-01-01T00:02:00.000Z",
      }),
      null,
    );

    const retried = await store.retryAutomationJob(
      userId,
      job.id,
      "2099-01-01T00:00:00.000Z",
    );
    assert.ok(retried);
    assert.equal(retried.status, "pending");
    assert.equal(retried.attempts, 0);
    assert.equal(retried.availableAt, "2099-01-01T00:00:00.000Z");
    assert.equal(retried.leaseExpiresAt, null);
    assert.equal(retried.lastError, null);
    assert.equal(retried.completedAt, null);

    const revived = await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: job.id,
      nowIso: "2099-01-01T00:00:00.000Z",
      leaseExpiresAt: "2099-01-01T00:02:00.000Z",
    });
    assert.ok(revived);
    assert.equal(revived.attempts, 1);

    assert.equal(
      await store.completeAutomationJob(userId, "missing-job-id"),
      null,
    );
    assert.equal(
      await store.failAutomationJob(userId, "missing-job-id", {
        error: "x",
      }),
      null,
    );
    assert.equal(
      await store.retryAutomationJob(userId, "missing-job-id"),
      null,
    );
  });

  it("recovers orphaned pending and expired running jobs, dead-letters exhausted ones, and cleans old discovery jobs", async () => {
    const store = new DemoStore();
    const userId = `job-recover-user-${crypto.randomUUID()}`;
    const nowIso = "2030-01-01T01:00:00.000Z";
    const oldIso = "2030-01-01T00:00:00.000Z";
    const makeJob = async (input: {
      type: "analysis" | "discovery" | "reply";
      dedupeKey: string;
      maxAttempts?: number;
    }) => {
      const job = await store.enqueueAutomationJob({
        userId,
        type: input.type,
        dedupeKey: input.dedupeKey,
        maxAttempts: input.maxAttempts ?? 3,
        availableAt: oldIso,
        payload: { historyId: "h1", postId: "p1" },
      });
      return job;
    };

    const pendingAnalysis = await makeJob({
      type: "analysis",
      dedupeKey: "analysis:h1:p1",
    });
    const runningAnalysis = await makeJob({
      type: "analysis",
      dedupeKey: "analysis:h1:p2",
      maxAttempts: 1,
    });
    await store.claimAutomationJob({
      userId,
      types: ["analysis"],
      jobId: runningAnalysis.id,
      nowIso: oldIso,
      leaseExpiresAt: "2030-01-01T00:01:00.000Z",
    });
    const expiredReply = await makeJob({
      type: "reply",
      dedupeKey: "reply:h1:p1",
    });
    await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: expiredReply.id,
      nowIso: oldIso,
      leaseExpiresAt: "2030-01-01T00:01:00.000Z",
    });
    const oldDiscovery = await makeJob({
      type: "discovery",
      dedupeKey: "discovery:old",
    });
    const freshPending = await store.enqueueAutomationJob({
      userId,
      type: "analysis",
      dedupeKey: "analysis:fresh",
      maxAttempts: 3,
      availableAt: nowIso,
    });
    const completed = await makeJob({
      type: "analysis",
      dedupeKey: "analysis:done",
    });
    await store.completeAutomationJob(userId, completed.id);

    const recovered = await store.recoverOrphanedAutomationJobs(userId, {
      nowIso,
    });
    assert.equal(recovered.requeued, 2);
    assert.equal(recovered.deadLettered, 1);
    assert.equal(recovered.cleaned, 1);
    // Only requeued analysis jobs are returned for immediate execution;
    // dead-lettered jobs stay available for manual retry instead.
    assert.deepEqual(
      recovered.analysisJobs.map((job) => job.id),
      [pendingAnalysis.id],
    );

    const jobs = await store.listAutomationJobs(userId, { limit: 20 });
    const byId = new Map(jobs.map((job) => [job.id, job]));
    assert.equal(byId.get(pendingAnalysis.id)?.status, "pending");
    assert.equal(byId.get(pendingAnalysis.id)?.availableAt, nowIso);
    assert.equal(byId.get(runningAnalysis.id)?.status, "dead_letter");
    assert.equal(byId.get(runningAnalysis.id)?.attempts, 1);
    assert.equal(byId.get(expiredReply.id)?.status, "pending");
    assert.equal(byId.get(expiredReply.id)?.leaseExpiresAt, null);
    assert.equal(byId.get(oldDiscovery.id)?.status, "completed");
    assert.equal(byId.get(freshPending.id)?.status, "pending");
    assert.equal(byId.get(completed.id)?.status, "completed");

    const retryable = isRetryableAutomationJob(
      {
        type: "analysis",
        status: "pending",
        availableAt: oldIso,
        leaseExpiresAt: null,
        updatedAt: oldIso,
      },
      Date.parse(nowIso),
    );
    assert.equal(retryable, true);
    assert.equal(
      isRetryableAutomationJob(
        {
          type: "analysis",
          status: "pending",
          availableAt: nowIso,
          leaseExpiresAt: null,
          updatedAt: nowIso,
        },
        Date.parse(nowIso),
      ),
      false,
    );
    assert.equal(
      isRetryableAutomationJob(
        {
          type: "reply",
          status: "dead_letter",
          availableAt: oldIso,
          leaseExpiresAt: null,
          updatedAt: oldIso,
        },
        Date.parse(nowIso),
      ),
      true,
    );

    const displayJobs = [
      ...Array.from({ length: 20 }, (_, index) => ({
        id: `done-${index}`,
        type: "analysis" as const,
        status: "completed" as const,
        availableAt: nowIso,
        leaseExpiresAt: null,
        updatedAt: nowIso,
      })),
      {
        id: "dead-older",
        type: "reply" as const,
        status: "dead_letter" as const,
        availableAt: oldIso,
        leaseExpiresAt: null,
        updatedAt: "2029-12-31T01:00:00.000Z",
      },
      {
        id: "dead-newer",
        type: "reply" as const,
        status: "dead_letter" as const,
        availableAt: oldIso,
        leaseExpiresAt: null,
        updatedAt: "2029-12-31T02:00:00.000Z",
      },
      {
        id: "stuck-analysis",
        type: "analysis" as const,
        status: "running" as const,
        availableAt: oldIso,
        leaseExpiresAt: "2029-12-31T23:59:00.000Z",
        updatedAt: "2029-12-31T00:30:00.000Z",
      },
      {
        id: "dead-older",
        type: "reply" as const,
        status: "dead_letter" as const,
        availableAt: oldIso,
        leaseExpiresAt: null,
        updatedAt: "2029-12-31T01:00:00.000Z",
      },
    ];
    const visible = prioritizeAutomationJobsForDisplay(displayJobs, {
      nowMs: Date.parse(nowIso),
      limit: 12,
    });
    assert.deepEqual(
      visible.slice(0, 3).map((job) => job.id),
      ["dead-newer", "dead-older", "stuck-analysis"],
    );
    assert.equal(
      visible.filter((job) => job.id === "dead-older").length,
      1,
    );
    assert.equal(visible.length, 12);
    assert.ok(visible.slice(3).every((job) => job.status === "completed"));

    const manyRetryable = Array.from({ length: 14 }, (_, index) => ({
      id: `dead-${index}`,
      type: "reply" as const,
      status: "dead_letter" as const,
      availableAt: oldIso,
      leaseExpiresAt: null,
      updatedAt: oldIso,
    }));
    const visibleMany = prioritizeAutomationJobsForDisplay(
      [...manyRetryable, ...displayJobs.slice(0, 20)],
      { nowMs: Date.parse(nowIso), limit: 12 },
    );
    assert.equal(visibleMany.length, 14);
    assert.ok(visibleMany.every((job) => job.status === "dead_letter"));
  });

  it("immediately dead-letters a job when failAutomationJob is told the error is permanent", async () => {
    const store = new DemoStore();
    const userId = `job-permanent-user-${crypto.randomUUID()}`;
    const nowIso = "2030-01-01T00:00:00.000Z";
    const job = await store.enqueueAutomationJob({
      userId,
      type: "reply",
      dedupeKey: "reply:permanent",
      maxAttempts: 3,
      availableAt: nowIso,
    });
    await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: job.id,
      nowIso,
      leaseExpiresAt: "2030-01-01T00:02:00.000Z",
    });
    const failed = await store.failAutomationJob(userId, job.id, {
      error: "Invalid permalink",
      nowIso,
      deadLetter: true,
    });
    assert.equal(failed?.status, "dead_letter");
    assert.equal(failed?.attempts, 1);
  });
});

describe("reply outcome persistence", () => {
  it("derives lead metadata, sanitizes provider and notes, updates feedback, and clears on delete", async () => {
    const store = new DemoStore();
    const userId = `outcome-user-${crypto.randomUUID()}`;
    const otherUser = `outcome-other-${crypto.randomUUID()}`;
    const { reply, lead, analysis } = await seedLeadReply(store, userId, {
      modelProvider: "Bearer abcdefgh12345 unsafe provider",
    });
    await store.markReplySent(userId, reply.id, {
      content: "Halo, siap bantu.",
      sentAt: "2026-12-25T10:00:00.000Z",
      remoteReplyId: "remote-1",
      sendSource: "manual_automation",
    });

    const created = await store.upsertReplyOutcome({
      userId,
      replyId: reply.id,
      leadId: lead.id,
    });
    assert.equal(created.evaluation, "pending");
    assert.equal(created.sentAt, "2026-12-25T10:00:00.000Z");
    assert.equal(created.modelProvider.includes("abcdefgh12345"), false);
    assert.equal(created.modelProvider, "[redacted] unsafe provider");
    assert.equal(created.promptVersion, analysis.promptVersion);
    assert.equal(created.leadScore, 82);
    assert.equal(created.leadCategory, "Website Development Needed");

    const bad = await store.upsertReplyOutcome({
      userId,
      replyId: reply.id,
      leadId: lead.id,
      evaluation: "bad",
      rejectionReason: "too_generic",
      rejectionNotes:
        "Mentioned Bearer abcdefgh12345 and was too vague for the kue shop",
      modelProvider: "gsk_secretkey999",
    });
    assert.equal(bad.id, created.id);
    assert.equal(bad.evaluation, "bad");
    assert.equal(bad.rejectionReason, "too_generic");
    assert.equal(bad.rejectionNotes?.includes("abcdefgh12345"), false);
    assert.equal(bad.modelProvider.includes("gsk_secretkey999"), false);
    assert.equal(bad.promptVersion, "v9-test");
    assert.equal(bad.leadScore, 82);

    // Partial update keeps prior fields and sanitizes modelProvider on update.
    const stillBad = await store.upsertReplyOutcome({
      userId,
      replyId: reply.id,
      leadId: lead.id,
      modelProvider: "Bearer zzzzzzzz999999",
    });
    assert.equal(stillBad.evaluation, "bad");
    assert.equal(stillBad.rejectionReason, "too_generic");
    assert.equal(stillBad.modelProvider.includes("zzzzzzzz999999"), false);

    const good = await store.upsertReplyOutcome({
      userId,
      replyId: reply.id,
      leadId: lead.id,
      evaluation: "good",
    });
    assert.equal(good.id, created.id);
    assert.equal(good.evaluation, "good");
    assert.equal(good.rejectionReason, null);
    assert.equal(good.rejectionNotes, null);

    const reloaded = await new DemoStore().getReplyOutcome(userId, reply.id);
    assert.equal(reloaded?.evaluation, "good");
    assert.equal(await store.getReplyOutcome(otherUser, reply.id), null);
    assert.equal((await store.listReplyOutcomes(userId)).length, 1);
    assert.equal((await store.listReplyOutcomes(otherUser)).length, 0);

    // Other user's workspace stays untouched by deleteWorkspaceData.
    const otherSeed = await seedLeadReply(store, otherUser, {
      externalPostId: "123123123",
    });
    await store.upsertReplyOutcome({
      userId: otherUser,
      replyId: otherSeed.reply.id,
      leadId: otherSeed.lead.id,
      sentAt: "2026-12-25T10:00:00.000Z",
      evaluation: "good",
    });
    await store.recordAutomationEvent({
      userId,
      kind: "cleanup",
      message: "Will be deleted.",
    });
    await store.recordAutomationAlert({
      userId,
      alertKey: "cleanup",
      title: "Cleanup",
      message: "Will be deleted.",
    });
    await store.claimAutomationReply({
      userId,
      postId: "cleanup-post",
      leadId: "cleanup-lead",
      historyId: "cleanup-history",
      nowIso: nextIso(0),
      leaseExpiresAt: nextIso(60_000),
    });
    await store.enqueueAutomationJob({
      userId,
      type: "discovery",
      dedupeKey: "cleanup-job",
    });

    await store.deleteWorkspaceData(userId);
    assert.equal(await store.countAutomationEvents(userId), 0);
    assert.equal((await store.listAutomationAlerts(userId, { includeResolved: true })).length, 0);
    assert.equal(await store.getAutomationReplyClaim(userId, "cleanup-post"), null);
    assert.equal((await store.listAutomationJobs(userId)).length, 0);
    assert.equal((await store.listReplyOutcomes(userId)).length, 0);
    assert.equal(await store.countAutomationEvents(otherUser), 0);
    assert.equal((await store.listReplyOutcomes(otherUser)).length, 1);
  });
});

describe("migration and store contract parity", () => {
  const repoRoot = process.cwd();
  const migrationPath = path.join(
    repoRoot,
    "supabase",
    "migrations",
    "20261227000001_automation_reliability.sql",
  );
  const typesPath = path.join(repoRoot, "lib", "store", "types.ts");
  const supabaseStorePath = path.join(
    repoRoot,
    "lib",
    "store",
    "supabase-store.ts",
  );

  it("implements every DataStore method on both DemoStore and SupabaseStore", async () => {
    const typesSource = await fs.readFile(typesPath, "utf8");
    const methods = [
      ...typesSource.matchAll(/^  ([a-zA-Z][a-zA-Z0-9_]*)\(/gm),
    ].map((match) => match[1]);
    assert.ok(methods.length > 30);
    for (const expected of [
      "recordAutomationEvent",
      "listAutomationEvents",
      "countAutomationEvents",
      "recordAutomationAlert",
      "listAutomationAlerts",
      "resolveAutomationAlert",
      "claimAutomationReply",
      "completeAutomationReply",
      "releaseAutomationReply",
      "getAutomationReplyClaim",
      "enqueueAutomationJob",
      "claimAutomationJob",
      "completeAutomationJob",
      "failAutomationJob",
      "retryAutomationJob",
      "listAutomationJobs",
      "countAutomationJobs",
      "upsertReplyOutcome",
      "getReplyOutcome",
      "listReplyOutcomes",
    ]) {
      assert.ok(methods.includes(expected), `DataStore must declare ${expected}`);
    }
    const demoProto = DemoStore.prototype as unknown as Record<string, unknown>;
    const supabaseProto = SupabaseStore.prototype as unknown as Record<
      string,
      unknown
    >;
    for (const method of methods) {
      assert.equal(
        typeof demoProto[method],
        "function",
        `DemoStore missing ${method}`,
      );
      assert.equal(
        typeof supabaseProto[method],
        "function",
        `SupabaseStore missing ${method}`,
      );
    }
  });

  it("defines all new tables, indexes, RLS, triggers, and atomic RPCs in the migration", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");
    for (const table of [
      "automation_events",
      "automation_alerts",
      "automation_reply_claims",
      "automation_jobs",
      "reply_outcomes",
    ]) {
      assert.match(
        sql,
        new RegExp(`create table if not exists public\\.${table}`, "i"),
      );
      assert.match(
        sql,
        new RegExp(`alter table public\\.${table} enable row level security`, "i"),
      );
      assert.match(
        sql,
        new RegExp(`policy "${table}_own"`, "i"),
      );
    }
    assert.match(sql, /reply_suggestions_pending_idx[\s\S]*?where sent_at is null/i);
    assert.match(sql, /reply_suggestions_sent_source_idx[\s\S]*?where sent_at is not null/i);
    assert.match(sql, /unique \(user_id, alert_key\)/i);
    assert.match(sql, /unique \(user_id, dedupe_key\)/i);
    assert.match(sql, /unique \(user_id, reply_id\)/i);
    assert.match(sql, /primary key \(user_id, post_id\)/i);
    assert.match(sql, /revoke all on[\s\S]*?from anon/i);
    assert.match(sql, /grant select, insert, update, delete on[\s\S]*?to authenticated/i);
    assert.match(sql, /create or replace function public\.claim_automation_reply/i);
    assert.match(sql, /create or replace function public\.claim_automation_job/i);
    assert.match(sql, /pg_advisory_xact_lock/i);
    assert.match(sql, /for update/i);
    assert.match(sql, /for update skip locked/i);
    assert.match(sql, /lease_expires_at <= p_now/i);
    assert.match(sql, /existing\.status = 'sent'/i);
    assert.match(sql, /notify pgrst, 'reload schema'/i);
    assert.doesNotMatch(sql, /grant[\s\S]*?to anon/i);
  });

  it("matches Supabase RPC arguments and column mappings to the migration", async () => {
    const [sql, supabaseSource] = await Promise.all([
      fs.readFile(migrationPath, "utf8"),
      fs.readFile(supabaseStorePath, "utf8"),
    ]);

    const rpcCall = (name: string) => {
      const match = supabaseSource.match(
        new RegExp(
          `\\.rpc\\(\\s*"${name}",\\s*\\{([\\s\\S]*?)\\}\\s*,?\\s*\\)`,
        ),
      );
      assert.ok(match, `SupabaseStore should call rpc(${name})`);
      return [...match[1].matchAll(/(\w+):/g)].map((item) => item[1]).sort();
    };
    const sqlParams = (name: string) => {
      const match = sql.match(
        new RegExp(
          `create or replace function public\\.${name}\\(([\\s\\S]*?)\\)\\s*returns`,
          "i",
        ),
      );
      assert.ok(match, `migration should define ${name}`);
      return [...match[1].matchAll(/\b(p_[a-z_]+)\s+/g)]
        .map((item) => item[1])
        .sort();
    };

    assert.deepEqual(rpcCall("claim_automation_reply"), sqlParams("claim_automation_reply"));
    assert.deepEqual(rpcCall("claim_automation_job"), sqlParams("claim_automation_job"));

    for (const table of [
      "automation_events",
      "automation_alerts",
      "automation_reply_claims",
      "automation_jobs",
      "reply_outcomes",
    ]) {
      assert.ok(
        supabaseSource.includes(`from("${table}")`),
        `SupabaseStore should query ${table}`,
      );
    }
    const expectedColumns: Record<string, string[]> = {
      automation_events: ["user_id", "kind", "level", "message", "metadata", "created_at"],
      automation_alerts: [
        "user_id",
        "alert_key",
        "severity",
        "title",
        "message",
        "metadata",
        "first_seen_at",
        "last_seen_at",
        "resolved_at",
        "updated_at",
      ],
      automation_reply_claims: [
        "user_id",
        "post_id",
        "lead_id",
        "history_id",
        "status",
        "claimed_at",
        "lease_expires_at",
        "reply_id",
        "updated_at",
      ],
      automation_jobs: [
        "user_id",
        "type",
        "dedupe_key",
        "status",
        "attempts",
        "max_attempts",
        "available_at",
        "lease_expires_at",
        "last_error",
        "payload",
        "completed_at",
      ],
      reply_outcomes: [
        "user_id",
        "reply_id",
        "lead_id",
        "sent_at",
        "evaluation",
        "rejection_reason",
        "rejection_notes",
        "model_provider",
        "prompt_version",
        "lead_score",
        "lead_category",
      ],
    };
    for (const [table, columns] of Object.entries(expectedColumns)) {
      const tableSql = sql.slice(sql.indexOf(`public.${table}`));
      for (const column of columns) {
        assert.match(
          tableSql,
          new RegExp(`\\b${column}\\b`),
          `${table} migration missing column ${column}`,
        );
        assert.ok(
          supabaseSource.includes(column),
          `SupabaseStore mapping missing ${table}.${column}`,
        );
      }
    }
  });

  it("passes exact RPC names and payloads and maps RPC rows for SupabaseStore", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const replyRow = {
      user_id: "user-1",
      post_id: "post-1",
      lead_id: "lead-1",
      history_id: "history-1",
      status: "claimed",
      claimed_at: "2026-12-25T10:00:00.000Z",
      lease_expires_at: "2026-12-25T10:02:00.000Z",
      reply_id: null,
      updated_at: "2026-12-25T10:00:00.000Z",
    };
    const jobRow = {
      id: "job-1",
      user_id: "user-1",
      type: "reply",
      dedupe_key: "reply:history-1:post-1",
      status: "running",
      attempts: 1,
      max_attempts: 3,
      available_at: "2026-12-25T10:00:00.000Z",
      lease_expires_at: "2026-12-25T10:02:00.000Z",
      last_error: null,
      payload: { leadId: "lead-1" },
      created_at: "2026-12-25T09:59:00.000Z",
      updated_at: "2026-12-25T10:00:00.000Z",
      completed_at: null,
    };
    const fakeClient = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === "claim_automation_reply") {
          return { data: [replyRow], error: null };
        }
        if (name === "claim_automation_job") {
          return { data: [jobRow], error: null };
        }
        return { data: null, error: { message: "unexpected rpc" } };
      },
    };
    const store = new SupabaseStore(
      fakeClient as unknown as ConstructorParameters<typeof SupabaseStore>[0],
    );
    const replyInput: ClaimAutomationReplyInput = {
      userId: "user-1",
      postId: "post-1",
      leadId: "lead-1",
      historyId: "history-1",
      nowIso: "2026-12-25T10:00:00.000Z",
      leaseExpiresAt: "2026-12-25T10:02:00.000Z",
    };
    const claim = await store.claimAutomationReply(replyInput);
    assert.deepEqual(claim, {
      userId: "user-1",
      postId: "post-1",
      leadId: "lead-1",
      historyId: "history-1",
      status: "claimed",
      claimedAt: "2026-12-25T10:00:00.000Z",
      leaseExpiresAt: "2026-12-25T10:02:00.000Z",
      replyId: null,
      updatedAt: "2026-12-25T10:00:00.000Z",
    });
    assert.deepEqual(calls[0], {
      name: "claim_automation_reply",
      args: {
        p_user_id: "user-1",
        p_post_id: "post-1",
        p_lead_id: "lead-1",
        p_history_id: "history-1",
        p_now: "2026-12-25T10:00:00.000Z",
        p_lease_expires_at: "2026-12-25T10:02:00.000Z",
      },
    });

    const jobInput: ClaimAutomationJobInput = {
      userId: "user-1",
      types: ["reply"],
      jobId: "job-1",
      nowIso: "2026-12-25T10:00:00.000Z",
      leaseExpiresAt: "2026-12-25T10:02:00.000Z",
    };
    const job = await store.claimAutomationJob(jobInput);
    assert.deepEqual(job, {
      id: "job-1",
      userId: "user-1",
      type: "reply",
      dedupeKey: "reply:history-1:post-1",
      status: "running",
      attempts: 1,
      maxAttempts: 3,
      availableAt: "2026-12-25T10:00:00.000Z",
      leaseExpiresAt: "2026-12-25T10:02:00.000Z",
      lastError: null,
      payload: { leadId: "lead-1" },
      createdAt: "2026-12-25T09:59:00.000Z",
      updatedAt: "2026-12-25T10:00:00.000Z",
      completedAt: null,
    });
    assert.deepEqual(calls[1], {
      name: "claim_automation_job",
      args: {
        p_user_id: "user-1",
        p_types: ["reply"],
        p_now: "2026-12-25T10:00:00.000Z",
        p_lease_expires_at: "2026-12-25T10:02:00.000Z",
        p_job_id: "job-1",
      },
    });
  });

  it("covers pending reply retry lookups with links and sent-reply stores", async () => {
    const store = new DemoStore();
    const userId = `links-user-${crypto.randomUUID()}`;
    const otherUser = `links-other-${crypto.randomUUID()}`;
    const { post, lead, reply } = await seedLeadReply(store, userId, {
      externalPostId: "4455667788",
    });
    const history = await store.createSearchHistory({
      userId,
      dataSource: "threads",
      keyword: "website",
      parameters: { keywords: ["website"], schedule: true, analyze: true },
      status: "completed",
      resultCount: 1,
      errorMessage: null,
    });
    await store.setSearchHistoryResults(userId, history.id, [
      { postId: post.id, analysisStatus: "completed" },
    ]);
    const otherSeed = await seedLeadReply(store, otherUser, {
      externalPostId: "5544332211",
    });
    const otherHistory = await store.createSearchHistory({
      userId: otherUser,
      dataSource: "threads",
      keyword: "website",
      parameters: { keywords: ["website"], schedule: true, analyze: true },
      status: "completed",
      resultCount: 1,
      errorMessage: null,
    });
    await store.setSearchHistoryResults(otherUser, otherHistory.id, [
      { postId: otherSeed.post.id, analysisStatus: "completed" },
    ]);

    const links = await store.findSearchResultHistoryLinks(
      userId,
      [history.id, otherHistory.id],
      [post.id, otherSeed.post.id],
    );
    assert.deepEqual(links, [{ historyId: history.id, postId: post.id }]);
    assert.deepEqual(
      await store.findSearchResultHistoryLinks(userId, [], [post.id]),
      [],
    );
    assert.deepEqual(
      await store.findSearchResultHistoryLinks(userId, [history.id], []),
      [],
    );

    await store.markReplySent(userId, reply.id, {
      content: "Sent content",
      sentAt: "2026-12-25T11:00:00.000Z",
      remoteReplyId: "remote-2",
      sendSource: "manual_automation",
    });
    assert.equal(await store.countAutomationSentReplies(userId, "manual"), 1);
    assert.equal(await store.countAutomationSentReplies(userId, "hourly"), 0);
    assert.equal(
      await store.countAutomationSentRepliesSince(
        userId,
        "2026-12-25T10:30:00.000Z",
        "manual",
      ),
      1,
    );
    assert.equal(
      await store.countAutomationSentRepliesSince(
        userId,
        "2026-12-25T11:30:00.000Z",
        "manual",
      ),
      0,
    );
    const sent = await store.listAutomationSentReplies(userId, {
      trigger: "manual",
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].replyId, reply.id);
    assert.equal(sent[0].leadId, lead.id);
    assert.equal((await store.listAutomationSentReplies(otherUser)).length, 0);
  });
});
