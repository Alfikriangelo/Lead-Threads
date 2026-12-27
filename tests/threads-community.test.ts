import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import {
  buildThreadsCommunitySearchUrl,
  normalizeCommunitySearchHtml,
  ThreadsCommunityConnector,
} from "@/lib/connectors/threads-community";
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
import {
  THREADS_COMMUNITIES,
  type SearchSource,
  type ThreadsCommunityId,
  type User,
} from "@/lib/domain";
import { runSearchSchedule } from "@/lib/services/scheduler";
import { runSearch } from "@/lib/services/search";
import {
  deleteThreadsHomeFeedCookieForUser,
  saveThreadsHomeFeedCookieForUser,
} from "@/lib/services/threads-home-feed";
import { createDemoUser } from "@/lib/store/demo-auth";
import { DemoStore } from "@/lib/store/demo-store";
import { searchSchema } from "@/lib/validation";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-community-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const ENCRYPTION_KEY = Buffer.alloc(32, 17).toString("base64");
const RAW_COOKIE =
  "sessionid=community-owner-secret; ds_user_id=42; csrftoken=csrf-token";
const AI_COMMUNITY = THREADS_COMMUNITIES[0];
const TECH_COMMUNITY = THREADS_COMMUNITIES[1];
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
  delete process.env.TOKEN_ENCRYPTION_KEY;
  await fs.rm(tempDir, { recursive: true, force: true });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function takenAt(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

function communityRow(overrides: Record<string, unknown> = {}) {
  return {
    pk: "pk-community-1",
    code: "CommunityCode1",
    user: { username: "buyer_community" },
    caption: {
      text: "Butuh jasa pembuatan website untuk toko kue.",
      pk: "caption-metadata-pk",
      id: "caption-metadata-id",
    },
    taken_at: takenAt("2026-12-25T09:00:00.000Z"),
    like_count: 4,
    ...overrides,
  };
}

function communityHtml(
  posts: unknown[],
  pageInfo: Record<string, unknown> | null = {
    has_next_page: true,
    end_cursor: "cursor-page-1",
    has_previous_page: false,
    start_cursor: null,
  },
): string {
  const searchResults: Record<string, unknown> = {
    edges: posts.map((post) => ({
      node: {
        thread: {
          thread_items: [{ post }],
        },
      },
    })),
  };
  if (pageInfo) searchResults.page_info = pageInfo;
  const payload = {
    require: [
      [
        null,
        null,
        [
          null,
          [
            null,
            [
              {
                __bbox: {
                  result: {
                    data: {
                      searchResults,
                    },
                  },
                },
              },
            ],
          ],
        ],
      ],
    ],
    extraMetadata: {
      pk: "nested-metadata-pk",
      caption: { text: "Not a real post" },
    },
  };
  return `<!doctype html><html><body><script type="application/json">${JSON.stringify(
    payload,
  )}</script></body></html>`;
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
  overrides: Partial<ConnectorPost> = {},
): ConnectorPost {
  return {
    externalPostId,
    authorIdentifier: `author_${externalPostId}`,
    content: "Butuh jasa pembuatan website untuk toko kue.",
    permalink: `https://www.threads.com/@author_${externalPostId}/post/${externalPostId}`,
    publishedAt,
    retrievedAt: "2026-12-25T09:30:00.000Z",
    ...overrides,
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

function pagedStub(
  source: SearchSource,
  posts: ConnectorPost[],
  communityId?: ThreadsCommunityId,
) {
  return new StubConnector(
    source,
    (input) => {
      const offset = input.cursor ? Number(input.cursor) : 0;
      const slice = posts.slice(offset, offset + input.limit).map((post) => ({
        ...post,
        ...(communityId ? { communityId } : {}),
      }));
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
}

describe("Threads Community connector", () => {
  it("builds allowlisted community search URLs", () => {
    const url = new URL(
      buildThreadsCommunitySearchUrl(AI_COMMUNITY.id, "website builder"),
    );
    assert.equal(url.origin + url.pathname, "https://www.threads.com/search");
    assert.equal(url.searchParams.get("q"), "website builder");
    assert.equal(url.searchParams.get("serp_type"), "default");
    assert.equal(url.searchParams.get("community_tag_id"), AI_COMMUNITY.id);
    assert.equal(url.searchParams.get("community_tag_name"), AI_COMMUNITY.name);
  });

  it("parses only thread_items posts and attaches the selected community", () => {
    const html = communityHtml([
      communityRow(),
      communityRow({
        pk: "pk-community-2",
        code: "CommunityCode2",
        caption: {
          text: "Need a website for my bakery.",
          pk: "caption-metadata-2",
        },
        taken_at: takenAt("2026-12-25T08:00:00.000Z"),
      }),
    ]);
    const result = normalizeCommunitySearchHtml(
      html,
      "2026-12-25T10:00:00.000Z",
      TECH_COMMUNITY.id,
    );
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["pk-community-1", "pk-community-2"],
    );
    assert.equal(result.posts.length, 2);
    assert.equal(result.posts[0].content, "Butuh jasa pembuatan website untuk toko kue.");
    assert.equal(result.posts[0].communityId, TECH_COMMUNITY.id);
    assert.equal(result.posts[1].communityId, TECH_COMMUNITY.id);
    assert.deepEqual(result.pageInfo, {
      hasNextPage: true,
      endCursor: "cursor-page-1",
    });
    assert.equal(result.diagnostics.length, 0);

    const malformed = normalizeCommunitySearchHtml(
      "<html><body>no data</body></html>",
      "2026-12-25T10:00:00.000Z",
      AI_COMMUNITY.id,
    );
    assert.equal(malformed.posts.length, 0);
    assert.ok(
      malformed.diagnostics.some((item) => item.code === "malformed_record"),
    );
  });

  it("fetches each selected community with the explicit cookie and paginates", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const html = communityHtml([
      communityRow(),
      communityRow({
        pk: "pk-community-2",
        code: "CommunityCode2",
        taken_at: takenAt("2026-12-25T08:30:00.000Z"),
      }),
      communityRow({
        pk: "pk-community-3",
        code: "CommunityCode3",
        taken_at: takenAt("2026-12-20T08:30:00.000Z"),
      }),
      communityRow({
        pk: "pk-community-4",
        code: "CommunityCode4",
        caption: { text: "Need a website for my bakery." },
        taken_at: takenAt("2026-12-25T08:00:00.000Z"),
      }),
    ]);
    const connector = new ThreadsCommunityConnector({
      fetchImpl: (async (input, init) => {
        calls.push({ url: String(input), init: init ?? {} });
        return htmlResponse(html);
      }) as typeof fetch,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
    });
    const baseInput: ConnectorSearchInput = {
      keywords: ["website"],
      limit: 1,
      dateFrom: "2026-12-25",
      dateTo: "2026-12-25",
      language: "id",
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
      communityIds: [AI_COMMUNITY.id, TECH_COMMUNITY.id],
    };
    const first = await connector.search(baseInput);
    assert.equal(calls.length, 2);
    const urls = calls.map((call) => new URL(call.url));
    assert.deepEqual(
      urls
        .map((url) => url.searchParams.get("community_tag_id"))
        .sort(),
      [AI_COMMUNITY.id, TECH_COMMUNITY.id].sort(),
    );
    for (const call of calls) {
      assert.equal(call.init.method, "GET");
      const headers = call.init.headers as Record<string, string>;
      assert.equal(headers.Cookie, RAW_COOKIE);
      assert.match(headers["User-Agent"] ?? "", /Mozilla/);
      assert.equal(headers["X-IG-App-ID"], "238260118697367");
    }
    // Old and English posts are filtered out before snapshot pagination.
    assert.deepEqual(
      first.posts.map((post) => post.externalPostId),
      ["pk-community-1"],
    );
    assert.equal(first.posts[0].communityId, AI_COMMUNITY.id);
    assert.equal(first.hasMore, true);
    assert.equal(first.nextCursor, "1");

    const second = await connector.search({ ...baseInput, cursor: "1" });
    assert.deepEqual(
      second.posts.map((post) => post.externalPostId),
      ["pk-community-2"],
    );
    assert.equal(second.posts[0].communityId, AI_COMMUNITY.id);
    assert.equal(second.hasMore, false);
    assert.equal(second.nextCursor, undefined);
    assert.match(second.note ?? "", /current community search snapshot/i);

    await assert.rejects(
      connector.search({ ...baseInput, cursor: "abc" }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "invalid_request",
    );
  });

  it("rejects non-owner, missing-cookie, and unknown-community requests before fetching", async () => {
    let calls = 0;
    const connector = new ThreadsCommunityConnector({
      fetchImpl: (async () => {
        calls += 1;
        return htmlResponse(communityHtml([communityRow()]));
      }) as typeof fetch,
    });
    const base: ConnectorSearchInput = {
      keywords: ["website"],
      limit: 5,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
      communityIds: [AI_COMMUNITY.id],
    };
    await assert.rejects(
      connector.search({ ...base, ownerAuthorized: false }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_authorized",
    );
    await assert.rejects(
      connector.search({ ...base, cookie: "" }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_connected",
    );
    await assert.rejects(
      connector.search({
        ...base,
        communityIds: ["999999" as ThreadsCommunityId],
      }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "invalid_request",
    );
    assert.equal(calls, 0);
  });

  it("maps auth, challenge, rate-limit, and provider failures without leaking the cookie", async () => {
    const baseInput: ConnectorSearchInput = {
      keywords: ["website"],
      limit: 5,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
      communityIds: [AI_COMMUNITY.id],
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
      const connector = new ThreadsCommunityConnector({
        fetchImpl: (async () => {
          calls += 1;
          return handler();
        }) as typeof fetch,
      });
      await assert.rejects(
        connector.search(baseInput),
        (error: unknown) => {
          assert.ok(error instanceof ConnectorError);
          assert.equal(error.code, code);
          assert.equal(error.message.includes("community-owner-secret"), false);
          return true;
        },
      );
      assert.equal(calls, 1);
    }
  });

  it("keeps successful community pages when another community request fails", async () => {
    const connector = new ThreadsCommunityConnector({
      fetchImpl: (async (input) => {
        const url = new URL(String(input));
        if (url.searchParams.get("community_tag_id") === TECH_COMMUNITY.id) {
          return htmlResponse("server error", 500);
        }
        return htmlResponse(communityHtml([communityRow()]));
      }) as typeof fetch,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
    });
    const result = await connector.search({
      keywords: ["website"],
      limit: 5,
      ownerAuthorized: true,
      cookie: RAW_COOKIE,
      communityIds: [AI_COMMUNITY.id, TECH_COMMUNITY.id],
    });
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["pk-community-1"],
    );
    assert.match(result.note ?? "", /Some Threads Community searches were skipped/);
    assert.ok(
      result.diagnostics?.some((item) => item.code === "partial_result"),
    );
  });
});

describe("Threads Community combined live search", () => {
  it("merges public, home-feed, and community posts with community origin persistence", async () => {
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
        connectorPost("merge-shared", "2026-12-25T10:00:00.000Z"),
        connectorPost("merge-public", "2026-12-25T09:30:00.000Z"),
      ],
      hasMore: false,
    }));
    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [
        connectorPost("merge-shared", "2026-12-25T10:00:00.000Z"),
        connectorPost("merge-home", "2026-12-25T09:15:00.000Z"),
      ],
      hasMore: false,
    }));
    const communityConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [
        connectorPost("merge-shared", "2026-12-25T10:00:00.000Z", {
          communityId: AI_COMMUNITY.id,
        }),
        connectorPost("merge-community", "2026-12-25T09:00:00.000Z", {
          communityId: AI_COMMUNITY.id,
        }),
      ],
      hasMore: false,
    }));
    const outcome = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 10,
        analyze: false,
        dateFrom: "2026-12-01",
        dateTo: "2026-12-31",
        communityIds: [AI_COMMUNITY.id],
      }),
      {
        store,
        connector: publicConnector,
        homeFeedConnector: homeConnector,
        communityConnector,
      },
    );
    assert.equal(communityConnector.calls.length, 1);
    assert.equal(communityConnector.calls[0].cookie, RAW_COOKIE);
    assert.equal(communityConnector.calls[0].ownerAuthorized, true);
    assert.deepEqual(communityConnector.calls[0].communityIds, [
      AI_COMMUNITY.id,
    ]);
    assert.deepEqual(
      outcome.items.map((item) => [
        item.post.externalPostId,
        item.post.source,
        item.post.communityId ?? null,
      ]),
      [
        ["merge-shared", "ckelepel_threads", AI_COMMUNITY.id],
        ["merge-public", "ckelepel_threads", null],
        ["merge-home", "threads_home_feed", null],
        ["merge-community", "ckelepel_threads", AI_COMMUNITY.id],
      ],
    );
    assert.match(outcome.note ?? "", /Merged 2 duplicate records/);
    assert.match(outcome.note ?? "", /Threads Communities/);
    assert.deepEqual(outcome.history.parameters.communityIds, [
      AI_COMMUNITY.id,
    ]);
    const savedCommunityPost = outcome.items.find(
      (item) => item.post.externalPostId === "merge-community",
    );
    assert.ok(savedCommunityPost);
    const stored = await store.getPost(
      ownerUser.id,
      savedCommunityPost.post.id,
    );
    assert.equal(stored?.communityId, AI_COMMUNITY.id);
    const savedSharedPost = outcome.items.find(
      (item) => item.post.externalPostId === "merge-shared",
    );
    assert.ok(savedSharedPost);
    const storedShared = await store.getPost(
      ownerUser.id,
      savedSharedPost.post.id,
    );
    assert.equal(storedShared?.communityId, AI_COMMUNITY.id);
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("pages public, home-feed, and community sources with independent cursor slots", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const publicPosts = [
      connectorPost("page-p1", "2026-12-25T10:00:00.000Z"),
      connectorPost("page-p2", "2026-12-25T09:00:00.000Z"),
    ];
    const homePosts = [
      connectorPost("page-h1", "2026-12-25T09:50:00.000Z"),
      connectorPost("page-h2", "2026-12-25T08:50:00.000Z"),
    ];
    const communityPosts = [
      connectorPost("page-c1", "2026-12-25T09:40:00.000Z"),
      connectorPost("page-c2", "2026-12-25T08:40:00.000Z"),
    ];
    const publicConnector = pagedStub("ckelepel_threads", publicPosts);
    const homeConnector = pagedStub("threads_home_feed", homePosts);
    const communityConnector = pagedStub(
      "ckelepel_threads",
      communityPosts,
      AI_COMMUNITY.id,
    );
    const base = {
      keywords: ["website"],
      source: "ckelepel_threads" as const,
      limit: 3,
      analyze: false,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
      communityIds: [AI_COMMUNITY.id],
    };
    const options = {
      store,
      connector: publicConnector,
      homeFeedConnector: homeConnector,
      communityConnector,
    };
    const page1 = await runSearch(
      ownerUser.id,
      searchSchema.parse(base),
      options,
    );
    assert.deepEqual(
      page1.items.map((item) => item.post.externalPostId),
      ["page-p1", "page-h1", "page-c1"],
    );
    assert.equal(page1.hasMore, true);
    assert.ok(page1.nextCursor?.startsWith("ct1."));
    assert.equal(publicConnector.calls[0].cursor, undefined);
    assert.equal(homeConnector.calls[0].cursor, undefined);
    assert.equal(communityConnector.calls[0].cursor, undefined);

    const page2 = await runSearch(
      ownerUser.id,
      searchSchema.parse({ ...base, cursor: page1.nextCursor }),
      options,
    );
    assert.deepEqual(
      page2.items.map((item) => item.post.externalPostId),
      ["page-p2", "page-h2", "page-c2"],
    );
    assert.equal(publicConnector.calls[1].cursor, "1");
    assert.equal(homeConnector.calls[1].cursor, "1");
    assert.equal(communityConnector.calls[1].cursor, "1");
    assert.equal(page2.hasMore, false);
    assert.equal(page2.nextCursor, null);

    for (const cursor of [
      `ct1.${Buffer.from(
        JSON.stringify({ p: null, h: null, c: null }),
        "utf8",
      ).toString("base64url")}`,
      `ct1.${Buffer.from(
        JSON.stringify({ p: "0", h: "0", c: "bad" }),
        "utf8",
      ).toString("base64url")}`,
    ]) {
      await assert.rejects(
        runSearch(
          ownerUser.id,
          searchSchema.parse({ ...base, cursor }),
          options,
        ),
        (error: unknown) =>
          error instanceof ConnectorError &&
          error.code === "invalid_request",
      );
    }
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("treats legacy numeric cursors as the same offset for every combined source", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const publicConnector = new StubConnector(
      "ckelepel_threads",
      (input) => ({
        posts: [connectorPost(`legacy-public-${input.cursor}`, "2026-12-25T10:00:00.000Z")],
        hasMore: false,
      }),
      { pagination: true },
    );
    const homeConnector = new StubConnector(
      "threads_home_feed",
      (input) => ({
        posts: [connectorPost(`legacy-home-${input.cursor}`, "2026-12-25T09:50:00.000Z")],
        hasMore: false,
      }),
      { pagination: true },
    );
    const communityConnector = new StubConnector(
      "ckelepel_threads",
      (input) => ({
        posts: [
          connectorPost(`legacy-community-${input.cursor}`, "2026-12-25T09:40:00.000Z", {
            communityId: TECH_COMMUNITY.id,
          }),
        ],
        hasMore: false,
      }),
      { pagination: true },
    );
    const outcome = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
        dateFrom: "2026-12-01",
        dateTo: "2026-12-31",
        communityIds: [TECH_COMMUNITY.id],
        cursor: "1",
      }),
      {
        store,
        connector: publicConnector,
        homeFeedConnector: homeConnector,
        communityConnector,
      },
    );
    assert.equal(publicConnector.calls[0].cursor, "1");
    assert.equal(homeConnector.calls[0].cursor, "1");
    assert.equal(communityConnector.calls[0].cursor, "1");
    assert.deepEqual(
      outcome.items.map((item) => item.post.externalPostId),
      ["legacy-public-1", "legacy-home-1", "legacy-community-1"],
    );
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("skips communities with a safe note without an owner cookie and rejects non-owners", async () => {
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("no-cookie-public", "2026-12-25T10:00:00.000Z")],
      hasMore: false,
    }));
    let homeCalls = 0;
    const homeConnector = new StubConnector("threads_home_feed", () => {
      homeCalls += 1;
      return { posts: [], hasMore: false };
    });
    let communityCalls = 0;
    const communityConnector = new StubConnector("ckelepel_threads", () => {
      communityCalls += 1;
      return { posts: [], hasMore: false };
    });
    const input = {
      keywords: ["website"],
      source: "ckelepel_threads" as const,
      limit: 5,
      analyze: false,
      communityIds: [AI_COMMUNITY.id],
    };
    const outcome = await runSearch(
      ownerUser.id,
      searchSchema.parse(input),
      {
        store,
        connector: publicConnector,
        homeFeedConnector: homeConnector,
        communityConnector,
      },
    );
    assert.equal(homeCalls, 0);
    assert.equal(communityCalls, 0);
    assert.equal(publicConnector.calls.length, 1);
    assert.deepEqual(
      outcome.items.map((item) => item.post.externalPostId),
      ["no-cookie-public"],
    );
    assert.match(outcome.note ?? "", /Threads Communities/);
    assert.match(outcome.note ?? "", /session cookie/i);
    assert.deepEqual(outcome.history.parameters.communityIds, [
      AI_COMMUNITY.id,
    ]);

    await store.saveThreadsHomeFeedCookie({
      userId: otherUser.id,
      cookieEncrypted: "v1.fake.fake.fake",
    });
    const nonOwnerPublic = new StubConnector("ckelepel_threads", () => {
      throw new Error("should not run public search");
    });
    const nonOwnerHome = new StubConnector("threads_home_feed", () => {
      throw new Error("should not run home feed");
    });
    const nonOwnerCommunity = new StubConnector("ckelepel_threads", () => {
      throw new Error("should not run community search");
    });
    await assert.rejects(
      runSearch(otherUser.id, searchSchema.parse(input), {
        store,
        connector: nonOwnerPublic,
        homeFeedConnector: nonOwnerHome,
        communityConnector: nonOwnerCommunity,
      }),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "not_authorized" &&
        error.message.includes("community-owner-secret") === false,
    );
    assert.equal(nonOwnerPublic.calls.length, 0);
    assert.equal(nonOwnerHome.calls.length, 0);
    assert.equal(nonOwnerCommunity.calls.length, 0);
    const histories = await store.listSearchHistory(otherUser.id, 1, 0);
    assert.equal(histories[0].status, "failed");
    assert.equal(histories[0].errorCode, "SOURCE_NOT_AUTHORIZED");
    assert.deepEqual(histories[0].parameters.communityIds, [AI_COMMUNITY.id]);
    await store.deleteThreadsHomeFeedCookie(otherUser.id);
  });

  it("keeps other combined sources when communities fail and allows community-only failover", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("failover-public", "2026-12-25T10:00:00.000Z")],
      hasMore: false,
    }));
    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [connectorPost("failover-home", "2026-12-25T09:50:00.000Z")],
      hasMore: false,
    }));
    const failingCommunity = new StubConnector("ckelepel_threads", () => {
      throw new ConnectorError(
        "not_authorized",
        "Threads challenged the community search request.",
      );
    });
    const withOtherSources = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
        communityIds: [AI_COMMUNITY.id],
      }),
      {
        store,
        connector: publicConnector,
        homeFeedConnector: homeConnector,
        communityConnector: failingCommunity,
      },
    );
    assert.deepEqual(
      withOtherSources.items.map((item) => item.post.externalPostId),
      ["failover-public", "failover-home"],
    );
    assert.match(withOtherSources.note ?? "", /Threads Communities were skipped/);

    const failingPublic = new StubConnector("ckelepel_threads", () => {
      throw new ConnectorError("rate_limited", "Public rate limited.");
    });
    const failingHome = new StubConnector("threads_home_feed", () => {
      throw new ConnectorError("rate_limited", "Home feed rate limited.");
    });
    const workingCommunity = new StubConnector("ckelepel_threads", () => ({
      posts: [
        connectorPost("failover-community", "2026-12-25T09:40:00.000Z", {
          communityId: AI_COMMUNITY.id,
        }),
      ],
      hasMore: false,
    }));
    const communityOnly = await runSearch(
      ownerUser.id,
      searchSchema.parse({
        keywords: ["website"],
        source: "ckelepel_threads",
        limit: 5,
        analyze: false,
        communityIds: [AI_COMMUNITY.id],
      }),
      {
        store,
        connector: failingPublic,
        homeFeedConnector: failingHome,
        communityConnector: workingCommunity,
      },
    );
    assert.deepEqual(
      communityOnly.items.map((item) => [
        item.post.externalPostId,
        item.post.communityId,
      ]),
      [["failover-community", AI_COMMUNITY.id]],
    );
    assert.match(communityOnly.note ?? "", /Public Threads search was unavailable/);
    assert.match(communityOnly.note ?? "", /Home-feed posts were skipped/);
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("persists schedule community selection and propagates it during scheduled runs", async () => {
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
      source: "ckelepel_threads",
      language: "all",
      limit: 1,
      autoReply: false,
      maxRepliesPerRun: 1,
      communityIds: [AI_COMMUNITY.id, TECH_COMMUNITY.id],
      lastRunAt: null,
      lastRunStatus: null,
      lastRunError: null,
      lastFetchedCount: 0,
      lastRepliedCount: 0,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    });
    const schedule = await store.getSearchSchedule(ownerUser.id);
    assert.ok(schedule);
    assert.deepEqual(schedule.communityIds, [
      AI_COMMUNITY.id,
      TECH_COMMUNITY.id,
    ]);

    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("schedule-public", "2026-12-25T09:20:00.000Z")],
      hasMore: false,
    }));
    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [connectorPost("schedule-home", "2026-12-25T09:10:00.000Z")],
      hasMore: false,
    }));
    const communityConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [
        connectorPost("schedule-community", "2026-12-25T09:00:00.000Z", {
          communityId: AI_COMMUNITY.id,
        }),
      ],
      hasMore: false,
    }));
    const result = await runSearchSchedule(schedule, {
      store,
      connector: publicConnector,
      homeFeedConnector: homeConnector,
      communityConnector,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });
    assert.equal(result.status, "success", result.errorMessage);
    assert.equal(result.fetchedCount, 1);
    assert.equal(communityConnector.calls.length, 1);
    assert.deepEqual(communityConnector.calls[0].communityIds, [
      AI_COMMUNITY.id,
      TECH_COMMUNITY.id,
    ]);
    const histories = await store.listSearchHistory(ownerUser.id, 1, 0);
    assert.deepEqual(histories[0].parameters.communityIds, [
      AI_COMMUNITY.id,
      TECH_COMMUNITY.id,
    ]);
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });

  it("defaults owner schedules with empty communityIds to all allowlisted communities and keeps non-owners fail-closed", async () => {
    await saveThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      user: ownerUser,
      cookie: RAW_COOKIE,
      store,
    });
    const baseSchedule = {
      enabled: true,
      goal: "",
      keywords: ["website"],
      source: "ckelepel_threads" as const,
      language: "all" as const,
      limit: 1,
      autoReply: false,
      maxRepliesPerRun: 1,
      communityIds: [] as ThreadsCommunityId[],
      lastRunAt: null,
      lastRunStatus: null,
      lastRunError: null,
      lastFetchedCount: 0,
      lastRepliedCount: 0,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: "2026-12-25T00:00:00.000Z",
    };
    await store.saveSearchSchedule({
      ...baseSchedule,
      userId: ownerUser.id,
    });
    const ownerSchedule = await store.getSearchSchedule(ownerUser.id);
    assert.ok(ownerSchedule);
    assert.deepEqual(ownerSchedule.communityIds, []);

    const publicConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("default-public", "2026-12-25T09:20:00.000Z")],
      hasMore: false,
    }));
    const homeConnector = new StubConnector("threads_home_feed", () => ({
      posts: [connectorPost("default-home", "2026-12-25T09:10:00.000Z")],
      hasMore: false,
    }));
    const communityConnector = new StubConnector("ckelepel_threads", () => ({
      posts: [
        connectorPost("default-community", "2026-12-25T09:00:00.000Z", {
          communityId: AI_COMMUNITY.id,
        }),
      ],
      hasMore: false,
    }));
    const ownerResult = await runSearchSchedule(ownerSchedule, {
      store,
      connector: publicConnector,
      homeFeedConnector: homeConnector,
      communityConnector,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });
    assert.equal(ownerResult.status, "success", ownerResult.errorMessage);
    assert.equal(communityConnector.calls.length, 1);
    assert.deepEqual(
      communityConnector.calls[0].communityIds,
      THREADS_COMMUNITIES.map((community) => community.id),
    );
    const ownerHistories = await store.listSearchHistory(ownerUser.id, 1, 0);
    assert.deepEqual(
      ownerHistories[0].parameters.communityIds,
      THREADS_COMMUNITIES.map((community) => community.id),
    );

    await store.saveSearchSchedule({
      ...baseSchedule,
      userId: otherUser.id,
    });
    const otherSchedule = await store.getSearchSchedule(otherUser.id);
    assert.ok(otherSchedule);
    const otherPublic = new StubConnector("ckelepel_threads", () => ({
      posts: [connectorPost("other-public", "2026-12-25T09:20:00.000Z")],
      hasMore: false,
    }));
    const otherCommunity = new StubConnector("ckelepel_threads", () => {
      throw new Error("non-owner communities must not run");
    });
    const otherResult = await runSearchSchedule(otherSchedule, {
      store,
      connector: otherPublic,
      communityConnector: otherCommunity,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
      budgetMs: 30_000,
    });
    assert.equal(otherResult.status, "success", otherResult.errorMessage);
    assert.equal(otherCommunity.calls.length, 0);
    const otherHistories = await store.listSearchHistory(otherUser.id, 1, 0);
    assert.equal(otherHistories[0].parameters.communityIds, undefined);
    await deleteThreadsHomeFeedCookieForUser({
      userId: ownerUser.id,
      store,
    });
  });
});
