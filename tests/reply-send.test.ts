import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { ApiError } from "@/lib/api";
import {
  extractThreadsMediaIdFromHtml,
  hasOwnThreadsReplyInConversation,
  publishThreadsReply,
  resolveThreadsReplyTargetId,
} from "@/lib/connectors/threads";
import { ConnectorError } from "@/lib/connectors/types";
import { encryptSecret } from "@/lib/crypto";
import type { DataSource } from "@/lib/domain";
import {
  getReplySendReadinessForUser,
  sendReplyForUser,
} from "@/lib/services/leads";
import { DemoStore } from "@/lib/store/demo-store";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-reply-send-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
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
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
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

function isConversationUrl(url: string): boolean {
  return /\/conversation(?:\?|$)/.test(url);
}

async function seedReply(
  userId: string,
  options: {
    source?: DataSource;
    externalPostId?: string;
    permalink?: string | null;
    withConnection?: boolean;
    tokenExpiresAt?: string | null;
  } = {},
) {
  const store = new DemoStore();
  const post = await store.upsertPost({
    userId,
    source: options.source ?? "ckelepel_threads",
    externalPostId: options.externalPostId ?? "9876543210",
    authorIdentifier: "owner",
    content: "Butuh jasa pembuatan website untuk toko kue.",
    permalink:
      options.permalink === undefined
        ? "https://www.threads.com/@owner/post/DhUIr2iFmP0"
        : options.permalink,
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
    score: 79,
    priority: "High",
    explanation: "The author asks for a website.",
    suggestedReply: "Halo, siap bantu buat website-nya.",
    modelProvider: "demo-heuristic",
    modelName: "heuristic",
    promptVersion: "v2.7",
  });
  const lead = await store.createLead(userId, post.id, analysis.id);
  const reply = await store.createReply({
    userId,
    leadId: lead.id,
    generatedContent:
      "Halo, siap bantu buat website-nya.\nhttps://alfikriportfolio.vercel.app/",
    modelProvider: "demo-heuristic",
  });
  if (options.withConnection !== false) {
    await store.saveConnection({
      userId,
      provider: "threads",
      providerUserId: "threads-user-1",
      username: "owner_threads",
      accessTokenEncrypted: encryptSecret("access-token-123", ENCRYPTION_KEY),
      tokenExpiresAt:
        options.tokenExpiresAt ?? "2027-01-01T00:00:00.000Z",
    });
  }
  return { store, post, analysis, lead, reply };
}

