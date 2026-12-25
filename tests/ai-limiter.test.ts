import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AiRequestLimiter } from "@/lib/ai/limiter";

describe("client-side AI request limiter", () => {
  it("serializes requests, paces them, and enforces the per-minute budget", async () => {
    let now = 0;
    const waits: number[] = [];
    const limiter = new AiRequestLimiter({
      requestsPerMin: 2,
      tokensPerMin: 100,
      minIntervalMs: 10,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });

    await limiter.acquire(40);
    await limiter.acquire(40);
    await limiter.acquire(40);

    // First request is immediate; the second waits for pacing; the third waits
    // for the rolling minute window and the token budget.
    assert.deepEqual(waits, [10, 59990]);
    assert.equal(now, 60000);
  });

  it("waits for the token window before exceeding the token budget", async () => {
    let now = 0;
    const waits: number[] = [];
    const limiter = new AiRequestLimiter({
      requestsPerMin: 10,
      tokensPerMin: 100,
      minIntervalMs: 0,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });

    await limiter.acquire(60);
    await limiter.acquire(60);

    assert.deepEqual(waits, [60000]);
  });

  it("clamps a single oversized estimate to the token budget", async () => {
    let now = 0;
    const waits: number[] = [];
    const limiter = new AiRequestLimiter({
      requestsPerMin: 5,
      tokensPerMin: 100,
      minIntervalMs: 0,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });

    await limiter.acquire(500);
    await limiter.acquire(500);

    assert.deepEqual(waits, [60000]);
  });

  it("declines a request instead of sleeping past the caller deadline", async () => {
    let now = 0;
    const waits: number[] = [];
    const limiter = new AiRequestLimiter({
      requestsPerMin: 1,
      tokensPerMin: 1000,
      minIntervalMs: 0,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });

    assert.equal(await limiter.acquire(100), true);
    assert.equal(await limiter.acquire(100, 30_000), false);
    assert.deepEqual(waits, []);
    assert.equal(now, 0);

    // With enough deadline the same queued request still waits normally.
    assert.equal(await limiter.acquire(100, 65_000), true);
    assert.deepEqual(waits, [60000]);
    assert.equal(now, 60_000);
  });

  it("declines immediately when the deadline has already passed", async () => {
    const now = 10_000;
    let sleeps = 0;
    const limiter = new AiRequestLimiter({
      requestsPerMin: 5,
      tokensPerMin: 1000,
      minIntervalMs: 0,
      now: () => now,
      sleep: async () => {
        sleeps += 1;
      },
    });

    assert.equal(await limiter.acquire(100, 10_000), false);
    assert.equal(sleeps, 0);
  });
});
