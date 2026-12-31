import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  AuthorizedDataConnector,
  emptyConnectorStatus,
  type ConnectorPost,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "@/lib/connectors/types";
import { getSearchCandidateLimit } from "@/lib/env";
import { runSearch } from "@/lib/services/search";
import { DemoStore } from "@/lib/store/demo-store";
import { searchSchema } from "@/lib/validation";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-candidate-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  process.env.GROQ_API_KEY = " ";
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

class PoolConnector extends AuthorizedDataConnector {
  readonly source = "demo" as const;
  readonly capabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: false,
    requiresAccount: false,
    isLive: false,
    testData: true,
  };
  readonly requestedLimits: number[] = [];

  constructor(private readonly total: number) {
    super();
  }

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Pool test",
      kind: "mock",
      state: "available",
      available: true,
      message: "Pool test",
      testData: true,
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    this.requestedLimits.push(input.limit);
    const base = Date.parse("2026-12-25T09:00:00.000Z");
    const posts: ConnectorPost[] = Array.from(
      { length: Math.min(this.total, input.limit) },
      (_, index) => ({
        externalPostId: `pool-${index}`,
        authorIdentifier: `owner_${index}`,
        content: `Need a website for bakery ${index}`,
        permalink: null,
        publishedAt: new Date(base - index * 60_000).toISOString(),
        retrievedAt: "2026-12-25T09:30:00.000Z",
      }),
    );
    return {
      posts,
      hasMore: this.total > input.limit,
    };
  }
}

class PaginatedPoolConnector extends AuthorizedDataConnector {
  readonly source = "demo" as const;
  readonly capabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: true,
    requiresAccount: false,
    isLive: false,
    testData: true,
  };

  constructor(private readonly total: number) {
    super();
  }

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Paginated pool test",
      kind: "mock",
      state: "available",
      available: true,
      message: "Paginated pool test",
      testData: true,
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    const base = Date.parse("2026-12-25T09:00:00.000Z");
    const offset = input.cursor ? Number(input.cursor) : 0;
    const all: ConnectorPost[] = Array.from({ length: this.total }, (_, index) => ({
      externalPostId: `page-pool-${index}`,
      authorIdentifier: `owner_${index}`,
      content: `Need a website for bakery ${index}`,
      permalink: null,
      publishedAt: new Date(base - index * 60_000).toISOString(),
      retrievedAt: "2026-12-25T09:30:00.000Z",
    }));
    const posts = all.slice(offset, offset + input.limit);
    const hasMore = all.length > offset + posts.length;
    return {
      posts,
      hasMore,
      ...(hasMore ? { nextCursor: String(offset + posts.length) } : {}),
    };
  }
}

class ListConnector extends AuthorizedDataConnector {
  readonly source = "demo" as const;
  readonly capabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: false,
    requiresAccount: false,
    isLive: false,
    testData: true,
  };

  constructor(private readonly postList: ConnectorPost[]) {
    super();
  }

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "List test",
      kind: "mock",
      state: "available",
      available: true,
      message: "List test",
      testData: true,
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    return { posts: this.postList.slice(0, input.limit), hasMore: false };
  }
}

