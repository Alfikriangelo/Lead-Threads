import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { ApiError } from "@/lib/api";
import { ConnectorError } from "@/lib/connectors/types";
import { runSearch } from "@/lib/services/search";
import { getStore } from "@/lib/store";
import { searchSchema } from "@/lib/validation";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-search-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  process.env.GROQ_API_KEY = " ";
  delete process.env.THREADS_CKELEPEL_ENABLED;
  delete process.env.THREADS_CKELEPEL_AUTHORIZATION_STATUS;
  delete process.env.THREADS_CKELEPEL_REVIEW_REFERENCE;
  delete process.env.THREADS_META_API_ENABLED;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

describe("search orchestration", () => {
  it("runs multi-keyword demo search, analyzes with the heuristic, and records history", async () => {
    const input = searchSchema.parse({
      keywords: ["web app", "online store"],
      source: "mock",
      limit: 4,
    });
    const outcome = await runSearch("search-user-1", input);

    assert.equal(outcome.source, "demo");
    assert.equal(outcome.status, "completed");
    assert.ok(outcome.items.length > 0);
    assert.ok(outcome.items.length <= 4);
    assert.ok(outcome.note && /sample dataset/i.test(outcome.note));
    for (const item of outcome.items) {
      assert.equal(item.post.source, "demo");
      assert.ok(item.post.retrievedAt?.endsWith("Z"));
      assert.ok(item.analysis);
      assert.equal(item.analysis.modelProvider, "demo-heuristic");
      assert.equal(item.analysis.modelName, "heuristic");
      assert.equal(item.analysis.promptVersion, "v2.2");
      assert.equal(item.analysisError, null);
      assert.equal(item.leadId, null);
    }
    assert.equal(outcome.history.userId, "search-user-1");
    assert.equal(outcome.history.dataSource, "demo");
    assert.equal(outcome.history.keyword, "web app, online store");
    assert.deepEqual(outcome.history.parameters.keywords, [
      "web app",
      "online store",
    ]);
    assert.equal(outcome.history.parameters.limit, 4);
    assert.equal(outcome.history.parameters.analyze, true);
    assert.equal(outcome.history.resultCount, outcome.items.length);
    assert.ok(outcome.history.completedAt?.endsWith("Z"));

    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-1", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].id, outcome.history.id);
  });

  it("skips AI analysis when analyze is false", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "demo",
      limit: 2,
      analyze: false,
    });
    const outcome = await runSearch("search-user-2", input);
    assert.ok(outcome.items.length > 0);
    assert.equal(outcome.status, "completed");
    for (const item of outcome.items) {
      assert.equal(item.analysis, null);
      assert.equal(item.analysisError, null);
    }
    assert.equal(outcome.history.parameters.analyze, false);
  });

  it("reuses the same post record across repeated searches (TC-008)", async () => {
    const input = searchSchema.parse({
      keywords: ["web app"],
      source: "demo",
      limit: 2,
      analyze: false,
    });
    const first = await runSearch("search-user-3", input);
    const second = await runSearch("search-user-3", input);
    assert.deepEqual(
      second.items.map((item) => item.post.id),
      first.items.map((item) => item.post.id),
    );
  });

  it("rejects date filters for sources without date support and records failure", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "ckelepel_threads",
      limit: 5,
      dateFrom: "2026-01-01",
    });
    await assert.rejects(
      runSearch("search-user-4", input),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "UNSUPPORTED_FILTER" &&
        error.status === 422,
    );
    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-4", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].status, "failed");
    assert.equal(history[0].errorCode, "UNSUPPORTED_FILTER");
    assert.equal(history[0].parameters.dateFrom, "2026-01-01");
  });

  it("blocks disabled third-party sources and records a safe error code", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "ckelepel_threads",
      limit: 5,
    });
    await assert.rejects(
      runSearch("search-user-5", input),
      (error: unknown) =>
        error instanceof ConnectorError &&
        error.code === "disabled" &&
        !error.message.includes("REV-"),
    );
    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-5", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].status, "failed");
    assert.equal(history[0].errorCode, "SOURCE_DISABLED");
    assert.equal(history[0].resultCount, 0);
  });

  it("rejects the optional Meta Threads API source while it is disabled", async () => {
    const input = searchSchema.parse({
      keywords: ["website"],
      source: "threads_authorized_api",
      limit: 2,
    });
    await assert.rejects(
      runSearch("search-user-5b", input),
      (error: unknown) =>
        error instanceof ConnectorError && error.code === "disabled",
    );
    const history = await getStore().then((store) =>
      store.listSearchHistory("search-user-5b", 10, 0),
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].status, "failed");
    assert.equal(history[0].errorCode, "SOURCE_DISABLED");
    assert.ok(/Threads \(ckelepel\)/.test(history[0].errorMessage ?? ""));
  });

  it("keeps posts with null analysis and marks partial when AI fails (TC-009)", async () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = "test-key";
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "{bad json" } }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    try {
      const input = searchSchema.parse({
        keywords: ["web app"],
        source: "demo",
        limit: 1,
      });
      const outcome = await runSearch("search-user-6", input);
      assert.equal(outcome.items.length, 1);
      assert.equal(outcome.items[0].analysis, null);
      assert.ok(outcome.items[0].analysisError);
      assert.equal(outcome.status, "partial");
      assert.equal(outcome.history.status, "partial");
      assert.equal(outcome.history.resultCount, 1);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalKey === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = originalKey;
    }
  });
});
