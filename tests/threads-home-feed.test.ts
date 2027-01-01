import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { ApiError } from "@/lib/api";
import {
  ThreadsHomeFeedConnector,
  detectHomeFeedAuthOrChallenge,
  extractHomeFeedBootstrap,
  extractJsonBlobsFromHtml,
  normalizeHomeFeedHtml,
} from "@/lib/connectors/threads-home-feed";
import {
  AuthorizedDataConnector,
  ConnectorError,
  emptyConnectorStatus,
  type ConnectorCapabilities,
  type ConnectorPost,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "@/lib/connectors/types";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import type { SearchSource, User } from "@/lib/domain";
import {
  isThreadsHomeFeedOwner,
  isThreadsHomeFeedOwnerEmail,
} from "@/lib/owner";
import {
  getDataSourceForUser,
  listDataSourcesForUser,
} from "@/lib/services/data-sources";
import { runSearchSchedule } from "@/lib/services/scheduler";
import { runSearch } from "@/lib/services/search";
import {
  deleteThreadsHomeFeedCookieForUser,
  getThreadsHomeFeedCookieStatusForUser,
  loadThreadsHomeFeedCookieForSearch,
  saveThreadsHomeFeedCookieForUser,
} from "@/lib/services/threads-home-feed";
import { createDemoUser } from "@/lib/store/demo-auth";
import { DemoStore } from "@/lib/store/demo-store";
import {
  searchSchema,
  threadsHomeFeedCookieSchema,
} from "@/lib/validation";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-home-feed-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64");
const RAW_COOKIE = "sessionid=owner-secret-session; ds_user_id=42; csrftoken=csrf-token";
const ENV_KEYS = [
  "THREADS_COOKIE",
  "COOKIE",
  "THREADS_COOKIES",
] as const;
const originalFetch = globalThis.fetch;

let ownerUser: User;
let otherUser: User;
let store: DemoStore;

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  process.env.GROQ_API_KEY = " ";
  process.env.TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
  process.env.AI_ANALYSIS_CAP_PER_SEARCH = "25";
  process.env.AI_REQUESTS_PER_MIN = "120";
  process.env.AI_TOKEN_BUDGET_PER_MIN = "200000";
  process.env.AI_MIN_REQUEST_INTERVAL_MS = "0";
  process.env.AI_RETRY_BASE_DELAY_MS = "0";
  process.env.GROQ_FALLBACK_MODELS = "";
  delete process.env.AI_FALLBACK_HEURISTIC_ON_429;
  delete process.env.THREADS_META_API_ENABLED;
  delete process.env.THREADS_CKELEPEL_ENABLED;
  delete process.env.THREADS_CKELEPEL_AUTHORIZATION_STATUS;
  delete process.env.THREADS_CKELEPEL_REVIEW_REFERENCE;
  await fs.rm(tempDir, { recursive: true, force: true });
  ownerUser = await createDemoUser({
    email: "alfikriwork@gmail.com",
    fullName: "Owner",
    password: "owner-password-123",
  });
  otherUser = await createDemoUser({
    email: "someone@example.com",
    fullName: "Other",
    password: "other-password-123",
  });
  store = new DemoStore();
});

after(async () => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) delete process.env[key];
  delete process.env.TOKEN_ENCRYPTION_KEY;
  await fs.rm(tempDir, { recursive: true, force: true });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function feedPost(overrides: Record<string, unknown> = {}) {
  return {
    pk: "pk-home-1",
    code: "HomeCode1",
    user: { username: "buyer_one" },
    caption: { text: "Butuh jasa pembuatan website untuk toko kue." },
    taken_at: Math.floor(Date.parse("2026-12-25T09:00:00.000Z") / 1000),
    metrics: { like_count: 4, reply_count: 2 },
    ...overrides,
  };
}

function feedHtml(posts: unknown[]): string {
  return `<!doctype html><html><head><script type="application/json">${JSON.stringify(
    { data: { posts } },
  )}</script></head><body><div id="feed"></div></body></html>`;
}

function htmlResponse(html: string, status = 200): Response {
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html" },
  });
}

function connectorPost(
  externalPostId: string,
  publishedAt: string,
  content = "Butuh jasa pembuatan website untuk toko kue.",
): ConnectorPost {
  return {
    externalPostId,
    authorIdentifier: `author_${externalPostId}`,
    content,
    permalink: `https://www.threads.com/@author_${externalPostId}/post/${externalPostId}`,
    publishedAt,
    retrievedAt: "2026-12-25T09:30:00.000Z",
  };
}

class StubConnector extends AuthorizedDataConnector {
  readonly capabilities: ConnectorCapabilities;
  readonly calls: ConnectorSearchInput[] = [];

  constructor(
    readonly source: SearchSource,
    private readonly handler: (
      input: ConnectorSearchInput,
    ) => ConnectorSearchResult | Promise<ConnectorSearchResult>,
    options: { pagination?: boolean } = {},
  ) {
    super();
    this.capabilities = {
      multiKeyword: true,
      dateFilters: true,
      pagination: options.pagination ?? false,
      requiresAccount: true,
      isLive: true,
      testData: false,
    };
  }

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: `Stub ${this.source}`,
      kind: "authorized_api",
      state: "connected",
      available: true,
      message: "Stub connector",
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    this.calls.push(input);
    return this.handler(input);
  }
}

