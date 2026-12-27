import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  DEFAULT_THREADS_SCOPES,
  getDemoRequestEmailConfig,
  getGoogleMapsApiKey,
  isGoogleMapsConfigured,
  isMetaThreadsApiEnabled,
  isThreadsConfigured,
} from "@/lib/env";

const ENV_KEYS = [
  "THREADS_META_API_ENABLED",
  "THREADS_APP_ID",
  "THREADS_APP_SECRET",
  "TOKEN_ENCRYPTION_KEY",
  "GOOGLE_MAPS_API",
  "RESEND_API_KEY",
  "DEMO_REQUEST_FROM_EMAIL",
  "DEMO_REQUEST_TO_EMAIL",
  "DEMO_REQUEST_FORMSUBMIT_TOKEN",
] as const;

function setEnv(values: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  for (const key of ENV_KEYS) {
    const value = values[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

afterEach(() => {
  setEnv({});
});

describe("Meta Threads API feature flag", () => {
  it("is disabled by default even when legacy app credentials are present", () => {
    setEnv({
      THREADS_APP_ID: "app-id",
      THREADS_APP_SECRET: "app-secret",
      TOKEN_ENCRYPTION_KEY: "encryption-key",
    });
    assert.equal(isMetaThreadsApiEnabled(), false);
    assert.equal(isThreadsConfigured(), false);
  });

  it("requests publish and reply-read permissions by default", () => {
    assert.equal(
      DEFAULT_THREADS_SCOPES,
      "threads_basic,threads_keyword_search,threads_content_publish,threads_read_replies",
    );
  });

  it("requires both the explicit flag and complete credentials", () => {
    setEnv({
      THREADS_META_API_ENABLED: "true",
      THREADS_APP_ID: "app-id",
      THREADS_APP_SECRET: "app-secret",
      TOKEN_ENCRYPTION_KEY: "encryption-key",
    });
    assert.equal(isThreadsConfigured(), true);
    setEnv({
      THREADS_META_API_ENABLED: "true",
      THREADS_APP_ID: "app-id",
    });
    assert.equal(isThreadsConfigured(), false);
    setEnv({ THREADS_META_API_ENABLED: "yes", THREADS_APP_ID: "app-id", THREADS_APP_SECRET: "secret", TOKEN_ENCRYPTION_KEY: "key" });
    assert.equal(isThreadsConfigured(), false);
  });
});

describe("Google Maps configuration", () => {
  it("reads GOOGLE_MAPS_API without exposing an empty key", () => {
    setEnv({});
    assert.equal(getGoogleMapsApiKey(), undefined);
    assert.equal(isGoogleMapsConfigured(), false);
    setEnv({ GOOGLE_MAPS_API: "  " });
    assert.equal(isGoogleMapsConfigured(), false);
    setEnv({ GOOGLE_MAPS_API: " test-maps-key " });
    assert.equal(getGoogleMapsApiKey(), "test-maps-key");
    assert.equal(isGoogleMapsConfigured(), true);
  });
});

describe("Demo request email configuration", () => {
  it("defaults to the owner mailbox and supports overrides", () => {
    setEnv({});
    assert.deepEqual(getDemoRequestEmailConfig(), {
      toEmail: "alfikriwork@gmail.com",
      fromEmail: "Threads Lead Finder <onboarding@resend.dev>",
      resendApiKey: undefined,
      formsubmitToken: undefined,
    });
    setEnv({
      RESEND_API_KEY: " re_123 ",
      DEMO_REQUEST_FROM_EMAIL: " hello@example.com ",
      DEMO_REQUEST_TO_EMAIL: " owner@example.com ",
      DEMO_REQUEST_FORMSUBMIT_TOKEN: " abcdef1234567890 ",
    });
    assert.deepEqual(getDemoRequestEmailConfig(), {
      toEmail: "owner@example.com",
      fromEmail: "hello@example.com",
      resendApiKey: "re_123",
      formsubmitToken: "abcdef1234567890",
    });
  });
});
