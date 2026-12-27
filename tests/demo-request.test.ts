import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDemoRequestEmail,
  sendDemoRequestNotification,
} from "@/lib/services/demo-requests";

const input = {
  fullName: "Siti <Rahma>",
  email: "siti@example.com",
  company: "Kopi & Kita",
  message: "Ingin mencoba fitur lead lokal.\nBaris kedua.",
};

describe("demo request email", () => {
  it("builds a safe owner notification with all requester details", () => {
    const content = buildDemoRequestEmail(input, new Date("2026-12-27T08:00:00.000Z"));
    assert.equal(content.subject, "New demo request: Siti <Rahma> (Kopi & Kita)");
    assert.match(content.text, /Name: Siti <Rahma>/);
    assert.match(content.text, /Email: siti@example\.com/);
    assert.match(content.text, /Company or workspace: Kopi & Kita/);
    assert.match(content.text, /2026-12-27T08:00:00\.000Z/);
    assert.match(content.text, /Ingin mencoba fitur lead lokal\./);
    assert.match(content.html, /Siti &lt;Rahma&gt;/);
    assert.match(content.html, /Kopi &amp; Kita/);
    assert.doesNotMatch(content.html, /<Rahma>/);
  });

  it("sends through Resend when an API key is configured", async () => {
    let request: Request | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      request = new Request(String(url), init);
      return new Response(JSON.stringify({ id: "email-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const result = await sendDemoRequestNotification(input, {
      fetchImpl,
      resendApiKey: "test-resend-key",
      fromEmail: "Threads Lead Finder <hello@example.com>",
      toEmail: "owner@example.com",
      now: new Date("2026-12-27T08:00:00.000Z"),
    });

    assert.deepEqual(result, { ok: true, provider: "resend" });
    assert.ok(request);
    assert.equal(request.url, "https://api.resend.com/emails");
    assert.equal(request.method, "POST");
    assert.equal(request.headers.get("authorization"), "Bearer test-resend-key");
    const body = (await request.json()) as Record<string, unknown>;
    assert.equal(body.from, "Threads Lead Finder <hello@example.com>");
    assert.deepEqual(body.to, ["owner@example.com"]);
    assert.equal(body.reply_to, "siti@example.com");
    assert.match(String(body.subject), /New demo request: Siti <Rahma>/);
    assert.match(String(body.text), /siti@example\.com/);
    assert.match(String(body.html), /Kopi &amp; Kita/);
  });

  it("falls back to FormSubmit when no Resend key is configured", async () => {
    let request: Request | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      request = new Request(String(url), init);
      return new Response(JSON.stringify({ success: "true" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const result = await sendDemoRequestNotification(input, {
      fetchImpl,
      resendApiKey: null,
      formsubmitToken: null,
      toEmail: "owner@example.com",
      origin: "https://lead-threads.example/",
      now: new Date("2026-12-27T08:00:00.000Z"),
    });

    assert.deepEqual(result, { ok: true, provider: "formsubmit" });
    assert.ok(request);
    assert.equal(
      request.url,
      "https://formsubmit.co/ajax/owner%40example.com",
    );
    assert.equal(request.headers.get("origin"), "https://lead-threads.example");
    assert.equal(
      request.headers.get("referer"),
      "https://lead-threads.example/request-demo",
    );
    const body = (await request.json()) as Record<string, unknown>;
    assert.equal(body.name, "Siti <Rahma>");
    assert.equal(body.email, "siti@example.com");
    assert.equal(body._replyto, "siti@example.com");
    assert.equal(body._captcha, "false");
    assert.equal(body._url, "https://lead-threads.example/request-demo");
    assert.match(String(body._subject), /New demo request/);
    assert.match(String(body.message), /Ingin mencoba fitur lead lokal/);
  });

  it("uses the FormSubmit alias token instead of the recipient email when set", async () => {
    let request: Request | undefined;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      request = new Request(String(url), init);
      return new Response(JSON.stringify({ success: "true" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const result = await sendDemoRequestNotification(input, {
      fetchImpl,
      resendApiKey: null,
      formsubmitToken: "alias-token-123",
      toEmail: "alfikriwork@gmail.com",
      origin: "https://lead-threads.example",
    });

    assert.deepEqual(result, { ok: true, provider: "formsubmit" });
    assert.ok(request);
    assert.equal(
      request.url,
      "https://formsubmit.co/ajax/alias-token-123",
    );
    assert.ok(!request.url.includes("alfikriwork"));
  });

  it("returns safe errors without leaking secrets when delivery fails", async () => {
    const fetchImpl = (async () =>
      new Response("provider failure detail", { status: 500 })) as typeof fetch;
    const result = await sendDemoRequestNotification(input, {
      fetchImpl,
      resendApiKey: "super-secret-key",
      toEmail: "owner@example.com",
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.match(result.error, /alfikriwork@gmail\.com/);
      assert.doesNotMatch(result.error, /super-secret-key/);
      assert.doesNotMatch(result.error, /provider failure detail/);
    }

    const formFailure = await sendDemoRequestNotification(input, {
      fetchImpl: (async () =>
        new Response(JSON.stringify({ success: "false", message: "invalid" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch,
      resendApiKey: null,
      formsubmitToken: null,
      toEmail: "owner@example.com",
    });
    assert.equal(formFailure.ok, false);
    if (!formFailure.ok) {
      assert.doesNotMatch(formFailure.error, /invalid/);
      assert.match(formFailure.error, /alfikriwork@gmail\.com/);
    }

    const activationFailure = await sendDemoRequestNotification(input, {
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            success: "false",
            message:
              "This form needs Activation. We've sent you an email containing an 'Activate Form' link.",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        )) as typeof fetch,
      resendApiKey: null,
      formsubmitToken: null,
      toEmail: "owner@example.com",
    });
    assert.equal(activationFailure.ok, false);
    if (!activationFailure.ok) {
      assert.match(activationFailure.error, /activation/i);
      assert.match(activationFailure.error, /owner@example\.com/);
    }

    const networkFailure = await sendDemoRequestNotification(input, {
      fetchImpl: (async () => {
        throw new Error("network down");
      }) as typeof fetch,
      resendApiKey: null,
      formsubmitToken: null,
      toEmail: "owner@example.com",
    });
    assert.equal(networkFailure.ok, false);
  });
});
