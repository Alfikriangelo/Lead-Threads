import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { GET, POST } from "@/app/api/cron/learn/route";

function makeRequest(options: {
  secret?: string | null;
  header?: "authorization" | "x-cron-secret" | "none";
  method?: "GET" | "POST";
}): Request {
  const headers: Record<string, string> = {};
  if (options.secret && options.header !== "none" && options.header) {
    const key = options.header;
    const value =
      key === "authorization"
        ? `Bearer ${options.secret}`
        : options.secret;
    headers[key as "authorization" | "x-cron-secret"] = value;
  }
  return new Request("http://localhost/api/cron/learn", {
    method: options.method ?? "GET",
    headers,
  });
}

async function statusAndBody(request: Request): Promise<{ status: number; body: unknown }> {
  const response = await (request.method === "POST" ? POST(request) : GET(request));
  const body = await response.json();
  return { status: response.status, body };
}

describe("cron learn route", () => {
  const originalSecret = process.env.CRON_SECRET;

  after(() => {
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
  });

  it("returns 503 when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    const { status, body } = await statusAndBody(makeRequest({}));
    assert.equal(status, 503);
    assert.equal((body as { error?: { code?: string } }).error?.code, "CRON_NOT_CONFIGURED");
  });

  it("returns 401 with no credentials when secret is configured", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const { status } = await statusAndBody(makeRequest({ header: "none" }));
    assert.equal(status, 401);
  });

  it("returns 401 with wrong Bearer secret", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const { status } = await statusAndBody(makeRequest({ secret: "wrong-secret", header: "authorization" }));
    assert.equal(status, 401);
  });

  it("returns 401 with wrong x-cron-secret header", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const { status } = await statusAndBody(makeRequest({ secret: "wrong-secret", header: "x-cron-secret" }));
    assert.equal(status, 401);
  });

  it("returns 200 with valid Bearer secret and runs learning", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const { status, body } = await statusAndBody(
      makeRequest({ secret: "test-secret-123", header: "authorization" }),
    );
    assert.equal(status, 200);
    const summary = (body as { success?: boolean; data?: { usersChecked?: number; usersLearned?: number } }).data;
    assert.ok(summary);
    assert.equal(summary!.usersChecked, 0);
    assert.equal(summary!.usersLearned, 0);
  });

  it("returns 200 with valid x-cron-secret header (POST)", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const { status } = await statusAndBody(
      makeRequest({ secret: "test-secret-123", header: "x-cron-secret", method: "POST" }),
    );
    assert.equal(status, 200);
  });
});
