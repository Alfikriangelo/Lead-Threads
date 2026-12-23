import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { isMetaThreadsApiEnabled, isThreadsConfigured } from "@/lib/env";

const ENV_KEYS = [
  "THREADS_META_API_ENABLED",
  "THREADS_APP_ID",
  "THREADS_APP_SECRET",
  "TOKEN_ENCRYPTION_KEY",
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
