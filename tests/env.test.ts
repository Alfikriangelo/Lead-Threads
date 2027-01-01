import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  DEFAULT_ADAPTION_BASE_URL,
  DEFAULT_ADAPTION_MODEL,
  DEFAULT_THREADS_SCOPES,
  getAdaptionConfig,
  getAiProviderConfig,
  getAppMode,
  getDemoRequestEmailConfig,
  getGoogleMapsApiKey,
  getEngineApiOrigin,
  isGoogleMapsConfigured,
  isMetaThreadsApiEnabled,
  isRustEngineMode,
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
  "APP_MODE",
  "RUST_ENGINE_ENABLED",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_URL",
  "NEXT_PUBLIC_SITE_URL",
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "ADAPTION_API_KEY",
  "ADAPTION_API_KEYS",
  "ADAPTION_MODEL",
  "ADAPTION_BASE_URL",
  "ADAPTION_FALLBACK_MODELS",
  "GROQ_API_KEY",
  "GROQ_API_KEYS",
  "GROQ_MODEL",
  "GROQ_FALLBACK_MODELS",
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

describe("Rust engine configuration", () => {
  it("is disabled by default and keeps Supabase/demo mode selection", () => {
    setEnv({});
    assert.equal(isRustEngineMode(), false);
    assert.equal(getEngineApiOrigin(), undefined);
    assert.equal(getAppMode(), "demo");
    setEnv({
      SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_ANON_KEY: "anon-key",
    });
    assert.equal(getAppMode(), "supabase");
  });

  it("derives the same-origin API origin when enabled", () => {
    setEnv({
      RUST_ENGINE_ENABLED: "true",
      VERCEL_PROJECT_PRODUCTION_URL: "lead-threads.vercel.app",
    });
    assert.equal(isRustEngineMode(), true);
    assert.equal(getEngineApiOrigin(), "https://lead-threads.vercel.app");
    assert.equal(getAppMode(), "engine");

    setEnv({
      RUST_ENGINE_ENABLED: "1",
      VERCEL_PROJECT_PRODUCTION_URL: "https://preview.vercel.app/",
      NEXT_PUBLIC_SITE_URL: "https://site.example",
    });
    assert.equal(getEngineApiOrigin(), "https://preview.vercel.app");

    setEnv({
      RUST_ENGINE_ENABLED: "true",
      VERCEL_URL: "abc.vercel.app",
    });
    assert.equal(getEngineApiOrigin(), "https://abc.vercel.app");

    setEnv({
      RUST_ENGINE_ENABLED: "true",
      NEXT_PUBLIC_SITE_URL: "site.example/",
    });
    assert.equal(getEngineApiOrigin(), "https://site.example");

    setEnv({ RUST_ENGINE_ENABLED: "true" });
    assert.equal(getEngineApiOrigin(), "http://localhost:3000");

    setEnv({
      RUST_ENGINE_ENABLED: "true",
      APP_MODE: "demo",
    });
    assert.equal(getAppMode(), "demo");
  });

  it("ignores non-matching engine flags", () => {
    setEnv({ RUST_ENGINE_ENABLED: "yes" });
    assert.equal(isRustEngineMode(), false);
    assert.equal(getEngineApiOrigin(), undefined);
    assert.equal(getAppMode(), "demo");
  });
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

  it("requests publish, insight, and delete permissions by default", () => {
    assert.equal(
      DEFAULT_THREADS_SCOPES,
      "threads_basic,threads_keyword_search,threads_content_publish,threads_read_replies,threads_manage_insights,threads_delete",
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

describe("AI provider configuration", () => {
  it("selects Adaption with glm-5.3-flash and parses Adaption settings", () => {
    setEnv({});
    assert.equal(getAiProviderConfig(), null);

    setEnv({
      ADAPTION_API_KEY: " adaption-primary ",
      ADAPTION_API_KEYS: "adaption-secondary, adaption-primary",
      ADAPTION_BASE_URL: "https://adaption.example/",
    });
    const config = getAdaptionConfig();
    assert.equal(config.model, DEFAULT_ADAPTION_MODEL);
    assert.equal(config.baseUrl, "https://adaption.example");
    assert.deepEqual(config.apiKeys, [
      "adaption-primary",
      "adaption-secondary",
    ]);
    const active = getAiProviderConfig();
    assert.ok(active);
    assert.equal(active.provider, "adaption");
    assert.equal(active.model, "glm-5.3-flash");
    assert.equal(active.baseUrl, "https://adaption.example");
    assert.deepEqual(active.apiKeys, [
      "adaption-primary",
      "adaption-secondary",
    ]);

    setEnv({});
    const defaults = getAdaptionConfig();
    assert.equal(defaults.baseUrl, DEFAULT_ADAPTION_BASE_URL);
    assert.deepEqual(defaults.fallbackModels, []);
  });

  it("keeps Groq as fallback when Adaption is not configured", () => {
    setEnv({ GROQ_API_KEY: "groq-key", GROQ_MODEL: "groq-model" });
    const active = getAiProviderConfig();
    assert.ok(active);
    assert.equal(active.provider, "groq");
    assert.equal(active.model, "groq-model");
    assert.equal(active.baseUrl, undefined);
  });
});
