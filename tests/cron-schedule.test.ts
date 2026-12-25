import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  GET as processGET,
  POST as processPOST,
} from "@/app/api/cron/process/route";
import { GET, POST } from "@/app/api/cron/schedule/route";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-cron-schedule-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");

before(async () => {
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  await fs.rm(tempDir, { recursive: true, force: true });
});

after(async () => {
  await fs.rm(tempDir, { recursive: true, force: true });
});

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
  return new Request("http://localhost/api/cron/schedule", {
    method: options.method ?? "GET",
    headers,
  });
}

async function statusAndBody(
  request: Request,
): Promise<{ status: number; body: unknown }> {
  const response = await (request.method === "POST" ? POST(request) : GET(request));
  const body = await response.json();
  return { status: response.status, body };
}

describe("cron schedule route", () => {
  const originalSecret = process.env.CRON_SECRET;

  after(() => {
    if (originalSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = originalSecret;
  });

  it("returns 503 when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    const { status, body } = await statusAndBody(makeRequest({}));
    assert.equal(status, 503);
    assert.equal(
      (body as { error?: { code?: string } }).error?.code,
      "CRON_NOT_CONFIGURED",
    );
  });

  it("returns 401 with missing or wrong credentials", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    assert.equal(
      (await statusAndBody(makeRequest({ header: "none" }))).status,
      401,
    );
    assert.equal(
      (
        await statusAndBody(
          makeRequest({ secret: "wrong-secret", header: "authorization" }),
        )
      ).status,
      401,
    );
    assert.equal(
      (
        await statusAndBody(
          makeRequest({ secret: "wrong-secret", header: "x-cron-secret" }),
        )
      ).status,
      401,
    );
  });

  it("runs the scheduler sweep with valid Bearer auth", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const { status, body } = await statusAndBody(
      makeRequest({ secret: "test-secret-123", header: "authorization" }),
    );
    assert.equal(status, 200);
    const summary = (
      body as {
        success?: boolean;
        data?: {
          schedulesChecked?: number;
          schedulesSucceeded?: number;
          schedulesPartial?: number;
          schedulesFailed?: number;
          totalFetched?: number;
          totalReplied?: number;
          results?: unknown[];
        };
      }
    ).data;
    assert.ok(summary);
    assert.equal(summary!.schedulesChecked, 0);
    assert.equal(summary!.schedulesSucceeded, 0);
    assert.equal(summary!.schedulesPartial, 0);
    assert.equal(summary!.schedulesFailed, 0);
    assert.equal(summary!.totalFetched, 0);
    assert.equal(summary!.totalReplied, 0);
    assert.deepEqual(summary!.results, []);
  });

  it("accepts x-cron-secret header on POST", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const { status } = await statusAndBody(
      makeRequest({
        secret: "test-secret-123",
        header: "x-cron-secret",
        method: "POST",
      }),
    );
    assert.equal(status, 200);
  });

  it("drains scheduled analyses through the queue worker route", async () => {
    process.env.CRON_SECRET = "test-secret-123";
    const request = new Request("http://localhost/api/cron/process", {
      method: "GET",
      headers: { authorization: "Bearer test-secret-123" },
    });
    const response = await processGET(request);
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      success?: boolean;
      data?: {
        schedulesChecked?: number;
        historiesProcessed?: number;
        totalProcessed?: number;
        totalPending?: number;
        totalReplied?: number;
        results?: unknown[];
      };
    };
    const summary = body.data;
    assert.ok(summary);
    assert.equal(summary!.schedulesChecked, 0);
    assert.equal(summary!.historiesProcessed, 0);
    assert.equal(summary!.totalProcessed, 0);
    assert.equal(summary!.totalPending, 0);
    assert.equal(summary!.totalReplied, 0);
    assert.deepEqual(summary!.results, []);

    const unauthorized = await processPOST(
      new Request("http://localhost/api/cron/process", {
        method: "POST",
        headers: { authorization: "Bearer wrong-secret" },
      }),
    );
    assert.equal(unauthorized.status, 401);
  });
});