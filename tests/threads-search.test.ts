import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ThreadsConnector } from "@/lib/connectors/threads";
import {
  getQuickSearchDateRange,
  getWibDateString,
} from "@/lib/search-date-range";

const ENV_KEYS = [
  "THREADS_META_API_ENABLED",
  "THREADS_APP_ID",
  "THREADS_APP_SECRET",
  "TOKEN_ENCRYPTION_KEY",
] as const;
const originalFetch = globalThis.fetch;

function setMetaEnv(): void {
  process.env.THREADS_META_API_ENABLED = "true";
  process.env.THREADS_APP_ID = "app-id";
  process.env.THREADS_APP_SECRET = "app-secret";
  process.env.TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString("base64");
}

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function wibUnixSeconds(date: string, endOfDay: boolean): number {
  const suffix = endOfDay
    ? "T23:59:59.999+07:00"
    : "T00:00:00.000+07:00";
  return Math.floor(Date.parse(`${date}${suffix}`) / 1000);
}

beforeEach(() => {
  setMetaEnv();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of ENV_KEYS) delete process.env[key];
});

describe("Meta Threads keyword search date range", () => {
  it("clamps until to now when the range ends today in WIB", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return jsonResponse({ data: [] });
    }) as typeof fetch;

    const now = new Date();
    const today = getWibDateString(now);
    const { dateFrom } = getQuickSearchDateRange("1w", now);
    const earliestAccepted = Math.floor(Date.now() / 1000);
    const outcome = await new ThreadsConnector().search({
      keywords: ["website"],
      limit: 5,
      dateFrom,
      dateTo: today,
      accessToken: "access-token",
    });
    const latestAccepted = Math.floor(Date.now() / 1000);

    assert.equal(outcome.posts.length, 0);
    assert.equal(requestedUrls.length, 1);
    const params = new URL(requestedUrls[0]).searchParams;
    const until = Number(params.get("until"));
    assert.ok(Number.isInteger(until));
    assert.ok(until >= earliestAccepted);
    assert.ok(until <= latestAccepted);
    assert.notEqual(until, wibUnixSeconds(today, true));
    assert.equal(
      Number(params.get("since")),
      wibUnixSeconds(dateFrom, false),
    );
  });

  it("keeps the WIB end-of-day until for a past date", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return jsonResponse({ data: [] });
    }) as typeof fetch;

    const now = new Date();
    const yesterday = getQuickSearchDateRange("24h", now).dateFrom;
    await new ThreadsConnector().search({
      keywords: ["website"],
      limit: 5,
      dateFrom: yesterday,
      dateTo: yesterday,
      accessToken: "access-token",
    });

    assert.equal(requestedUrls.length, 1);
    const params = new URL(requestedUrls[0]).searchParams;
    assert.equal(
      Number(params.get("until")),
      wibUnixSeconds(yesterday, true),
    );
  });
});
