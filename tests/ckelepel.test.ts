import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  CkelepelThreadsConnector,
  type CkelepelLoader,
} from "@/lib/connectors/ckelepel";
import { normalizeCkelepelResults } from "@/lib/connectors/ckelepel";
import { ConnectorError } from "@/lib/connectors/types";
import { getCkelepelGate } from "@/lib/env";

const ENV_KEYS = [
  "THREADS_CKELEPEL_ENABLED",
  "THREADS_CKELEPEL_AUTHORIZATION_STATUS",
  "THREADS_CKELEPEL_REVIEW_REFERENCE",
] as const;

function setGate(values: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const key of ENV_KEYS) {
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => {
  setGate({});
});

function gateState(enabled: boolean, approved: boolean, reference: string) {
  return {
    enabled,
    authorizationStatus: approved ? ("approved" as const) : ("pending" as const),
    reviewReference: reference || undefined,
    available: enabled && approved && Boolean(reference),
    reason:
      !enabled
        ? ("disabled" as const)
        : !approved
          ? ("authorization_pending" as const)
          : !reference
            ? ("review_reference_missing" as const)
            : ("enabled" as const),
  };
}

describe("Ckelepel fail-closed gate", () => {
  it("is disabled by default when no env values are set", () => {
    setGate({});
    const gate = getCkelepelGate();
    assert.equal(gate.reason, "disabled");
    assert.equal(gate.available, false);
  });

  it("requires the exact enabled flag", () => {
    setGate({
      THREADS_CKELEPEL_ENABLED: "yes",
      THREADS_CKELEPEL_AUTHORIZATION_STATUS: "approved",
      THREADS_CKELEPEL_REVIEW_REFERENCE: "REV-1",
    });
    assert.equal(getCkelepelGate().reason, "disabled");
  });

  it("stays pending until authorization is approved", () => {
    setGate({
      THREADS_CKELEPEL_ENABLED: "true",
      THREADS_CKELEPEL_AUTHORIZATION_STATUS: "pending",
      THREADS_CKELEPEL_REVIEW_REFERENCE: "REV-1",
    });
    assert.equal(getCkelepelGate().reason, "authorization_pending");
    assert.equal(getCkelepelGate().available, false);
  });

  it("requires a non-empty internal review reference", () => {
    setGate({
      THREADS_CKELEPEL_ENABLED: "true",
      THREADS_CKELEPEL_AUTHORIZATION_STATUS: "approved",
      THREADS_CKELEPEL_REVIEW_REFERENCE: "   ",
    });
    assert.equal(getCkelepelGate().reason, "review_reference_missing");
  });

  it("opens only when all three gate values are configured", () => {
    setGate({
      THREADS_CKELEPEL_ENABLED: "true",
      THREADS_CKELEPEL_AUTHORIZATION_STATUS: "approved",
      THREADS_CKELEPEL_REVIEW_REFERENCE: "REV-2026-01",
    });
    const gate = getCkelepelGate();
    assert.equal(gate.reason, "enabled");
    assert.equal(gate.available, true);
    assert.equal(gate.reviewReference, "REV-2026-01");
  });
});

