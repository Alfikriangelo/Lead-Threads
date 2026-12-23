import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ApiError,
  handleRouteError,
  jsonError,
  jsonSuccess,
  readJsonBody,
  unauthorizedResponse,
} from "@/lib/api";
import { AiError } from "@/lib/ai/errors";
import { ConnectorError } from "@/lib/connectors/types";

async function readError(response: Response) {
  const body = (await response.json()) as {
    success: boolean;
    error: { code: string; message: string; requestId?: string };
  };
  assert.equal(body.success, false);
  assert.ok(body.error.message.length > 0);
  assert.ok(body.error.requestId);
  return { status: response.status, body };
}

describe("API envelopes", () => {
  it("wraps success payloads in { success: true, data }", async () => {
    const response = jsonSuccess({ lead: { id: "lead-1" } }, 201);
    assert.equal(response.status, 201);
    const body = await response.json();
    assert.deepEqual(body, { success: true, data: { lead: { id: "lead-1" } } });
  });

  it("wraps errors with code, message, and requestId", async () => {
    const response = jsonError("NOT_FOUND", "Missing.", 404);
    const { status, body } = await readError(response);
    assert.equal(status, 404);
    assert.equal(body.error.code, "NOT_FOUND");
    assert.equal(body.error.message, "Missing.");
  });

  it("returns 401 UNAUTHENTICATED for missing sessions (TC-001)", async () => {
    const { status, body } = await readError(unauthorizedResponse());
    assert.equal(status, 401);
    assert.equal(body.error.code, "UNAUTHENTICATED");
  });

  it("rejects invalid JSON bodies with a safe API error", async () => {
    const request = new Request("https://example.test/api/search", {
      method: "POST",
      body: "{not-json",
    });
    await assert.rejects(
      readJsonBody(request),
      (error: unknown) =>
        error instanceof ApiError &&
        error.code === "INVALID_JSON" &&
        error.status === 400,
    );
  });
});

describe("route error mapping", () => {
  it("maps every connector error code to the PRD status and code", async () => {
    const cases: Array<[ConstructorParameters<typeof ConnectorError>[0], number, string]> = [
      ["invalid_request", 400, "INVALID_SEARCH_REQUEST"],
      ["disabled", 409, "SOURCE_DISABLED"],
      ["not_configured", 409, "SOURCE_DISABLED"],
      ["not_authorized", 403, "SOURCE_NOT_AUTHORIZED"],
      ["not_connected", 403, "SOURCE_NOT_AUTHORIZED"],
      ["token_expired", 403, "SOURCE_NOT_AUTHORIZED"],
      ["rate_limited", 429, "RATE_LIMITED"],
      ["timeout", 504, "SOURCE_TIMEOUT"],
      ["unsupported", 422, "UNSUPPORTED_FILTER"],
      ["provider_error", 502, "SOURCE_PROVIDER_ERROR"],
      ["invalid_response", 502, "SOURCE_PROVIDER_ERROR"],
    ];
    for (const [code, status, apiCode] of cases) {
      const { status: actualStatus, body } = await readError(
        handleRouteError(new ConnectorError(code, "Safe message.")),
      );
      assert.equal(actualStatus, status, code);
      assert.equal(body.error.code, apiCode, code);
    }
  });

  it("maps AI errors to safe codes and statuses", async () => {
    const cases: Array<[ConstructorParameters<typeof AiError>[0], number, string]> = [
      ["timeout", 504, "AI_TIMEOUT"],
      ["rate_limit", 429, "RATE_LIMITED"],
      ["auth", 503, "AI_UNAVAILABLE"],
      ["not_configured", 503, "AI_UNAVAILABLE"],
      ["invalid_response", 502, "AI_PROVIDER_ERROR"],
      ["provider_error", 502, "AI_PROVIDER_ERROR"],
    ];
    for (const [code, status, apiCode] of cases) {
      const { status: actualStatus, body } = await readError(
        handleRouteError(new AiError(code, "Safe AI message.")),
      );
      assert.equal(actualStatus, status, code);
      assert.equal(body.error.code, apiCode, code);
    }
  });

  it("preserves ApiError status and hides unexpected internals (TC-017)", async () => {
    const api = await readError(
      handleRouteError(new ApiError("NOT_FOUND", "Lead not found.", 404)),
    );
    assert.equal(api.status, 404);
    assert.equal(api.body.error.code, "NOT_FOUND");

    const originalError = console.error;
    const logged: unknown[][] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const response = await handleRouteError(
        new Error("INTERNAL_SECRET_VALUE_123"),
      );
      const body = (await response.json()) as {
        error: { code: string; message: string };
      };
      assert.equal(response.status, 500);
      assert.equal(body.error.code, "INTERNAL_ERROR");
      assert.equal(
        JSON.stringify(body).includes("INTERNAL_SECRET_VALUE_123"),
        false,
      );
      assert.equal(logged.length, 1);
    } finally {
      console.error = originalError;
    }
  });
});