describe("Meta Threads reply publishing", () => {
  it("publishes the final edited text and records sent state", async () => {
    setMetaEnv();
    const { store, post, reply } = await seedReply("send-user-1", {
      source: "threads",
    });
    const readiness = await getReplySendReadinessForUser("send-user-1", post);
    assert.deepEqual(readiness, {
      ready: true,
      postSendable: true,
      reason: null,
    });

    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      if (isConversationUrl(url)) return jsonResponse({ data: [] });
      if (url.endsWith("/threads")) return jsonResponse({ id: "creation-1" });
      return jsonResponse({ id: "reply-999" });
    }) as typeof fetch;

    const finalText =
      "Halo, siap bantu buat website-nya.\nhttps://alfikriportfolio.vercel.app/";
    const sent = await sendReplyForUser(
      "send-user-1",
      reply.id,
      `  ${finalText}  `,
    );

    assert.equal(calls.length, 3);
    assert.match(
      calls[0].url,
      /^https:\/\/graph\.threads\.com\/v1\.0\/9876543210\/conversation\?/,
    );
    assert.equal(calls[0].init.method, "GET");
    assert.equal(
      (calls[0].init.headers as Record<string, string>).Authorization,
      "Bearer access-token-123",
    );
    assert.equal(
      calls[1].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads",
    );
    assert.equal(calls[1].init.method, "POST");
    assert.equal(
      (calls[1].init.headers as Record<string, string>).Authorization,
      "Bearer access-token-123",
    );
    const containerBody = new URLSearchParams(String(calls[1].init.body));
    assert.equal(containerBody.get("media_type"), "TEXT");
    assert.equal(containerBody.get("text"), finalText);
    assert.equal(containerBody.get("reply_to_id"), "9876543210");

    assert.equal(
      calls[2].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads_publish",
    );
    const publishBody = new URLSearchParams(String(calls[2].init.body));
    assert.equal(publishBody.get("creation_id"), "creation-1");

    assert.ok(sent.sentAt?.endsWith("Z"));
    assert.equal(sent.remoteReplyId, "reply-999");
    assert.equal(sent.generatedContent, finalText);
    const reloaded = await store.getReply("send-user-1", reply.id);
    assert.equal(reloaded?.sentAt, sent.sentAt);
    assert.equal(reloaded?.remoteReplyId, "reply-999");

    await assert.rejects(
      sendReplyForUser("send-user-1", reply.id, "Send again"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "REPLY_ALREADY_SENT" &&
        error.status === 409,
    );
    assert.equal(calls.length, 3);
  });

  it("resolves ckclepel web post IDs to Threads media IDs before publishing", async () => {
    setMetaEnv();
    const permalink = "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0";
    const { reply } = await seedReply("send-user-ckelepel", {
      externalPostId: "4058907362031199220",
      permalink,
    });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      if (url === permalink) {
        return new Response(
          '<html><script>{"code":"DhUIr2iFmP0","fbid":"17963897994015816"}</script></html>',
          { status: 200, headers: { "Content-Type": "text/html" } },
        );
      }
      if (isConversationUrl(url)) return jsonResponse({ data: [] });
      if (url.endsWith("/threads")) return jsonResponse({ id: "creation-ck" });
      return jsonResponse({ id: "reply-ck" });
    }) as typeof fetch;

    const sent = await sendReplyForUser("send-user-ckelepel", reply.id, "Halo");

    assert.equal(calls.length, 4);
    assert.equal(calls[0].url, permalink);
    assert.equal(calls[0].init.method, "GET");
    assert.equal(
      (calls[0].init.headers as Record<string, string>).Authorization,
      undefined,
    );
    assert.match(
      calls[1].url,
      /^https:\/\/graph\.threads\.com\/v1\.0\/17963897994015816\/conversation\?/,
    );
    assert.equal(
      calls[2].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads",
    );
    const containerBody = new URLSearchParams(String(calls[2].init.body));
    assert.equal(containerBody.get("reply_to_id"), "17963897994015816");
    assert.equal(
      calls[3].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads_publish",
    );
    assert.equal(sent.remoteReplyId, "reply-ck");
  });

  it("skips sending when the connected account already commented on the post", async () => {
    setMetaEnv();
    const { store, reply } = await seedReply("send-user-already-owned", {
      source: "threads",
    });
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      const url = String(input);
      calls.push(url);
      return jsonResponse({
        data: [
          { id: "comment-1", username: "someone_else" },
          { id: "comment-2", is_reply_owned_by_me: true },
        ],
      });
    }) as typeof fetch;

    await assert.rejects(
      sendReplyForUser("send-user-already-owned", reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "REPLY_ALREADY_COMMENTED" &&
        error.status === 409 &&
        /already commented/i.test(error.message),
    );
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/conversation\?/);
    const reloaded = await store.getReply(
      "send-user-already-owned",
      reply.id,
    );
    assert.equal(reloaded?.sentAt, null);
    assert.equal(reloaded?.remoteReplyId, null);
  });

  it("matches the connected username case-insensitively when the owned flag is absent", async () => {
    setMetaEnv();
    const { store, reply } = await seedReply("send-user-already-username", {
      source: "threads",
    });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({
        data: [
          { id: "comment-1", username: "@Owner_Threads", is_reply_owned_by_me: false },
        ],
      });
    }) as typeof fetch;

    await assert.rejects(
      sendReplyForUser("send-user-already-username", reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "REPLY_ALREADY_COMMENTED" &&
        error.status === 409,
    );
    assert.equal(calls, 1);
    const reloaded = await store.getReply("send-user-already-username", reply.id);
    assert.equal(reloaded?.sentAt, null);
  });

  it("pages through the conversation to detect an older own comment", async () => {
    const urls: string[] = [];
    const hasOwnReply = await hasOwnThreadsReplyInConversation({
      mediaId: "9876543210",
      accessToken: "token",
      username: "owner_threads",
      fetchImpl: (async (input) => {
        urls.push(String(input));
        if (urls.length === 1) {
          return jsonResponse({
            data: [{ id: "other-1", username: "someone_else" }],
            paging: { cursors: { after: "cursor-2" } },
          });
        }
        return jsonResponse({
          data: [{ id: "own-1", is_reply_owned_by_me: true }],
        });
      }) as typeof fetch,
    });
    assert.equal(hasOwnReply, true);
    assert.equal(urls.length, 2);
    assert.match(urls[1], /after=cursor-2/);
  });

  it("fails closed when comment history cannot be verified", async () => {
    setMetaEnv();
    const { store, reply } = await seedReply("send-user-unverified-history", {
      source: "threads",
    });
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      const url = String(input);
      calls.push(url);
      return jsonResponse(
        { error: { message: "Permission denied", code: 10 } },
        403,
      );
    }) as typeof fetch;

    await assert.rejects(
      sendReplyForUser("send-user-unverified-history", reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "not_authorized" &&
        /verify whether you already commented/i.test(error.message),
    );
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/conversation\?/);
    const reloaded = await store.getReply(
      "send-user-unverified-history",
      reply.id,
    );
    assert.equal(reloaded?.sentAt, null);
  });

  it("retries threads_publish while Meta is still preparing the container", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      if (calls.length === 1) return jsonResponse({ id: "creation-1" });
      if (calls.length === 2) {
        return jsonResponse(
          {
            error: {
              message: "The requested resource does not exist",
              code: 24,
              error_subcode: 4279009,
              type: "OAuthException",
            },
          },
          400,
        );
      }
      return jsonResponse({ id: "reply-1" });
    }) as typeof fetch;

    const result = await publishThreadsReply(
      {
        threadsUserId: "threads-user-1",
        accessToken: "token",
        text: "Halo",
        replyToId: "9876543210",
      },
      { retryDelaysMs: [0, 0] },
    );

    assert.equal(result.remoteReplyId, "reply-1");
    assert.equal(calls.length, 3);
    assert.equal(
      calls[0].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads",
    );
    assert.equal(
      calls[1].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads_publish",
    );
    assert.equal(calls[2].url, calls[1].url);
  });

  it("retries threads_publish when Meta returns resource-not-found without a subcode", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      if (calls.length === 1) return jsonResponse({ id: "creation-1" });
      if (calls.length === 2) {
        return jsonResponse(
          {
            error: {
              message: "The requested resource does not exist",
              code: 24,
              type: "OAuthException",
            },
          },
          400,
        );
      }
      return jsonResponse({ id: "reply-1" });
    }) as typeof fetch;

    const result = await publishThreadsReply(
      {
        threadsUserId: "threads-user-1",
        accessToken: "token",
        text: "Halo",
        replyToId: "9876543210",
      },
      { retryDelaysMs: [0, 0] },
    );

    assert.equal(result.remoteReplyId, "reply-1");
    assert.equal(calls.length, 3);
  });

  it("treats a resource-not-found reply target as permanently unavailable", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input) => {
      calls.push(String(input));
      return jsonResponse(
        {
          error: {
            message: "The requested resource does not exist",
            code: 24,
            type: "OAuthException",
          },
        },
        400,
      );
    }) as typeof fetch;

    await assert.rejects(
      publishThreadsReply({
        threadsUserId: "threads-user-1",
        accessToken: "token",
        text: "Halo",
        replyToId: "9876543210",
      }),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.permanent === true &&
        /no longer available to reply/i.test(error.message),
    );
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/threads$/);
  });

  it("fails clearly when the reply container never becomes publishable", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ id: "creation-1" });
      return jsonResponse(
        {
          error: {
            message: "The requested resource does not exist",
            code: 24,
            error_subcode: 4279009,
            type: "OAuthException",
          },
        },
        400,
      );
    }) as typeof fetch;

    await assert.rejects(
      publishThreadsReply(
        {
          threadsUserId: "threads-user-1",
          accessToken: "token",
          text: "Halo",
          replyToId: "9876543210",
        },
        { retryDelaysMs: [0, 0] },
      ),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "provider_error" &&
        /prepare this reply/i.test(error.message),
    );
    assert.equal(calls, 4);
  });

  it("rejects ckclepel posts without a resolvable permalink before calling Meta", async () => {
    setMetaEnv();
    const { post, reply } = await seedReply("send-user-no-permalink", {
      externalPostId: "4058907362031199220",
      permalink: null,
    });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ id: "unexpected" });
    }) as typeof fetch;

    const readiness = await getReplySendReadinessForUser(
      "send-user-no-permalink",
      post,
    );
    assert.equal(readiness.ready, false);
    assert.match(readiness.reason ?? "", /permalink/i);

    await assert.rejects(
      sendReplyForUser("send-user-no-permalink", reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "REPLY_NOT_SENDABLE" &&
        error.status === 422 &&
        /permalink/i.test(error.message),
    );
    assert.equal(calls, 0);
  });

  it("rejects demo and manual posts before calling Meta", async () => {
    setMetaEnv();
    const demo = await seedReply("send-user-demo", {
      source: "demo",
      externalPostId: "demo-001",
    });
    const manual = await seedReply("send-user-manual", {
      source: "manual",
      externalPostId: "manual-123",
    });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ id: "unexpected" });
    }) as typeof fetch;

    for (const [userId, reply] of [
      ["send-user-demo", demo.reply],
      ["send-user-manual", manual.reply],
    ] as const) {
      await assert.rejects(
        sendReplyForUser(userId, reply.id, "Halo"),
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "REPLY_NOT_SENDABLE" &&
          error.status === 422,
      );
    }
    assert.equal(calls, 0);

    const readiness = await getReplySendReadinessForUser(
      "send-user-demo",
      demo.post,
    );
    assert.equal(readiness.ready, false);
    assert.equal(readiness.postSendable, false);
    assert.match(readiness.reason ?? "", /demo data|manual import/i);
  });

  it("fails closed when the Meta API integration is disabled", async () => {
    const { post, reply } = await seedReply("send-user-disabled", {
      withConnection: false,
    });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ id: "unexpected" });
    }) as typeof fetch;

    await assert.rejects(
      sendReplyForUser("send-user-disabled", reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_configured",
    );
    assert.equal(calls, 0);

    const readiness = await getReplySendReadinessForUser(
      "send-user-disabled",
      post,
    );
    assert.equal(readiness.ready, false);
    assert.equal(readiness.postSendable, true);
    assert.match(readiness.reason ?? "", /unavailable/i);
  });

  it("requires a connected, unexpired Threads account", async () => {
    setMetaEnv();
    const missing = await seedReply("send-user-no-conn", {
      withConnection: false,
    });
    const expired = await seedReply("send-user-expired", {
      tokenExpiresAt: "2020-01-01T00:00:00.000Z",
    });
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ id: "unexpected" });
    }) as typeof fetch;

    await assert.rejects(
      sendReplyForUser("send-user-no-conn", missing.reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_connected",
    );
    await assert.rejects(
      sendReplyForUser("send-user-expired", expired.reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "token_expired",
    );
    assert.equal(calls, 0);

    const missingReadiness = await getReplySendReadinessForUser(
      "send-user-no-conn",
      missing.post,
    );
    assert.equal(missingReadiness.ready, false);
    assert.match(missingReadiness.reason ?? "", /Connect your Threads account/i);
    const expiredReadiness = await getReplySendReadinessForUser(
      "send-user-expired",
      expired.post,
    );
    assert.equal(expiredReadiness.ready, false);
    assert.match(expiredReadiness.reason ?? "", /expired/i);
  });

  it("maps publish permission errors to not_authorized without marking sent", async () => {
    setMetaEnv();
    const { store, reply } = await seedReply("send-user-403", {
      source: "threads",
    });
    globalThis.fetch = (async (input) => {
      const url = String(input);
      if (isConversationUrl(url)) return jsonResponse({ data: [] });
      return jsonResponse(
        { error: { message: "Permission denied", code: 10 } },
        403,
      );
    }) as typeof fetch;

    await assert.rejects(
      sendReplyForUser("send-user-403", reply.id, "Halo"),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "not_authorized" &&
        /publish replies/i.test(error.message) &&
        /Reconnect Threads/i.test(error.message),
    );
    const reloaded = await store.getReply("send-user-403", reply.id);
    assert.equal(reloaded?.sentAt, null);
    assert.equal(reloaded?.remoteReplyId, null);
  });

  it("rejects malformed Meta publish payloads safely", async () => {
    globalThis.fetch = (async () => jsonResponse({})) as typeof fetch;
    await assert.rejects(
      publishThreadsReply({
        threadsUserId: "threads-user-1",
        accessToken: "token",
        text: "Halo",
        replyToId: "9876543210",
      }),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "invalid_response",
    );

    for (const [status, code] of [
      [403, 10],
      [400, 200],
    ] as const) {
      globalThis.fetch = (async () =>
        jsonResponse(
          { error: { message: "Permission denied", code } },
          status,
        )) as typeof fetch;
      await assert.rejects(
        publishThreadsReply({
          threadsUserId: "threads-user-1",
          accessToken: "token",
          text: "Halo",
          replyToId: "9876543210",
        }),
        (error: unknown) =>
          error instanceof ConnectorError && error.code === "not_authorized",
      );
    }
  });
});

