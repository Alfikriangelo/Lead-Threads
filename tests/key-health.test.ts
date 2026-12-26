import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { analyzeWithGroq } from "@/lib/ai/groq";
import {
  getGroqKeyHealthSnapshot,
  groqKeyFingerprint,
  markGroqKeyAuthFailed,
  markGroqKeyProviderError,
  markGroqKeyRateLimited,
  markGroqKeySuccess,
  orderGroqKeysByHealth,
  resetGroqKeyHealth,
} from "@/lib/ai/key-health";

beforeEach(() => {
  resetGroqKeyHealth();
});

function validRawAnalysis() {
  return {
    is_relevant: true,
    category: "Website Development Needed",
    post_intent: "needs_service",
    topics: ["website"],
    intent: "Needs a new business website",
    business_context: "A local bakery",
    requirements: ["Menu page"],
    intent_score: 80,
    relevance_score: 85,
    specificity_score: 70,
    opportunity_score: 75,
    explanation: "The author asks for help building a website.",
    suggested_reply: "Happy to help with your bakery website.",
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chatResponse(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

describe("Groq key health tracking", () => {
  it("hashes keys into short non-reversible fingerprints", () => {
    const fingerprint = groqKeyFingerprint("gsk_secret_key_one");
    assert.match(fingerprint, /^[0-9a-f]{16}$/);
    assert.equal(fingerprint, groqKeyFingerprint("gsk_secret_key_one"));
    assert.notEqual(fingerprint, groqKeyFingerprint("gsk_secret_key_two"));
    assert.equal(fingerprint.includes("gsk_secret"), false);
  });

  it("orders healthy keys in configured order and cooldown keys by earliest recovery", () => {
    const now = Date.parse("2026-12-27T10:00:00.000Z");
    const keys = ["key-a", "key-b", "key-c", "key-d"];
    assert.deepEqual(orderGroqKeysByHealth(keys, now), keys);

    markGroqKeyRateLimited("key-b", 10_000, now);
    // Healthy keys keep their configured order; the cooling key moves last.
    assert.deepEqual(orderGroqKeysByHealth(keys, now), [
      "key-a",
      "key-c",
      "key-d",
      "key-b",
    ]);
    assert.deepEqual(orderGroqKeysByHealth(keys, now + 9_999), [
      "key-a",
      "key-c",
      "key-d",
      "key-b",
    ]);
    // Once the cooldown elapses the key returns to its configured slot.
    assert.deepEqual(orderGroqKeysByHealth(keys, now + 10_000), keys);

    markGroqKeyRateLimited("key-a", 5_000, now);
    markGroqKeyRateLimited("key-c", 30_000, now);
    // Healthy keys come first; unhealthy keys follow by earliest recovery.
    assert.deepEqual(orderGroqKeysByHealth(keys, now + 1_000), [
      "key-d",
      "key-a",
      "key-b",
      "key-c",
    ]);
    // A success clears cooldown immediately.
    markGroqKeySuccess("key-a", 200, now + 2_000);
    assert.deepEqual(orderGroqKeysByHealth(keys, now + 2_000), [
      "key-a",
      "key-d",
      "key-b",
      "key-c",
    ]);
  });

  it("marks auth failures and falls back through earliest-expiring keys", () => {
    const now = Date.parse("2026-12-27T10:00:00.000Z");
    const keys = ["key-a", "key-b", "key-c"];
    markGroqKeyAuthFailed("key-c", now);
    markGroqKeyRateLimited("key-a", 4_000, now);

    const snapshot = getGroqKeyHealthSnapshot(keys, now + 1_000);
    assert.equal(snapshot.configuredKeys, 3);
    assert.equal(snapshot.healthyKeys, 1);
    assert.equal(snapshot.coolingDownKeys, 1);
    assert.equal(snapshot.authFailedKeys, 1);
    assert.deepEqual(
      snapshot.keys.map((key) => [key.label, key.state]),
      [
        ["key-1", "cooldown"],
        ["key-2", "healthy"],
        ["key-3", "auth_failed"],
      ],
    );
    assert.equal(snapshot.keys[0].cooldownRemainingMs, 3_000);
    assert.ok(snapshot.keys[0].cooldownUntil);
    assert.equal(snapshot.keys[1].cooldownUntil, null);
    assert.equal(snapshot.keys[2].failures, 1);
    assert.equal(snapshot.keys[2].lastStatus, 401);
    assert.deepEqual(orderGroqKeysByHealth(keys, now + 1_000), [
      "key-b",
      "key-a",
      "key-c",
    ]);

    // Serialized monitoring data never contains raw keys.
    const serialized = JSON.stringify(snapshot);
    for (const key of keys) {
      assert.equal(serialized.includes(key), false);
    }
    assert.ok(serialized.includes(groqKeyFingerprint("key-a")));

    // Auth cooldown expires after ten minutes.
    const recovered = getGroqKeyHealthSnapshot(keys, now + 10 * 60_000);
    assert.equal(recovered.authFailedKeys, 0);
    assert.equal(recovered.keys[2].state, "healthy");

    // A later success clears an auth-failed state too.
    markGroqKeyAuthFailed("key-b", now);
    markGroqKeySuccess("key-b", 200, now + 1_000);
    assert.equal(
      getGroqKeyHealthSnapshot(keys, now + 1_000).keys[1].state,
      "healthy",
    );
  });

  it("bounds retry-after windows and exponential backoff", () => {
    const now = Date.parse("2026-12-27T10:00:00.000Z");
    markGroqKeyRateLimited("backoff", null, now);
    let snapshot = getGroqKeyHealthSnapshot(["backoff"], now);
    assert.equal(snapshot.keys[0].cooldownRemainingMs, 60_000);

    // Repeated limits double the backoff up to the 2 minute cap.
    markGroqKeyRateLimited("backoff", null, now);
    snapshot = getGroqKeyHealthSnapshot(["backoff"], now);
    assert.equal(snapshot.keys[0].cooldownRemainingMs, 120_000);
    markGroqKeyRateLimited("backoff", null, now);
    snapshot = getGroqKeyHealthSnapshot(["backoff"], now);
    assert.equal(snapshot.keys[0].cooldownRemainingMs, 120_000);

    markGroqKeyRateLimited("short", 250, now);
    snapshot = getGroqKeyHealthSnapshot(["short"], now);
    assert.equal(snapshot.keys[0].cooldownRemainingMs, 1_000);

    markGroqKeyRateLimited("long", 999_999, now);
    snapshot = getGroqKeyHealthSnapshot(["long"], now);
    assert.equal(snapshot.keys[0].cooldownRemainingMs, 120_000);

    markGroqKeyProviderError("provider-403", 403, now);
    markGroqKeyProviderError("provider-500", 500, now);
    snapshot = getGroqKeyHealthSnapshot(
      ["provider-403", "provider-500"],
      now + 1_000,
    );
    assert.deepEqual(
      snapshot.keys.map((key) => [key.state, key.lastStatus]),
      [
        ["auth_failed", 403],
        ["healthy", 500],
      ],
    );
  });

  it("labels dynamically discovered keys when no configured list is passed", () => {
    const now = Date.parse("2026-12-27T10:00:00.000Z");
    markGroqKeySuccess("only-key", 200, now);
    const snapshot = getGroqKeyHealthSnapshot(undefined, now);
    assert.equal(snapshot.configuredKeys, 0);
    assert.equal(snapshot.keys.length, 1);
    assert.equal(snapshot.keys[0].label, "key-1");
    assert.equal(snapshot.keys[0].fingerprint, groqKeyFingerprint("only-key"));
    assert.equal(JSON.stringify(snapshot).includes("only-key"), false);
  });
});

describe("Groq key health failover integration", () => {
  it("rotates immediately on 429, honors Retry-After, and prefers the healthy key next time", async () => {
    const authorizations: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const headers = init?.headers as Record<string, string>;
      authorizations.push(headers.Authorization);
      if (headers.Authorization === "Bearer key-a") {
        return jsonResponse(
          { error: { message: "rate limit" } },
          429,
        );
      }
      return chatResponse(JSON.stringify(validRawAnalysis()));
    };

    const result = await analyzeWithGroq(
      { content: "Need a website" },
      ["key-a", "key-b"],
      "model-a",
      { fetchImpl, timeoutMs: 2000, rateLimiter: null },
    );
    assert.equal(result.is_relevant, true);
    assert.deepEqual(authorizations, ["Bearer key-a", "Bearer key-b"]);

    const snapshot = getGroqKeyHealthSnapshot(["key-a", "key-b"]);
    assert.equal(snapshot.keys[0].state, "cooldown");
    assert.equal(snapshot.keys[1].state, "healthy");
    assert.equal(snapshot.keys[1].successes, 1);

    // The next call starts with the healthy key even though key-a is first
    // in configuration order.
    const secondAuth: string[] = [];
    const secondFetch: typeof fetch = async (_input, init) => {
      const headers = init?.headers as Record<string, string>;
      secondAuth.push(headers.Authorization);
      return chatResponse(JSON.stringify(validRawAnalysis()));
    };
    await analyzeWithGroq(
      { content: "Need another website" },
      ["key-a", "key-b"],
      "model-a",
      { fetchImpl: secondFetch, timeoutMs: 2000, rateLimiter: null },
    );
    assert.deepEqual(secondAuth, ["Bearer key-b"]);
  });

  it("marks auth-rejected keys and rotates to the next healthy key", async () => {
    const authorizations: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const headers = init?.headers as Record<string, string>;
      authorizations.push(headers.Authorization);
      if (headers.Authorization === "Bearer key-a") {
        return jsonResponse({ error: { message: "unauthorized" } }, 401);
      }
      return chatResponse(JSON.stringify(validRawAnalysis()));
    };

    const result = await analyzeWithGroq(
      { content: "Need a website" },
      ["key-a", "key-b", "key-c"],
      "model-a",
      { fetchImpl, timeoutMs: 2000, rateLimiter: null },
    );
    assert.equal(result.is_relevant, true);
    assert.deepEqual(authorizations, ["Bearer key-a", "Bearer key-b"]);
    const snapshot = getGroqKeyHealthSnapshot(["key-a", "key-b", "key-c"]);
    assert.deepEqual(
      snapshot.keys.map((key) => key.state),
      ["auth_failed", "healthy", "healthy"],
    );
    assert.equal(snapshot.keys[0].lastStatus, 401);
  });
});
