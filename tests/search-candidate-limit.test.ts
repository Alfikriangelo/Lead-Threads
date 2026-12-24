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

describe("search candidate pool", () => {
  it("computes a bounded candidate limit for seen/suppressed backfill", () => {
    assert.equal(getSearchCandidateLimit(1), 2);
    assert.equal(getSearchCandidateLimit(10), 20);
    assert.equal(getSearchCandidateLimit(50), 100);
    assert.equal(getSearchCandidateLimit(80), 100);
    assert.equal(getSearchCandidateLimit(0), 2);
    assert.equal(getSearchCandidateLimit(Number.NaN), 2);
  });

  it("returns the requested 50 posts when enough fresh matches exist", async () => {
    const store = new DemoStore();
    const connector = new PoolConnector(100);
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
    assert.deepEqual(connector.requestedLimits, [100]);
    assert.equal(new Set(outcome.items.map((item) => item.post.id)).size, 50);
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
    assert.deepEqual(connector.requestedLimits, [20]);

    const second = await runSearch("candidate-user-seen", input, {
      store,
      connector,
    });
    assert.equal(second.items.length, 10);
    assert.deepEqual(connector.requestedLimits, [20, 20]);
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
});