describe("search candidate pool", () => {
  it("computes a bounded candidate limit for seen/suppressed backfill", () => {
    assert.equal(getSearchCandidateLimit(1), 3);
    assert.equal(getSearchCandidateLimit(10), 30);
    assert.equal(getSearchCandidateLimit(50), 150);
    assert.equal(getSearchCandidateLimit(80), 240);
    assert.equal(getSearchCandidateLimit(120), 360);
    assert.equal(getSearchCandidateLimit(200), 600);
    assert.equal(getSearchCandidateLimit(250), 600);
    assert.equal(getSearchCandidateLimit(0), 3);
    assert.equal(getSearchCandidateLimit(Number.NaN), 3);
  });

  it("returns the requested 50 posts when enough fresh matches exist", async () => {
    const store = new DemoStore();
    const connector = new PoolConnector(200);
    const outcome = await runSearch(
      "candidate-user-50",
      searchSchema.parse({
        keywords: ["website"],
        source: "demo",
        limit: 50,
        analyze: false,
      }),
      { store, connector },
    );

    assert.equal(outcome.status, "completed");
    assert.equal(outcome.items.length, 50);
    assert.equal(outcome.hasMore, true);
    assert.deepEqual(connector.requestedLimits, [150]);
    assert.equal(new Set(outcome.items.map((item) => item.post.id)).size, 50);
  });

  it("loads next pages from the cursor without skipping unconsumed fresh candidates", async () => {
    const store = new DemoStore();
    const connector = new PaginatedPoolConnector(5);
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "demo",
      limit: 2,
      analyze: false,
    });

    const first = await runSearch("candidate-user-pages", input, {
      store,
      connector,
    });
    assert.deepEqual(
      first.items.map((item) => item.post.externalPostId),
      ["page-pool-0", "page-pool-1"],
    );
    assert.equal(first.hasMore, true);
    assert.equal(first.nextCursor, "2");
    assert.equal(first.history.parameters.nextCursor, "2");

    const second = await runSearch(
      "candidate-user-pages",
      { ...input, cursor: first.nextCursor ?? undefined },
      { store, connector },
    );
    assert.deepEqual(
      second.items.map((item) => item.post.externalPostId),
      ["page-pool-2", "page-pool-3"],
    );
    assert.equal(second.hasMore, true);
    assert.equal(second.nextCursor, "4");

    const third = await runSearch(
      "candidate-user-pages",
      { ...input, cursor: second.nextCursor ?? undefined },
      { store, connector },
    );
    assert.deepEqual(
      third.items.map((item) => item.post.externalPostId),
      ["page-pool-4"],
    );
    assert.equal(third.hasMore, false);
    assert.equal(third.nextCursor, null);
  });

  it("backfills slots taken by previously seen posts from the larger pool", async () => {
    const store = new DemoStore();
    const connector = new PoolConnector(100);
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "demo",
      limit: 10,
      analyze: false,
    });

    const first = await runSearch("candidate-user-seen", input, {
      store,
      connector,
    });
    assert.equal(first.items.length, 10);
    assert.deepEqual(connector.requestedLimits, [30]);

    const second = await runSearch("candidate-user-seen", input, {
      store,
      connector,
    });
    assert.equal(second.items.length, 10);
    assert.deepEqual(connector.requestedLimits, [30, 30]);
    const firstIds = new Set(first.items.map((item) => item.post.externalPostId));
    assert.ok(
      second.items.every((item) => !firstIds.has(item.post.externalPostId)),
      "second search must only return unseen posts",
    );
    assert.deepEqual(
      second.items.map((item) => item.post.externalPostId),
      Array.from({ length: 10 }, (_, index) => `pool-${index + 10}`),
    );
  });
  it("selects relevant fresh posts ahead of newer noise for scheduled goal runs", async () => {
    const store = new DemoStore();
    const base = Date.parse("2026-12-25T09:00:00.000Z");
    const connector = new ListConnector([
      {
        externalPostId: "new-noise",
        authorIdentifier: "notes_user",
        content: "I downloaded this app and it is cool",
        permalink: null,
        publishedAt: new Date(base).toISOString(),
        retrievedAt: "2026-12-25T09:30:00.000Z",
      },
      {
        externalPostId: "old-buyer",
        authorIdentifier: "bakery_owner",
        content: "Butuh website untuk toko kue di Bandung",
        permalink: null,
        publishedAt: new Date(base - 60_000).toISOString(),
        retrievedAt: "2026-12-25T09:30:00.000Z",
      },
      {
        externalPostId: "mid-buyer",
        authorIdentifier: "cafe_owner",
        content: "Looking for a web developer for my cafe website",
        permalink: null,
        publishedAt: new Date(base - 30_000).toISOString(),
        retrievedAt: "2026-12-25T09:30:00.000Z",
      },
    ]);

    const outcome = await runSearch(
      "candidate-relevance-user",
      searchSchema.parse({
        goal: "cari pemilik toko kue di bandung yang butuh website",
        source: "demo",
        limit: 1,
        analyze: false,
      }),
      { store, connector, scheduled: true },
    );

    assert.equal(outcome.items.length, 1);
    assert.equal(outcome.items[0].post.externalPostId, "old-buyer");
  });
});