describe("Threads media ID resolution", () => {
  it("extracts the nearest fbid for the matching post code", () => {
    const html = [
      '<script>{"data":[',
      '{"code":"DecoyCode","fbid":"11111111111111111"},',
      '{"code":"TargetCode","pk":"4058907362031199220","fbid":"17963897994015816"},',
      '{"code":"OtherCode","fbid":"22222222222222222"}',
      "]}</script>",
    ].join("");
    assert.equal(
      extractThreadsMediaIdFromHtml(html, "TargetCode"),
      "17963897994015816",
    );
    assert.equal(extractThreadsMediaIdFromHtml(html, "MissingCode"), null);
  });

  it("extracts the media ID when video manifest data pushes it past 5k characters", () => {
    const longManifest = "x".repeat(12_000);
    const payload = {
      require: [
        [
          "ScheduledServerJS",
          "handle",
          null,
          [
            {
              media: {
                pk: "4060659711665746547",
                video_dash_manifest: longManifest,
                code: "DhaXH5Tk7Jz",
                caption: { text: "Izin bang bikin web untuk catat lemburan" },
                fbid: "18041191022906494",
              },
              related: {
                code: "DecoyCode",
                fbid: "11111111111111111",
              },
            },
          ],
        ],
      ],
    };
    const html = `<script type="application/json" data-sjs>${JSON.stringify(payload)}</script>`;
    assert.equal(
      extractThreadsMediaIdFromHtml(html, "DhaXH5Tk7Jz"),
      "18041191022906494",
    );
    assert.equal(
      extractThreadsMediaIdFromHtml(
        html.replace('"code":"DhaXH5Tk7Jz"', '"code":"OtherCode"'),
        "DhaXH5Tk7Jz",
      ),
      null,
    );
  });

  it("ignores media IDs from a different post object in embedded JSON", () => {
    const payload = {
      data: {
        media: [
          {
            code: "OtherCode",
            fbid: "22222222222222222",
          },
          {
            code: "TargetCode",
            manifest: "y".repeat(8_000),
            caption: { text: "Request" },
            fbid: "17963897994015816",
          },
        ],
      },
    };
    const html = `<script type="application/json">${JSON.stringify(payload)}</script>`;
    assert.equal(
      extractThreadsMediaIdFromHtml(html, "TargetCode"),
      "17963897994015816",
    );
  });

  it("passes API media IDs through and resolves ckclepel permalinks", async () => {
    assert.equal(
      await resolveThreadsReplyTargetId({
        source: "threads",
        externalPostId: "9876543210",
        permalink: null,
      }),
      "9876543210",
    );

    const calls: string[] = [];
    const mediaId = await resolveThreadsReplyTargetId(
      {
        source: "ckelepel_threads",
        externalPostId: "4058907362031199220",
        permalink: "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
      },
      {
        fetchImpl: (async (input) => {
          calls.push(String(input));
          return new Response(
            '<script>{"code":"DhUIr2iFmP0","fbid":"17963897994015816"}</script>',
            { status: 200 },
          );
        }) as typeof fetch,
        timeoutMs: 2000,
      },
    );
    assert.equal(mediaId, "17963897994015816");
    assert.deepEqual(calls, [
      "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
    ]);

    const homeCalls: string[] = [];
    const homeMediaId = await resolveThreadsReplyTargetId(
      {
        source: "threads_home_feed",
        externalPostId: "4058907362031199220",
        permalink: "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
      },
      {
        fetchImpl: (async (input) => {
          homeCalls.push(String(input));
          return new Response(
            '<script>{"code":"DhUIr2iFmP0","fbid":"17963897994015816"}</script>',
            { status: 200 },
          );
        }) as typeof fetch,
        timeoutMs: 2000,
      },
    );
    assert.equal(homeMediaId, "17963897994015816");
    assert.deepEqual(homeCalls, [
      "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
    ]);
  });

  it("rejects unsupported or invalid permalinks safely", async () => {
    for (const permalink of [
      null,
      "https://example.com/@owner/post/DhUIr2iFmP0",
      "https://www.threads.com/@owner",
    ]) {
      await assert.rejects(
        resolveThreadsReplyTargetId({
          source: "ckelepel_threads",
          externalPostId: "4058907362031199220",
          permalink,
        }),
        (error: unknown) =>
          error instanceof ConnectorError &&
          error.code === "provider_error" &&
          error.permanent === true &&
          /permalink/i.test(error.message),
      );
    }
  });

  it("retries missing media IDs with spaced attempts and browser-like headers", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const delays: number[] = [];
    const mediaId = await resolveThreadsReplyTargetId(
      {
        source: "ckelepel_threads",
        externalPostId: "4058907362031199220",
        permalink: "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
      },
      {
        timeoutMs: 5_000,
        retryDelayMs: 400,
        sleep: async (ms) => {
          delays.push(ms);
        },
        fetchImpl: (async (input, init) => {
          calls.push({ url: String(input), init: init ?? {} });
          if (calls.length === 1) {
            return new Response("<html>no media id yet</html>", {
              status: 200,
            });
          }
          return new Response(
            '<script>{"code":"DhUIr2iFmP0","fbid":"17963897994015816"}</script>',
            { status: 200 },
          );
        }) as typeof fetch,
      },
    );
    assert.equal(mediaId, "17963897994015816");
    assert.equal(calls.length, 2);
    assert.deepEqual(delays, [400]);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, undefined);
    assert.match(headers["User-Agent"] ?? "", /Mozilla\/5\.0/);
    assert.match(headers.Accept ?? "", /text\/html/);
    assert.equal(calls[0].init.redirect, "follow");
  });

  it("keeps transient network and provider errors retryable across attempts", async () => {
    let calls = 0;
    const delays: number[] = [];
    await assert.rejects(
      resolveThreadsReplyTargetId(
        {
          source: "ckelepel_threads",
          externalPostId: "4058907362031199220",
          permalink: "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
        },
        {
          timeoutMs: 5_000,
          retryDelayMs: 100,
          sleep: async (ms) => {
            delays.push(ms);
          },
          fetchImpl: (async () => {
            calls += 1;
            return new Response("upstream unavailable", { status: 503 });
          }) as typeof fetch,
        },
      ),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "provider_error" &&
        error.permanent === false,
    );
    assert.equal(calls, 3);
    assert.deepEqual(delays, [100, 200]);
  });

  it("marks a post without an exposed media ID permanent after attempts", async () => {
    let calls = 0;
    await assert.rejects(
      resolveThreadsReplyTargetId(
        {
          source: "ckelepel_threads",
          externalPostId: "4058907362031199220",
          permalink: "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
        },
        {
          timeoutMs: 5_000,
          retryDelayMs: 1,
          sleep: async () => {},
          fetchImpl: (async () => {
            calls += 1;
            return new Response("<html>no post here</html>", { status: 200 });
          }) as typeof fetch,
        },
      ),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.permanent === true &&
        /did not return a media ID/i.test(error.message),
    );
    assert.equal(calls, 3);
  });

  it("marks non-transient HTTP failures permanent without retrying", async () => {
    let calls = 0;
    await assert.rejects(
      resolveThreadsReplyTargetId(
        {
          source: "ckelepel_threads",
          externalPostId: "4058907362031199220",
          permalink: "https://www.threads.com/@needkingdom/post/DhUIr2iFmP0",
        },
        {
          timeoutMs: 5_000,
          sleep: async () => {
            throw new Error("should not sleep");
          },
          fetchImpl: (async () => {
            calls += 1;
            return new Response("not found", { status: 404 });
          }) as typeof fetch,
        },
      ),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "provider_error" &&
        error.permanent === true &&
        /HTTP 404/.test(error.message),
    );
    assert.equal(calls, 1);
  });
});