describe("Ckelepel connector gating", () => {
  it("never invokes the loader or package when disabled (TC-003, TC-016)", async () => {
    let loaderCalls = 0;
    let packageCalls = 0;
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(false, true, "REV-SECRET-VALUE"),
      loader: async () => {
        loaderCalls += 1;
        return {
          searchThreads: async () => {
            packageCalls += 1;
            return { results: [] };
          },
        };
      },
    });
    const status = connector.getStatus();
    assert.equal(status.state, "disabled");
    assert.equal(status.available, false);
    assert.equal(JSON.stringify(status).includes("REV-SECRET-VALUE"), false);
    await assert.rejects(
      connector.search({ keywords: ["website"], limit: 10 }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "disabled",
    );
    assert.equal(loaderCalls, 0);
    assert.equal(packageCalls, 0);
  });

  it("blocks live requests while authorization is pending (TC-004)", async () => {
    let loaderCalls = 0;
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, false, "REV-1"),
      loader: async () => {
        loaderCalls += 1;
        return {};
      },
    });
    assert.equal(connector.getStatus().state, "authorization_pending");
    await assert.rejects(
      connector.search({ keywords: ["website"], limit: 10 }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_authorized",
    );
    assert.equal(loaderCalls, 0);
  });

  it("reports unavailable when the package is missing", () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({}),
      packageAvailable: () => false,
    });
    const status = connector.getStatus();
    assert.equal(status.label, "Live Threads search");
    assert.equal(status.state, "unavailable");
    assert.equal(status.available, false);
  });

  it("reports Live Threads search available without an account when gate and package are ready", () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-SECRET-VALUE"),
      loader: async () => ({}),
      packageAvailable: () => true,
    });
    const status = connector.getStatus();
    assert.equal(status.label, "Live Threads search");
    assert.equal(status.state, "available");
    assert.equal(status.available, true);
    assert.equal(status.requiresAccount, false);
    assert.equal(JSON.stringify(status).includes("REV-SECRET-VALUE"), false);
  });

  it("validates inputs before loading the package", async () => {
    let loaderCalls = 0;
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => {
        loaderCalls += 1;
        return { searchThreads: async () => ({ results: [] }) };
      },
    });
    const expectCode = async (
      input: Parameters<CkelepelThreadsConnector["search"]>[0],
      code: string,
    ) => {
      await assert.rejects(
        connector.search(input),
        (error: unknown) =>
          error instanceof ConnectorError && error.code === code,
      );
    };
    await expectCode({ keywords: [], limit: 10 }, "invalid_request");
    await expectCode({ keywords: ["a"], limit: 10 }, "invalid_request");
    await expectCode({ keywords: ["website"], limit: 0 }, "invalid_request");
    await expectCode({ keywords: ["website"], limit: 1000 }, "invalid_request");
    await expectCode(
      { keywords: ["website"], limit: 10, dateFrom: "not-a-date" },
      "invalid_request",
    );
    await expectCode(
      {
        keywords: ["website"],
        limit: 10,
        dateFrom: "2026-01-02",
        dateTo: "2026-01-01",
      },
      "invalid_request",
    );
    await expectCode(
      {
        keywords: ["website"],
        limit: 10,
        language: "fr" as never,
      },
      "invalid_request",
    );
    await expectCode(
      { keywords: ["website"], limit: 10, cursor: "abc" },
      "invalid_request",
    );
    await expectCode(
      { keywords: ["website"], limit: 10, cursor: "600" },
      "invalid_request",
    );
    assert.equal(loaderCalls, 0);
  });

  it("filters results by the selected post language with extra fetched candidates", async () => {
    const calls: Array<{ query: unknown; options: unknown }> = [];
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      now: () => new Date("2026-12-23T12:00:00.000Z"),
      loader: async () => ({
        searchThreads: async (query, options) => {
          calls.push({ query, options });
          return {
            status: "ok",
            results: [
              {
                id: "id-1",
                caption: "Halo kak, saya butuh website untuk toko kue saya",
                user: { username: "buyer.id" },
                taken_at: Date.UTC(2026, 11, 23, 10) / 1000,
              },
              {
                id: "en-1",
                caption: "I need a new website for my bakery business",
                user: { username: "buyer.en" },
                taken_at: Date.UTC(2026, 11, 23, 11, 30) / 1000,
              },
              {
                id: "other-1",
                caption: "Website developer",
                user: { username: "neutral" },
                taken_at: Date.UTC(2026, 11, 23, 11) / 1000,
              },
              {
                id: "id-2",
                caption: "Butuh jasa bikin website untuk usaha saya",
                user: { username: "buyer.id2" },
                taken_at: Date.UTC(2026, 11, 23, 11) / 1000,
              },
            ],
          };
        },
      }),
    });

    const indonesian = await connector.search({
      keywords: ["website"],
      limit: 1,
      language: "id",
    });
    assert.deepEqual(calls[0], {
      query: ["website"],
      options: { limit: 3, expand: true, strict: true },
    });
    assert.equal(calls.length, 1, "enough strict results must skip loose fallback");
    assert.deepEqual(
      indonesian.posts.map((post) => post.externalPostId),
      ["id-1"],
    );
    assert.equal(indonesian.hasMore, true);
    assert.equal(indonesian.nextCursor, "1");

    const english = await connector.search({
      keywords: ["website"],
      limit: 5,
      language: "en",
    });
    assert.deepEqual(calls[1], {
      query: ["website"],
      options: { limit: 15, expand: true, strict: true },
    });
    assert.deepEqual(calls[2], {
      query: ["website"],
      options: { limit: 15, expand: true, strict: false },
    });
    assert.deepEqual(
      english.posts.map((post) => post.externalPostId),
      ["en-1"],
    );
    assert.equal(english.hasMore, false);
  });

  it("filters results by inclusive WIB publish date with extra fetched candidates", async () => {
    const calls: Array<{ query: unknown; options: unknown }> = [];
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      now: () => new Date("2026-12-23T10:00:00.000Z"),
      loader: async () => ({
        searchThreads: async (query, options) => {
          calls.push({ query, options });
          return {
            status: "ok",
            results: [
              {
                id: "before-day",
                caption: "Need a website before the range",
                taken_at: Date.UTC(2026, 11, 20, 16, 30) / 1000,
              },
              {
                id: "start-of-day-wib",
                caption: "Need a website at the start of the WIB day",
                taken_at: Date.UTC(2026, 11, 20, 17, 30) / 1000,
              },
              {
                id: "unknown-date",
                caption: "Need a website without a usable timestamp",
              },
              {
                id: "after-day",
                caption: "Need a website after the range",
                taken_at: Date.UTC(2026, 11, 21, 17, 0) / 1000,
              },
              {
                id: "end-of-day-wib",
                caption: "Need a website at the end of the WIB day",
                taken_at: Date.UTC(2026, 11, 21, 16, 59) / 1000,
              },
            ],
          };
        },
      }),
    });
    const result = await connector.search({
      keywords: ["website"],
      limit: 5,
      dateFrom: "2026-12-21",
      dateTo: "2026-12-21",
    });
    assert.deepEqual(calls, [
      {
        query: ["website"],
        options: { limit: 15, expand: true, strict: true },
      },
      {
        query: ["website"],
        options: { limit: 15, expand: true, strict: false },
      },
    ]);
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["start-of-day-wib", "end-of-day-wib"],
    );
    assert.equal(result.hasMore, false);
  });

  it("calls only the verified searchThreads export with expansion and strict-first fallback", async () => {
    const calls: Array<{ query: unknown; options: unknown }> = [];
    const loader: CkelepelLoader = async () => ({
      searchThreads: async (query, options) => {
        calls.push({ query, options });
        return {
          status: "ok",
          results: [
            {
              id: "post-1",
              text: "Need a new company website",
              user: { username: "owner" },
            },
          ],
        };
      },
    });
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader,
      now: () => new Date("2026-12-23T10:00:00.000Z"),
    });
    const result = await connector.search({
      keywords: ["website", "web app"],
      limit: 5,
    });
    assert.deepEqual(calls, [
      {
        query: ["website", "web app"],
        options: { limit: 5, expand: true, strict: true },
      },
      {
        query: ["website", "web app"],
        options: { limit: 5, expand: true, strict: false },
      },
    ]);
    assert.equal(result.posts.length, 1);
    assert.equal(result.posts[0].externalPostId, "post-1");
    assert.equal(result.posts[0].authorIdentifier, "owner");
    assert.equal(result.posts[0].publishedAt, null);
    assert.equal(result.posts[0].permalink, null);
    assert.equal(result.posts[0].retrievedAt, "2026-12-23T10:00:00.000Z");
    assert.ok(result.posts[0].retrievedAt.endsWith("Z"));
  });

  it("paginates with numeric cursors and avoids loose fallback when strict results suffice", async () => {
    const calls: Array<{ query: unknown; options: unknown }> = [];
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({
        searchThreads: async (query, options) => {
          calls.push({ query, options });
          return {
            status: "ok",
            results: Array.from({ length: 6 }, (_, index) => ({
              id: `page-${index + 1}`,
              caption: `Need a website for shop ${index + 1}`,
            })),
          };
        },
      }),
    });

    const first = await connector.search({ keywords: ["website"], limit: 2 });
    assert.deepEqual(
      first.posts.map((post) => post.externalPostId),
      ["page-1", "page-2"],
    );
    assert.equal(first.hasMore, true);
    assert.equal(first.nextCursor, "2");

    const second = await connector.search({
      keywords: ["website"],
      limit: 2,
      cursor: "2",
    });
    assert.deepEqual(
      second.posts.map((post) => post.externalPostId),
      ["page-3", "page-4"],
    );
    assert.equal(second.nextCursor, "4");

    const third = await connector.search({
      keywords: ["website"],
      limit: 2,
      cursor: "4",
    });
    assert.deepEqual(
      third.posts.map((post) => post.externalPostId),
      ["page-5", "page-6"],
    );
    assert.equal(third.hasMore, false);
    assert.equal(third.nextCursor, undefined);
    assert.equal(calls.length, 3);
    assert.ok(
      calls.every(
        (call) =>
          (call.options as { strict?: boolean }).strict === true,
      ),
    );
  });

  it("merges strict and loose results before dedupe and slicing", async () => {
    const calls: Array<{ strict?: boolean }> = [];
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({
        searchThreads: async (_query, options) => {
          calls.push(options as { strict?: boolean });
          if (options?.strict !== false) {
            return {
              status: "ok",
              results: [{ id: "strict-1", caption: "Need a website" }],
            };
          }
          return {
            status: "ok",
            results: [
              { id: "strict-1", caption: "Need a website" },
              { id: "loose-1", caption: "Website designer recommendation" },
            ],
          };
        },
      }),
    });

    const result = await connector.search({
      keywords: ["website"],
      limit: 5,
    });
    assert.deepEqual(calls, [
      { limit: 5, expand: true, strict: true },
      { limit: 5, expand: true, strict: false },
    ]);
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["strict-1", "loose-1"],
    );
    assert.ok(
      result.diagnostics?.some((item) => item.code === "duplicate_record"),
    );
  });

  it("preserves strict results when the loose stage fails", async () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({
        searchThreads: async (_query, options) => {
          if (options?.strict !== false) {
            return {
              status: "ok",
              results: [{ id: "strict-1", caption: "Need a website" }],
            };
          }
          throw new Error("provider exploded with secret details");
        },
      }),
    });

    const result = await connector.search({ keywords: ["website"], limit: 5 });
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["strict-1"],
    );
    assert.ok(
      result.diagnostics?.some((item) => item.code === "partial_result"),
    );
    assert.match(result.note ?? "", /strict matches only/i);
    assert.equal(JSON.stringify(result).includes("secret details"), false);
  });

  it("preserves strict results when the loose stage times out", async () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      timeoutMs: 60,
      loader: async () => ({
        searchThreads: async (_query, options) => {
          if (options?.strict !== false) {
            return {
              status: "ok",
              results: [{ id: "strict-1", caption: "Need a website" }],
            };
          }
          return new Promise(() => {});
        },
      }),
    });

    const result = await connector.search({ keywords: ["website"], limit: 5 });
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["strict-1"],
    );
    assert.ok(
      result.diagnostics?.some(
        (item) =>
          item.code === "partial_result" && /ran out of time/i.test(item.message),
      ),
    );
    assert.match(result.note ?? "", /ran out of time/i);
  });

  it("falls back to loose results when the strict stage fails", async () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({
        searchThreads: async (_query, options) => {
          if (options?.strict !== false) {
            throw new Error("strict unavailable");
          }
          return {
            status: "ok",
            results: [{ id: "loose-1", caption: "Need a website" }],
          };
        },
      }),
    });

    const result = await connector.search({ keywords: ["website"], limit: 5 });
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["loose-1"],
    );
    assert.ok(
      result.diagnostics?.some((item) => item.code === "partial_result"),
    );
    assert.match(result.note ?? "", /broader matches/i);
  });
});