describe("Threads home-feed owner authorization", () => {
  it("recognizes only the normalized owner email", () => {
    assert.equal(
      isThreadsHomeFeedOwnerEmail("  ALFIKRIWORK@GMAIL.COM "),
      true,
    );
    assert.equal(isThreadsHomeFeedOwnerEmail("alfikriwork@gmail.com.evil"), false);
    assert.equal(isThreadsHomeFeedOwnerEmail("someone@example.com"), false);
    assert.equal(isThreadsHomeFeedOwnerEmail(null), false);
    assert.equal(
      isThreadsHomeFeedOwner({ email: "ALFIKRIWORK@Gmail.com" }),
      true,
    );
    assert.equal(isThreadsHomeFeedOwner(null), false);
  });

  it("validates pasted cookie payloads and rejects control characters", () => {
    assert.equal(
      threadsHomeFeedCookieSchema.safeParse({ cookie: RAW_COOKIE }).success,
      true,
    );
    assert.equal(
      threadsHomeFeedCookieSchema.safeParse({ cookie: "no-equals-sign" })
        .success,
      false,
    );
    assert.equal(
      threadsHomeFeedCookieSchema.safeParse({
        cookie: `${RAW_COOKIE}\nmalicious=1`,
      }).success,
      false,
    );
    assert.equal(
      threadsHomeFeedCookieSchema.safeParse({ cookie: RAW_COOKIE, extra: 1 })
        .success,
      false,
    );
  });
});