describe("Threads home-feed replies", () => {
  it("resolves the home-feed permalink and publishes the reply", async () => {
    setMetaEnv();
    const userId = "send-user-home-feed";
    const permalink = "https://www.threads.com/@owner/post/DhUIr2iFmP0";
    const { store, post, reply } = await seedReply(userId, {
      source: "threads_home_feed",
      externalPostId: "4058907362031199220",
      permalink,
    });
    const readiness = await getReplySendReadinessForUser(userId, post, {
      store,
    });
    assert.deepEqual(readiness, {
      ready: true,
      postSendable: true,
      reason: null,
    });

    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (input, init) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      if (url === permalink) {
        return new Response(
          '<html><script>{"code":"DhUIr2iFmP0","fbid":"17963897994015816"}</script></html>',
          { status: 200, headers: { "Content-Type": "text/html" } },
        );
      }
      if (isConversationUrl(url)) return jsonResponse({ data: [] });
      if (url.endsWith("/threads")) return jsonResponse({ id: "creation-home" });
      return jsonResponse({ id: "reply-home" });
    }) as typeof fetch;

    const sent = await sendReplyForUser(userId, reply.id, "Halo", { store });

    assert.equal(calls.length, 4);
    assert.equal(calls[0].url, permalink);
    assert.equal(calls[0].init.method, "GET");
    assert.equal(
      (calls[0].init.headers as Record<string, string>).Authorization,
      undefined,
    );
    assert.match(
      calls[1].url,
      /^https:\/\/graph\.threads\.com\/v1\.0\/17963897994015816\/conversation\?/,
    );
    assert.equal(
      calls[2].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads",
    );
    const containerBody = new URLSearchParams(String(calls[2].init.body));
    assert.equal(containerBody.get("reply_to_id"), "17963897994015816");
    assert.equal(
      calls[3].url,
      "https://graph.threads.com/v1.0/threads-user-1/threads_publish",
    );
    assert.equal(sent.remoteReplyId, "reply-home");
  });

  it("rejects home-feed posts without a resolvable permalink before calling Meta", async () => {
    setMetaEnv();
    const userId = "send-user-home-feed-no-permalink";
    const { store, post, reply } = await seedReply(userId, {
      source: "threads_home_feed",
      externalPostId: "4058907362031199220",
      permalink: null,
    });
    const readiness = await getReplySendReadinessForUser(userId, post, {
      store,
    });
    assert.equal(readiness.ready, false);
    assert.equal(readiness.postSendable, false);
    assert.match(readiness.reason ?? "", /permalink/i);

    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return jsonResponse({ id: "unexpected" });
    }) as typeof fetch;
    await assert.rejects(
      sendReplyForUser(userId, reply.id, "Halo", { store }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "REPLY_NOT_SENDABLE" &&
        error.status === 422 &&
        /permalink/i.test(error.message),
    );
    assert.equal(calls, 0);
    const reloaded = await store.getReply(userId, reply.id);
    assert.equal(reloaded?.sentAt, null);
    assert.equal(reloaded?.remoteReplyId, null);
  });
});