describe("Ckelepel normalization and safety", () => {
  it("normalizes full records and converts timestamps to UTC ISO", () => {
    const { posts, diagnostics } = normalizeCkelepelResults(
      {
        status: "ok",
        results: [
          {
            id: "abc-1",
            caption: "We need an online store",
            user: { username: "shopowner" },
            permalink: "https://www.threads.net/@shopowner/post/abc-1",
            taken_at: 1766400000,
            metrics: { like_count: 12.9, reply_count: -1, repost_count: 3 },
          },
        ],
      },
      "2026-12-23T10:00:00.000Z",
    );
    assert.equal(diagnostics.length, 0);
    assert.equal(posts.length, 1);
    const post = posts[0];
    assert.equal(post.externalPostId, "abc-1");
    assert.equal(post.content, "We need an online store");
    assert.equal(post.authorIdentifier, "shopowner");
    assert.equal(
      post.permalink,
      "https://www.threads.net/@shopowner/post/abc-1",
    );
    assert.equal(post.publishedAt, new Date(1766400000 * 1000).toISOString());
    assert.deepEqual(post.engagement, { likes: 12, replies: undefined, reposts: 3, quotes: undefined });
  });

  it("keeps missing optional author, timestamp, permalink, and engagement absent (TC-006)", () => {
    const { posts } = normalizeCkelepelResults(
      {
        status: "ok",
        results: [
          {
            id: "abc-2",
            text: "Looking for a web developer",
            url: "javascript:alert(1)",
          },
        ],
      },
      "2026-12-23T10:00:00.000Z",
    );
    assert.equal(posts.length, 1);
    assert.equal(posts[0].authorIdentifier, null);
    assert.equal(posts[0].permalink, null);
    assert.equal(posts[0].publishedAt, null);
    assert.equal("engagement" in posts[0], false);
  });

  it("drops the package's current-time timestamp fallback instead of inventing a date", () => {
    const retrievedAt = "2026-12-23T10:00:00.000Z";
    const fallbackEpoch = Math.floor(Date.parse(retrievedAt) / 1000) + 3;
    const { posts } = normalizeCkelepelResults(
      {
        status: "ok",
        results: [
          {
            id: "abc-3",
            text: "Need a website",
            taken_at: fallbackEpoch,
          },
        ],
      },
      retrievedAt,
    );
    assert.equal(posts.length, 1);
    assert.equal(posts[0].publishedAt, null);
  });

  it("rejects malformed required fields safely with diagnostics (TC-007)", () => {
    const rawPayload = "RAW_SECRET_PROVIDER_PAYLOAD_123";
    const { posts, diagnostics } = normalizeCkelepelResults(
      {
        status: "ok",
        results: [
          null,
          "not-an-object",
          { id: "missing-text", user: { username: "x" } },
          { caption: "missing id" },
          { id: "valid-1", text: "Need a website for my bakery" },
          { id: {}, text: 42 },
        ],
      },
      "2026-12-23T10:00:00.000Z",
    );
    assert.equal(posts.length, 1);
    assert.equal(posts[0].externalPostId, "valid-1");
    assert.equal(diagnostics.length, 5);
    assert.ok(diagnostics.every((item) => item.code === "malformed_record"));
    assert.deepEqual(
      diagnostics.map((item) => item.index),
      [0, 1, 2, 3, 5],
    );
    assert.equal(JSON.stringify(diagnostics).includes(rawPayload), false);
    for (const item of diagnostics) {
      assert.ok(item.message.length > 0);
      assert.ok(item.message.length < 200);
    }
  });

  it("deduplicates records and reports duplicate diagnostics (TC-008)", async () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({
        searchThreads: async () => ({
          status: "ok",
          results: [
            { id: "dup", text: "First website version" },
            { id: "dup", text: "Second website version" },
            { id: "other", text: "Another website post" },
          ],
        }),
      }),
    });
    const result = await connector.search({ keywords: ["website"], limit: 1 });
    assert.equal(result.posts.length, 1);
    assert.equal(result.posts[0].externalPostId, "dup");
    assert.equal(result.posts[0].content, "First website version");
    assert.equal(result.hasMore, true);
    assert.ok(
      result.diagnostics?.some((item) => item.code === "duplicate_record"),
    );
  });

  it("drops strict and loose provider posts that mention none of the query terms", async () => {
    const calls: Array<{ strict?: boolean }> = [];
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({
        searchThreads: async (_query, options) => {
          calls.push(options as { strict?: boolean });
          if (options?.strict !== false) {
            return {
              status: "ok",
              results: [
                {
                  id: "unrelated-strict",
                  caption: "Mardi Gras season is basically here already",
                },
              ],
            };
          }
          return {
            status: "ok",
            results: [
              {
                id: "unrelated-strict",
                caption: "Mardi Gras season is basically here already",
              },
              {
                id: "related-loose",
                caption: "Need a website for my bakery",
              },
            ],
          };
        },
      }),
    });
    const result = await connector.search({ keywords: ["website"], limit: 5 });
    assert.deepEqual(calls, [
      { limit: 5, expand: true, strict: true },
      { limit: 5, expand: true, strict: false },
    ]);
    assert.deepEqual(
      result.posts.map((post) => post.externalPostId),
      ["related-loose"],
    );
  });

  it("rejects non-ok provider responses and unexpected shapes safely", () => {
    assert.throws(
      () => normalizeCkelepelResults({ status: "error", results: [] }, "t"),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "provider_error",
    );
    assert.throws(
      () => normalizeCkelepelResults({ status: "ok", results: "nope" }, "t"),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "invalid_response",
    );
    assert.throws(
      () => normalizeCkelepelResults(null, "t"),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "invalid_response",
    );
  });

  it("returns a safe error when the package lacks searchThreads", async () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({}),
    });
    await assert.rejects(
      connector.search({ keywords: ["website"], limit: 5 }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "not_configured",
    );
  });

  it("maps provider exceptions without leaking raw details", async () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      loader: async () => ({
        searchThreads: async () => {
          throw new Error("RAW_PROVIDER_SECRET_STACK");
        },
      }),
    });
    await assert.rejects(
      connector.search({ keywords: ["website"], limit: 5 }),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "provider_error" &&
        !error.message.includes("RAW_PROVIDER_SECRET_STACK"),
    );
  });

  it("times out safely when the provider hangs (TC-011)", async () => {
    const connector = new CkelepelThreadsConnector({
      gate: () => gateState(true, true, "REV-1"),
      timeoutMs: 20,
      loader: async () => ({
        searchThreads: () => new Promise(() => undefined),
      }),
    });
    await assert.rejects(
      connector.search({ keywords: ["website"], limit: 5 }),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "timeout",
    );
  });
});