describe("Threads home-feed cookie storage", () => {
  it("encrypts the cookie per user, never returns it, and deletes it", async () => {
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
    const saved = await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: ` ${RAW_COOKIE} `,
      store,
    });
    assert.equal(saved.hasCookie, true);
    assert.ok(saved.updatedAt);
    assert.equal(JSON.stringify(saved).includes("sessionid"), false);
    assert.equal(JSON.stringify(saved).includes("owner-secret"), false);

    const status = await getThreadsHomeFeedCookieStatusForUser(
      ownerUser.id,
      store,
      ownerUser,
    );
    assert.equal(status.hasCookie, true);
    assert.equal(JSON.stringify(status).includes("sessionid"), false);

    const record = await store.getThreadsHomeFeedCookie(ownerUser.id);
    assert.ok(record);
    assert.notEqual(record.cookieEncrypted, RAW_COOKIE);
    assert.equal(record.cookieEncrypted.includes("owner-secret"), false);
    assert.equal(record.cookieEncrypted.includes("sessionid"), false);
    assert.equal(
      decryptSecret(record.cookieEncrypted, ENCRYPTION_KEY),
      RAW_COOKIE,
    );

    const loaded = await loadThreadsHomeFeedCookieForSearch({
      userId: ownerUser.id,
      store,
    });
    assert.equal(loaded.cookie, RAW_COOKIE);

    const deleted = await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
    assert.deepEqual(deleted, { hasCookie: false, updatedAt: null });
    assert.equal(await store.getThreadsHomeFeedCookie(ownerUser.id), null);
    await assert.rejects(
      loadThreadsHomeFeedCookieForSearch({ userId: ownerUser.id, store }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_connected",
    );
  });

  it("rejects non-owner cookie access even if a row exists", async () => {
    await assert.rejects(
      saveThreadsHomeFeedCookieForUser({
        userId: otherUser.id,
        user: otherUser,
        cookie: RAW_COOKIE,
        store,
      }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "SOURCE_NOT_AUTHORIZED" &&
        error.status === 403,
    );
    assert.equal(await store.getThreadsHomeFeedCookie(otherUser.id), null);

    await store.saveThreadsHomeFeedCookie({
      userId: otherUser.id,
      cookieEncrypted: "v1.fake.fake.fake",
    });
    await assert.rejects(
      getThreadsHomeFeedCookieStatusForUser(otherUser.id, store, otherUser),
      (error: unknown) =>
        error instanceof ApiError && error.code === "SOURCE_NOT_AUTHORIZED",
    );
    await assert.rejects(
      loadThreadsHomeFeedCookieForSearch({ userId: otherUser.id, store }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_authorized",
    );
    await store.deleteThreadsHomeFeedCookie(otherUser.id);
  });

  it("requires TOKEN_ENCRYPTION_KEY to save a cookie", async () => {
    const previous = process.env.TOKEN_ENCRYPTION_KEY;
    delete process.env.TOKEN_ENCRYPTION_KEY;
    try {
      await assert.rejects(
        saveThreadsHomeFeedCookieForUser({
          userId: ownerUser.id,
          user: ownerUser,
          cookie: RAW_COOKIE,
          store,
        }),
        (error: unknown) =>
          error instanceof ApiError &&
          error.code === "SOURCE_DISABLED" &&
          error.status === 503,
      );
    } finally {
      process.env.TOKEN_ENCRYPTION_KEY = previous;
    }
  });
});

describe("Threads home-feed source gating", () => {
  it("exposes one combined live Threads source and keeps home-feed cookie access owner-only", async () => {
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
    const ownerSources = await listDataSourcesForUser(ownerUser.id);
    assert.equal(
      ownerSources.some((item) => item.source === "threads_home_feed"),
      false,
    );
    const ownerStatus = ownerSources.find(
      (item) => item.source === "ckelepel_threads",
    );
    assert.ok(ownerStatus);
    assert.equal(ownerStatus.available, false);
    assert.match(ownerStatus.message, /cookie/i);

    const otherSources = await listDataSourcesForUser(otherUser.id);
    assert.equal(
      otherSources.some((item) => item.source === "threads_home_feed"),
      false,
    );
    const otherStatus = otherSources.find(
      (item) => item.source === "ckelepel_threads",
    );
    assert.ok(otherStatus);
    assert.equal(/session cookie/i.test(otherStatus.message), false);
    await assert.rejects(
      getDataSourceForUser(otherUser.id, "threads_home_feed"),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "SOURCE_NOT_AUTHORIZED" &&
        error.status === 403,
    );

    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const ready = await getDataSourceForUser(ownerUser.id, "ckelepel_threads");
    assert.equal(ready.available, true);
    assert.match(ready.message, /home feed/i);
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });
});

describe("Threads home-feed connector", () => {
  it("extracts multiple embedded JSON blobs without looping", () => {
    const html = [
      '<script>window.__A__ = {"a":1}; window.__B__ = {"b":2};</script>',
      '<script type="application/json">[{"c":3}]</script>',
    ].join("");
    assert.deepEqual(extractJsonBlobsFromHtml(html), [
      { a: 1 },
      { b: 2 },
      [{ c: 3 }],
    ]);
  });

  it("normalizes posts and reads bootstrap/auth markers", () => {
    const html = feedHtml([
      feedPost(),
      feedPost(),
      { pk: "pk-empty", code: "Empty", user: { username: "nobody" } },
    ]);
    const normalized = normalizeHomeFeedHtml(
      html,
      "2026-12-25T10:00:00.000Z",
    );
    assert.equal(normalized.posts.length, 1);
    const post = normalized.posts[0];
    assert.equal(post.externalPostId, "pk-home-1");
    assert.equal(post.authorIdentifier, "buyer_one");
    assert.equal(post.content, "Butuh jasa pembuatan website untuk toko kue.");
    assert.equal(
      post.permalink,
      "https://www.threads.com/@buyer_one/post/HomeCode1",
    );
    assert.equal(post.publishedAt, "2026-12-25T09:00:00.000Z");
    assert.equal(post.retrievedAt, "2026-12-25T10:00:00.000Z");
    assert.equal(post.engagement?.likes, 4);
    assert.equal(post.engagement?.replies, 2);

    const bootstrapHtml =
      '<script>"LSD",[],{"token":"lsd-token"}</script>' +
      '<script>"DTSGInitialData",[],{"token":"dtsg-token"}</script>';
    assert.deepEqual(extractHomeFeedBootstrap(bootstrapHtml), {
      lsd: "lsd-token",
      fbDtsg: "dtsg-token",
      jazoest: `2${Array.from("dtsg-token").reduce(
        (sum, char) => sum + char.charCodeAt(0),
        0,
      )}`,
    });
    assert.equal(detectHomeFeedAuthOrChallenge(html), false);
    assert.equal(
      detectHomeFeedAuthOrChallenge('<div id="loginAndSignupPage"></div>'),
      true,
    );
    assert.equal(
      detectHomeFeedAuthOrChallenge('"challenge_required":true'),
      true,
    );
  });

  it("requires explicit owner authorization and an explicit cookie", async () => {
    let calls = 0;
    const connector = new ThreadsHomeFeedConnector({
      fetchImpl: (async () => {
        calls += 1;
        return htmlResponse(feedHtml([feedPost()]));
      }) as typeof fetch,
    });
    const baseInput: ConnectorSearchInput = {
      keywords: ["website"],
      limit: 5,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
    };
    await assert.rejects(
      connector.search({ ...baseInput, ownerAuthorized: false }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_authorized",
    );

    for (const key of ENV_KEYS) process.env[key] = RAW_COOKIE;
    try {
      await assert.rejects(
        connector.search({ ...baseInput, cookie: undefined }),
        (error: unknown) =>
          error instanceof ConnectorError && error.code === "not_connected",
      );
    } finally {
      for (const key of ENV_KEYS) delete process.env[key];
    }
    assert.equal(calls, 0);
  });

  it("fetches the home page with the explicit cookie and filters results", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const connector = new ThreadsHomeFeedConnector({
      fetchImpl: (async (input, init) => {
        calls.push({ url: String(input), init: init ?? {} });
        return htmlResponse(
          feedHtml([
            feedPost(),
            feedPost({
              pk: "pk-home-2",
              code: "HomeCode2",
              caption: { text: "Need a website for my bakery." },
              taken_at: Math.floor(
                Date.parse("2026-12-24T08:00:00.000Z") / 1000,
              ),
            }),
          ]),
        );
      }) as typeof fetch,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
    });
    const result = await connector.search({
      keywords: ["website"],
      limit: 1,
      dateFrom: "2026-12-25",
      dateTo: "2026-12-25",
      language: "id",
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://www.threads.com/");
    assert.equal(calls[0].init.method, "GET");
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Cookie, RAW_COOKIE);
    assert.equal(result.posts.length, 1);
    assert.equal(result.posts[0].externalPostId, "pk-home-1");
    assert.equal(result.hasMore, false);
  });

  it("filters unrelated home-feed posts by query terms while keeping goal-only searches", async () => {
    const connector = new ThreadsHomeFeedConnector({
      fetchImpl: (async () =>
        htmlResponse(
          feedHtml([
            feedPost(),
            feedPost({
              pk: "pk-home-unrelated",
              code: "HomeCode2",
              caption: { text: "Mardi Gras season is basically here already." },
            }),
          ]),
        )) as typeof fetch,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
    });
    const filtered = await connector.search({
      keywords: ["website"],
      limit: 5,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
    });
    assert.deepEqual(
      filtered.posts.map((post) => post.externalPostId),
      ["pk-home-1"],
    );

    const goalOnly = await connector.search({
      keywords: [],
      limit: 5,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
    });
    assert.equal(goalOnly.posts.length, 2);
  });

  it("paginates the home-feed snapshot with bounded numeric offsets", async () => {
    const connector = new ThreadsHomeFeedConnector({
      fetchImpl: (async () =>
        htmlResponse(
          feedHtml([
            feedPost(),
            feedPost({
              pk: "pk-home-2",
              code: "HomeCode2",
              caption: { text: "Need a website for my bakery." },
              taken_at: Math.floor(
                Date.parse("2026-12-24T08:00:00.000Z") / 1000,
              ),
            }),
            feedPost({
              pk: "pk-home-3",
              code: "HomeCode3",
              caption: { text: "Butuh sistem stok untuk toko." },
              taken_at: Math.floor(
                Date.parse("2026-12-23T08:00:00.000Z") / 1000,
              ),
            }),
          ]),
        )) as typeof fetch,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
    });
    const baseInput: ConnectorSearchInput = {
      keywords: ["website", "sistem stok"],
      limit: 1,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
    };

    const first = await connector.search(baseInput);
    assert.deepEqual(
      first.posts.map((post) => post.externalPostId),
      ["pk-home-1"],
    );
    assert.equal(first.hasMore, true);
    assert.equal(first.nextCursor, "1");
    assert.equal(first.note, undefined);

    const second = await connector.search({ ...baseInput, cursor: "1" });
    assert.deepEqual(
      second.posts.map((post) => post.externalPostId),
      ["pk-home-2"],
    );
    assert.equal(second.hasMore, true);
    assert.equal(second.nextCursor, "2");
    assert.match(second.note ?? "", /current home-feed snapshot/i);

    const third = await connector.search({ ...baseInput, cursor: "2" });
    assert.deepEqual(
      third.posts.map((post) => post.externalPostId),
      ["pk-home-3"],
    );
    assert.equal(third.hasMore, false);
    assert.equal(third.nextCursor, undefined);
    assert.match(third.note ?? "", /current home-feed snapshot/i);

    for (const cursor of ["abc", "600"]) {
      await assert.rejects(
        connector.search({ ...baseInput, cursor }),
        (error: unknown) =>
          error instanceof ConnectorError && error.code === "invalid_request",
      );
    }
  });

  it("maps authentication, rate-limit, timeout, and provider failures safely", async () => {
    const baseInput: ConnectorSearchInput = {
      keywords: ["website"],
      limit: 5,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
    };
    const expected: Array<[() => Promise<Response>, ConnectorError["code"]]> = [
      [async () => htmlResponse("unauthorized", 401), "token_expired"],
      [async () => htmlResponse("forbidden", 403), "token_expired"],
      [async () => htmlResponse("too many", 429), "rate_limited"],
      [async () => htmlResponse("server error", 500), "provider_error"],
      [
        async () => htmlResponse('<div id="loginAndSignupPage"></div>'),
        "not_authorized",
      ],
      [
        async () => {
          const error = new Error("aborted");
          error.name = "TimeoutError";
          throw error;
        },
        "timeout",
      ],
    ];
    for (const [handler, code] of expected) {
      let calls = 0;
      const connector = new ThreadsHomeFeedConnector({
        fetchImpl: (async () => {
          calls += 1;
          return handler();
        }) as typeof fetch,
      });
      await assert.rejects(
        connector.search(baseInput),
        (error: unknown) =>
          error instanceof ConnectorError && error.code === code,
      );
      assert.equal(calls, 1);
      assert.equal(
        (await (async () => {
          try {
            await connector.search(baseInput);
            return "";
          } catch (error) {
            return error instanceof Error ? error.message : "";
          }
        })()).includes("owner-secret"),
        false,
      );
    }
  });

  it("reports malformed home-feed data without throwing", () => {
    const normalized = normalizeHomeFeedHtml(
      '<script type="application/json">{"data":{"rows":[{"pk":"x"}]}}</script>',
      "2026-12-25T10:00:00.000Z",
    );
    assert.equal(normalized.posts.length, 0);
    assert.ok(
      normalized.diagnostics.some((item) => item.code === "malformed_record"),
    );
  });
});

describe("Threads home-feed supplemental search", () => {
  it("runs public search and home feed together, merges origins, and dedupes", async () => {
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [
        connectorPost("shared-post", "2026-12-25T10:00:00.000Z"),
        connectorPost("public-only", "2026-12-25T09:30:00.000Z"),
      ],
      hasMore: false,
    }));
    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [
        connectorPost("shared-post", "2026-12-25T10:00:00.000Z"),
        connectorPost("home-only", "2026-12-25T09:00:00.000Z"),
      ],
      hasMore: true,
    }));
    const outcome = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
        dateFrom: "2026-12-01",
        dateTo: "2026-12-31",
      }),
      { store, connector: publicConnector, homeFeedConnector: homeConnector },
    );
    assert.equal(publicConnector.calls.length, 1);
    assert.equal(homeConnector.calls.length, 1);
    assert.equal(outcome.source, "ckelepel_threads");
    assert.equal(outcome.history.dataSource, "ckelepel_threads");
    assert.equal(publicConnector.calls[0].cookie, RAW_COOKIE);
    assert.equal(homeConnector.calls[0].cookie, RAW_COOKIE);
    assert.equal(homeConnector.calls[0].ownerAuthorized, true);
    assert.deepEqual(
      outcome.items.map((item) => [
        item.post.externalPostId,
        item.post.source,
      ]),
      [
        ["shared-post", "ckelepel_threads"],
        ["public-only", "ckelepel_threads"],
        ["home-only", "threads_home_feed"],
      ],
    );
    assert.match(outcome.note ?? "", /Merged 1 duplicate/);
    assert.ok(
      outcome.diagnostics.some((item) => item.code === "duplicate_record"),
    );
    assert.equal(outcome.items[2].post.source, "threads_home_feed");
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("paginates combined public and home results with independent cursors", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const publicPosts = [
      connectorPost("p1", "2026-12-25T10:00:00.000Z"),
      connectorPost("p2", "2026-12-25T09:40:00.000Z"),
      connectorPost("p3", "2026-12-25T09:20:00.000Z"),
      connectorPost("p4", "2026-12-25T09:00:00.000Z"),
      connectorPost("p5", "2026-12-25T08:50:00.000Z"),
    ];
    const homePosts = [
      connectorPost("h1", "2026-12-25T09:50:00.000Z"),
      connectorPost("h2", "2026-12-25T09:30:00.000Z"),
      connectorPost("h3", "2026-12-25T09:10:00.000Z"),
    ];
    const paged = (source: SearchSource, posts: ConnectorPost[]) =>
      new StubConnector(
        source,
        (input) => {
          const offset = input.cursor ? Number(input.cursor) : 0;
          const slice = posts.slice(offset, offset + input.limit);
          const next = offset + slice.length;
          const hasMore = next < posts.length;
          return {
            posts: slice,
            hasMore,
            ...(hasMore ? { nextCursor: String(next) } : {}),
          };
        },
        { pagination: true },
      );
    const publicConnector = paged("ckelepel_threads", publicPosts);
    const homeConnector = paged("threads_home_feed", homePosts);
    const base = {
      keywords: ["website"],
      source: "ckelepel_threads" as const,
      limit: 2,
      analyze: false,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
    };
    const options = {
      store,
      connector: publicConnector,
      homeFeedConnector: homeConnector,
    };

    const page1 = await runSearch(
      ownerUser.id,
      searchSchema.parse(base),
      options,
    );
    assert.deepEqual(
      page1.items.map((item) => item.post.externalPostId),
      ["p1", "h1"],
    );
    assert.equal(page1.hasMore, true);
    assert.ok(page1.nextCursor?.startsWith("ct1."));
    assert.equal(publicConnector.calls[0].cursor, undefined);
    assert.equal(homeConnector.calls[0].cursor, undefined);

    const page2 = await runSearch(
      ownerUser.id,
      searchSchema.parse({ ...base, cursor: page1.nextCursor }),
      options,
    );
    assert.deepEqual(
      page2.items.map((item) => item.post.externalPostId),
      ["p2", "h2"],
    );
    assert.equal(publicConnector.calls[1].cursor, "1");
    assert.equal(homeConnector.calls[1].cursor, "1");

    const page3 = await runSearch(
      ownerUser.id,
      searchSchema.parse({ ...base, cursor: page2.nextCursor }),
      options,
    );
    assert.deepEqual(
      page3.items.map((item) => item.post.externalPostId),
      ["p3", "h3"],
    );
    assert.equal(publicConnector.calls[2].cursor, "2");
    assert.equal(homeConnector.calls[2].cursor, "2");
    assert.equal(page3.hasMore, true);

    const page4 = await runSearch(
      ownerUser.id,
      searchSchema.parse({ ...base, cursor: page3.nextCursor }),
      options,
    );
    assert.deepEqual(
      page4.items.map((item) => item.post.externalPostId),
      ["p4", "p5"],
    );
    assert.equal(publicConnector.calls[3].cursor, "3");
    assert.equal(homeConnector.calls.length, 3);
    assert.equal(page4.hasMore, false);
    assert.equal(page4.nextCursor, null);

    await assert.rejects(
      runSearch(
        ownerUser.id,
        searchSchema.parse({ ...base, cursor: "ct1.not-valid!" }),
        options,
      ),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "invalid_request",
    );
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("dedupes home-feed posts against previously seen public sources", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    // Seed previously seen posts via search history results so they carry the
    // same seen marker as posts returned by real earlier searches.
    const seenPublic = await store.upsertPost({
      userId: ownerUser.id,
      source: "ckelepel_threads",
      externalPostId: "seen-public",
      authorIdentifier: "author",
      content: "Already seen public post",
      permalink: null,
      publishedAt: "2026-12-24T09:00:00.000Z",
      retrievedAt: "2026-12-24T09:30:00.000Z",
    });
    const seenMeta = await store.upsertPost({
      userId: ownerUser.id,
      source: "threads",
      externalPostId: "seen-meta",
      authorIdentifier: "author",
      content: "Already seen Meta post",
      permalink: null,
      publishedAt: "2026-12-24T09:00:00.000Z",
      retrievedAt: "2026-12-24T09:30:00.000Z",
    });
    const priorHistory = await store.createSearchHistory({
      userId: ownerUser.id,
      dataSource: "ckelepel_threads",
      keyword: "prior",
      parameters: { keywords: ["prior"], limit: 2, analyze: false },
      status: "completed",
      resultCount: 2,
      errorMessage: null,
    });
    await store.setSearchHistoryResults(ownerUser.id, priorHistory.id, [
      { postId: seenPublic.id, analysisStatus: "skipped" },
      { postId: seenMeta.id, analysisStatus: "skipped" },
    ]);
    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [
        connectorPost("seen-public", "2026-12-25T10:00:00.000Z"),
        connectorPost("seen-meta", "2026-12-25T09:50:00.000Z"),
        connectorPost("fresh-home", "2026-12-25T09:40:00.000Z"),
      ],
      hasMore: false,
    }));
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [],
      hasMore: false,
    }));
    const outcome = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
        dateFrom: "2026-12-01",
        dateTo: "2026-12-31",
      }),
      { store, connector: publicConnector, homeFeedConnector: homeConnector },
    );
    assert.deepEqual(
      outcome.items.map((item) => item.post.externalPostId),
      ["fresh-home"],
    );
    assert.match(outcome.note ?? "", /previously seen/i);
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("keeps public search results when the home feed fails, and fails over when only home feed returns", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("public-failover-only", "2026-12-25T10:00:00.000Z")],
      hasMore: false,
    }));
    const failingHome = new StubConnector("threads_home_feed", () => {
      throw new ConnectorError(
        "not_authorized",
        "Threads challenged the home-feed request.",
      );
    });
    const publicOutcome = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
      }),
      {
        store,
        connector: publicConnector,
        homeFeedConnector: failingHome,
      },
    );
    assert.deepEqual(
      publicOutcome.items.map((item) => [
        item.post.externalPostId,
        item.post.source,
      ]),
      [["public-failover-only", "ckelepel_threads"]],
    );
    assert.match(publicOutcome.note ?? "", /Home-feed posts were skipped/);

    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [connectorPost("home-failover-only", "2026-12-25T10:00:00.000Z")],
      hasMore: false,
    }));
    const failingPublic = new StubConnector("ckelepel_threads", () => {
      throw new ConnectorError("rate_limited", "Public search rate limited.");
    });
    const homeOutcome = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
      }),
      {
        store,
        connector: failingPublic,
        homeFeedConnector: homeConnector,
      },
    );
    assert.deepEqual(
      homeOutcome.items.map((item) => [
        item.post.externalPostId,
        item.post.source,
      ]),
      [["home-failover-only", "threads_home_feed"]],
    );
    assert.match(homeOutcome.note ?? "", /Public Threads search was unavailable/);
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("runs public-only with a note without an owner cookie and fails when both sources fail", async () => {
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
    let calls = 0;
    const homeConnector = new StubConnector("threads_home_feed", () => {
      calls += 1;
      return { posts: [], hasMore: false };
    });
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("public-no-cookie", "2026-12-25T10:00:00.000Z")],
      hasMore: false,
    }));
    const publicOnly = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
      }),
      {
        store,
        connector: publicConnector,
        homeFeedConnector: homeConnector,
      },
    );
    assert.equal(calls, 0);
    assert.equal(publicConnector.calls.length, 1);
    assert.deepEqual(
      publicOnly.items.map((item) => [
        item.post.externalPostId,
        item.post.source,
      ]),
      [["public-no-cookie", "ckelepel_threads"]],
    );
    assert.match(publicOnly.note ?? "", /session cookie/i);

    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const failingPublic = new StubConnector("ckelepel_threads", () => {
      throw new ConnectorError("rate_limited", "Public rate limited");
    });
    const failingHome = new StubConnector("threads_home_feed", () => {
      throw new ConnectorError("rate_limited", "Home feed rate limited");
    });
    await assert.rejects(
      runSearch(
        ownerUser.id,
        searchSchema.parse({
          keywords: ["website"],
          source: "threads_home_feed",
          limit: 5,
          analyze: false,
        }),
        {
          store,
          connector: failingPublic,
          homeFeedConnector: failingHome,
        },
      ),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "rate_limited",
    );
    const histories = await store.listSearchHistory(ownerUser.id, 5, 0);
    assert.equal(histories[0].dataSource, "ckelepel_threads");
    assert.equal(histories[0].status, "rate_limited");
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("never uses the home feed for a non-owner even if a cookie row exists", async () => {
    await store.saveThreadsHomeFeedCookie({
      userId: otherUser.id,
      cookieEncrypted: "v1.fake.fake.fake",
    });
    let calls = 0;
    const homeConnector = new StubConnector("threads_home_feed", () => {
      calls += 1;
      return { posts: [], hasMore: false };
    });
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("other-public", "2026-12-25T10:00:00.000Z")],
      hasMore: false,
    }));
    const outcome = await runSearch(
      otherUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "threads_home_feed",
        limit: 5,
        analyze: false,
      }),
      {
        store,
        connector: publicConnector,
        homeFeedConnector: homeConnector,
      },
    );
    assert.equal(calls, 0);
    assert.equal(publicConnector.calls.length, 1);
    assert.equal(publicConnector.calls[0].cookie, undefined);
    assert.equal(outcome.source, "ckelepel_threads");
    assert.deepEqual(
      outcome.items.map((item) => [
        item.post.externalPostId,
        item.post.source,
      ]),
      [["other-public", "ckelepel_threads"]],
    );
    assert.equal(/session cookie/i.test(outcome.note ?? ""), false);
    await store.deleteThreadsHomeFeedCookie(otherUser.id);
  });

  it("lets an owner scheduled home-feed run combine both sources", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    await store.saveSearchSchedule({
      userId: ownerUser.id,
      enabled: true,
      goal: "",
      keywords: ["website"],
      source: "threads_home_feed",
      language: "all",
      limit: 2,
      autoReply: false,
      maxRepliesPerRun: 1,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunError: null,
      lastFetchedCount: 0,
      lastRepliedCount: 0,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    });
    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [connectorPost("home-scheduled", "2026-12-25T09:30:00.000Z")],
      hasMore: false,
    }));
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("public-scheduled", "2026-12-25T09:00:00.000Z")],
      hasMore: false,
    }));
    const communityConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [],
      hasMore: false,
    }));
    const schedule = await store.getSearchSchedule(ownerUser.id);
    assert.ok(schedule);
    const result = await runSearchSchedule(schedule, {
      store,
      connector: publicConnector,
      homeFeedConnector: homeConnector,
      communityConnector,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });
    assert.equal(result.status, "success", result.errorMessage);
    assert.equal(result.fetchedCount, 2);
    assert.equal(homeConnector.calls.length, 1);
    assert.equal(publicConnector.calls.length, 1);
    assert.equal(homeConnector.calls[0].cookie, RAW_COOKIE);
    assert.equal(publicConnector.calls[0].cookie, RAW_COOKIE);
    const histories = await store.listSearchHistory(ownerUser.id, 5, 0);
    assert.equal(histories[0].dataSource, "ckelepel_threads");
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("runs a legacy non-owner home-feed schedule as public search only", async () => {
    await store.saveSearchSchedule({
      userId: otherUser.id,
      enabled: true,
      goal: "",
      keywords: ["website"],
      source: "threads_home_feed",
      language: "all",
      limit: 1,
      autoReply: false,
      maxRepliesPerRun: 1,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunError: null,
      lastFetchedCount: 0,
      lastRepliedCount: 0,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    });
    let homeCalls = 0;
    const homeConnector = new StubConnector("threads_home_feed", () => {
      homeCalls += 1;
      return { posts: [], hasMore: false };
    });
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("other-scheduled", "2026-12-25T09:00:00.000Z")],
      hasMore: false,
    }));
    const schedule = await store.getSearchSchedule(otherUser.id);
    assert.ok(schedule);
    const result = await runSearchSchedule(schedule, {
      store,
      connector: publicConnector,
      homeFeedConnector: homeConnector,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });
    assert.equal(result.status, "success", result.errorMessage);
    assert.equal(homeCalls, 0);
    assert.equal(publicConnector.calls.length, 1);
    assert.equal(publicConnector.calls[0].cookie, undefined);
    const histories = await store.listSearchHistory(otherUser.id, 5, 0);
    assert.equal(histories[0].dataSource, "ckelepel_threads");
    await store.saveSearchSchedule({ ...schedule, enabled: false });
  });

  it("auto-sends to a qualifying owner home-feed lead after resolving its permalink", async () => {
    const previousMetaEnv = {
      enabled: process.env.THREADS_META_API_ENABLED,
      appId: process.env.THREADS_APP_ID,
      appSecret: process.env.THREADS_APP_SECRET,
      groqKey: process.env.GROQ_API_KEY,
    };
    process.env.THREADS_META_API_ENABLED = "true";
    process.env.THREADS_APP_ID = "app-id";
    process.env.THREADS_APP_SECRET = "app-secret";
    process.env.GROQ_API_KEY = "test-key";
    try {
      await saveThreadsHomeFeedCookieForUser({
        userId: ownerUser.id,
        user: ownerUser,
        cookie: RAW_COOKIE,
        store,
      });
      await store.saveConnection({
        userId: ownerUser.id,
        provider: "threads",
        providerUserId: "threads-owner-1",
        username: "owner_threads",
        accessTokenEncrypted: encryptSecret(
          "owner-access-token",
          ENCRYPTION_KEY,
        ),
        tokenExpiresAt: "2101-01-01T00:00:00.000Z",
      });
      await store.saveSearchSchedule({
        userId: ownerUser.id,
        enabled: true,
        goal: "",
        keywords: ["website"],
        source: "threads_home_feed",
        language: "all",
        limit: 1,
        autoReply: true,
        maxRepliesPerRun: 2,
        lastRunAt: null,
        lastRunStatus: null,
        lastRunError: null,
        lastFetchedCount: 0,
        lastRepliedCount: 0,
        createdAt: "2099-12-25T00:00:00.000Z",
        updatedAt: "2099-12-25T00:00:00.000Z",
      });
      const homeConnector = new StubConnector("threads_home_feed", () => ({
        posts: [
          connectorPost(
            "home-autosend",
            "2099-12-25T09:30:00.000Z",
            "Butuh jasa pembuatan website untuk toko kue saya. Budget 5 juta, deadline minggu depan. Rekomendasi ada?",
          ),
        ],
        hasMore: false,
      }));
      const publicConnector = new StubConnector("ckelepel_threads", () => ({
        posts: [],
        hasMore: false,
      }));
      const calls: string[] = [];
      globalThis.fetch = (async (input, init) => {
        const url = String(input);
        if (url.startsWith("https://api.groq.com/")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            messages?: Array<{ content?: string }>;
          };
          const system = String(body.messages?.[0]?.content ?? "");
          if (/one Threads reply draft/i.test(system)) {
            return new Response(
              JSON.stringify({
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
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      is_relevant: true,
                      category: "Website Development Needed",
                      post_intent: "needs_service",
                      topics: ["website"],
                      intent: "Needs a business website",
                      business_context: "A local bakery",
                      requirements: ["Menu page"],
                      intent_score: 85,
                      relevance_score: 85,
                      specificity_score: 80,
                      opportunity_score: 80,
                      explanation: "The author asks for a business website.",
                      suggested_reply: "Halo, siap bantu buat website-nya.",
                      goal_match: true,
                      goal_match_reason: "The author needs a business website.",
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        calls.push(url);
        if (url.includes("/@author_home-autosend/post/home-autosend")) {
          return new Response(
            '<script>{"code":"home-autosend","fbid":"17963897994015999"}</script>',
            { status: 200, headers: { "Content-Type": "text/html" } },
          );
        }
        if (url.includes("/conversation?")) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/threads")) {
          return new Response(JSON.stringify({ id: "creation-home" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/threads_publish")) {
          return new Response(JSON.stringify({ id: "reply-home" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ id: "unexpected" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const communityConnector = new StubConnector("ckelepel_threads", () => ({
        posts: [],
        hasMore: false,
      }));
      const schedule = await store.getSearchSchedule(ownerUser.id);
      assert.ok(schedule);
      const result = await runSearchSchedule(schedule, {
        store,
        connector: publicConnector,
        homeFeedConnector: homeConnector,
        communityConnector,
        now: () => new Date("2099-12-25T10:00:00.000Z"),
        budgetMs: 30_000,
      });
      assert.equal(result.repliedCount, 1);
      assert.equal(
        calls[0],
        "https://www.threads.com/@author_home-autosend/post/home-autosend",
      );
      assert.match(
        calls[1],
        /^https:\/\/graph\.threads\.com\/v1\.0\/17963897994015999\/conversation\?/,
      );
      assert.equal(
        calls[2],
        "https://graph.threads.com/v1.0/threads-owner-1/threads",
      );
      assert.equal(
        calls[3],
        "https://graph.threads.com/v1.0/threads-owner-1/threads_publish",
      );
      const leads = await store.listLeads(ownerUser.id);
      const homeLead = leads.find(
        (lead) => lead.post.source === "threads_home_feed",
      );
      assert.ok(homeLead);
      assert.equal(homeLead.status, "Contacted");
      const detail = await store.getLeadDetail(ownerUser.id, homeLead.id);
      assert.ok(detail);
      const sent = detail.replies.filter((reply) => Boolean(reply.sentAt));
      assert.equal(sent.length, 1);
      assert.equal(sent[0].sendSource, "hourly_automation");
      assert.equal(sent[0].remoteReplyId, "reply-home");
      await store.saveSearchSchedule({ ...schedule, enabled: false });
      await deleteThreadsHomeFeedCookieForUser({
        userId: ownerUser.id,
        store,
      });
    } finally {
      if (previousMetaEnv.enabled === undefined) {
        delete process.env.THREADS_META_API_ENABLED;
      } else {
        process.env.THREADS_META_API_ENABLED = previousMetaEnv.enabled;
      }
      if (previousMetaEnv.appId === undefined) {
        delete process.env.THREADS_APP_ID;
      } else {
        process.env.THREADS_APP_ID = previousMetaEnv.appId;
      }
      if (previousMetaEnv.appSecret === undefined) {
        delete process.env.THREADS_APP_SECRET;
      } else {
        process.env.THREADS_APP_SECRET = previousMetaEnv.appSecret;
      }
      if (previousMetaEnv.groqKey === undefined) {
        delete process.env.GROQ_API_KEY;
      } else {
        process.env.GROQ_API_KEY = previousMetaEnv.groqKey;
      }
    }
  });
});
