import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  groqKeyFingerprint,
  markGroqKeyAuthFailed,
  markGroqKeyRateLimited,
  resetGroqKeyHealth,
} from "@/lib/ai/key-health";
import { encryptSecret } from "@/lib/crypto";
import type { User } from "@/lib/domain";
import {
  getWorkspaceHealthForUser,
  type WorkspaceHealthCheck,
  type WorkspaceHealthReport,
} from "@/lib/services/health";
import { createDemoUser } from "@/lib/store/demo-auth";
import { DemoStore } from "@/lib/store/demo-store";
import type { DataStore } from "@/lib/store/types";

const tempDir = path.join(
  os.tmpdir(),
  `threads-lead-finder-health-${process.pid}-${Date.now()}`,
);
const dbFile = path.join(tempDir, "demo-db.json");
const ENCRYPTION_KEY = Buffer.alloc(32, 29).toString("base64");
const NOW = new Date("2026-12-27T10:00:00.000Z");
const ENV_KEYS = [
  "THREADS_META_API_ENABLED",
  "THREADS_APP_ID",
  "THREADS_APP_SECRET",
  "TOKEN_ENCRYPTION_KEY",
  "GROQ_API_KEY",
  "GROQ_API_KEYS",
  "GROQ_MODEL",
  "GROQ_FALLBACK_MODELS",
  "ADAPTION_API_KEY",
  "ADAPTION_API_KEYS",
  "ADAPTION_MODEL",
  "ADAPTION_FALLBACK_MODELS",
  "ADAPTION_BASE_URL",
] as const;
const originalEnv = new Map<string, string | undefined>();

let store: DemoStore;
let owner: User;
let other: User;

function resetEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key];
}

function enableThreads(): void {
  process.env.THREADS_META_API_ENABLED = "true";
  process.env.THREADS_APP_ID = "app-id";
  process.env.THREADS_APP_SECRET = "app-secret";
  process.env.TOKEN_ENCRYPTION_KEY = ENCRYPTION_KEY;
}

async function seedConnection(
  userId: string,
  options: {
    tokenExpiresAt?: string | null;
    accessTokenEncrypted?: string;
    username?: string;
  } = {},
): Promise<void> {
  await store.saveConnection({
    userId,
    provider: "threads",
    providerUserId: "threads-user-1",
    username: options.username ?? "owner_threads",
    accessTokenEncrypted:
      options.accessTokenEncrypted ??
      encryptSecret("access-token-secret-value", ENCRYPTION_KEY),
    tokenExpiresAt:
      options.tokenExpiresAt === undefined
        ? "2030-01-01T00:00:00.000Z"
        : options.tokenExpiresAt,
  });
}

function check(
  report: WorkspaceHealthReport,
  id: WorkspaceHealthCheck["id"],
): WorkspaceHealthCheck {
  const found = report.checks.find((item) => item.id === id);
  assert.ok(found, `Expected health check ${id}`);
  return found;
}

before(async () => {
  for (const key of ENV_KEYS) originalEnv.set(key, process.env[key]);
  process.env.APP_MODE = "demo";
  process.env.DEMO_DATA_FILE = dbFile;
  resetEnv();
  await fs.rm(tempDir, { recursive: true, force: true });
  owner = await createDemoUser({
    email: "alfikriwork@gmail.com",
    fullName: "Owner",
    password: "owner-password-123",
  });
  other = await createDemoUser({
    email: "someone@example.com",
    fullName: "Other",
    password: "other-password-123",
  });
  store = new DemoStore();
});

after(async () => {
  for (const key of ENV_KEYS) {
    const value = originalEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(tempDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetGroqKeyHealth();
});

describe("workspace health checks", () => {
  it("reports disabled Threads, missing owner cookie, and missing Groq keys without secrets", async () => {
    resetEnv();
    await store.deleteThreadsHomeFeedCookie(owner.id);
    await store.deleteThreadsHomeFeedCookie(other.id);
    await store.deleteConnection(other.id, "threads");
    await seedConnection(owner.id);

    const ownerReport = await getWorkspaceHealthForUser(owner.id, {
      store,
      now: () => NOW,
    });
    const oauth = check(ownerReport, "threads_oauth");
    assert.equal(oauth.status, "warning");
    assert.match(oauth.detail, /Direct Threads sending is disabled/);

    const cookie = check(ownerReport, "threads_home_feed_cookie");
    assert.equal(cookie.status, "warning");
    assert.match(cookie.detail, /No Threads home-feed cookie is saved/);

    const groq = check(ownerReport, "groq_keys");
    assert.equal(groq.status, "warning");
    assert.match(groq.detail, /No Groq API keys are configured/);
    assert.equal(ownerReport.status, "warning");
    assert.equal(ownerReport.checkedAt, NOW.toISOString());
    assert.equal(ownerReport.groq.configuredKeys, 0);
    assert.equal(ownerReport.groq.healthyKeys, 0);
    assert.deepEqual(ownerReport.groq.keys, []);
    assert.equal(
      JSON.stringify(ownerReport).includes("access-token-secret-value"),
      false,
    );

    const otherReport = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    const otherOauth = check(otherReport, "threads_oauth");
    assert.equal(otherOauth.status, "warning");
    assert.match(otherOauth.detail, /Direct Threads sending is disabled/);
    const otherCookie = check(otherReport, "threads_home_feed_cookie");
    assert.equal(otherCookie.status, "ok");
    assert.match(otherCookie.detail, /not used by this account/);
  });

  it("distinguishes missing, expired, expiring, unreadable, and valid OAuth tokens", async () => {
    resetEnv();
    enableThreads();
    await store.deleteThreadsHomeFeedCookie(other.id);
    await store.deleteConnection(other.id, "threads");

    let report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    let oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "warning");
    assert.match(oauth.detail, /No Threads account is connected/);
    assert.equal(report.status, "warning");

    await seedConnection(other.id, {
      tokenExpiresAt: "2026-12-20T00:00:00.000Z",
    });
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "error");
    assert.match(oauth.detail, /expired/i);
    assert.deepEqual(oauth.metadata, { username: "owner_threads" });
    assert.equal(report.status, "error");

    await seedConnection(other.id, {
      tokenExpiresAt: "2026-12-29T00:00:00.000Z",
    });
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "warning");
    assert.match(oauth.detail, /expires 2026-12-29/);

    await seedConnection(other.id, {
      tokenExpiresAt: "2026-12-27T10:00:00.000Z",
    });
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "error");
    assert.match(oauth.detail, /expired/i);

    await seedConnection(other.id, { tokenExpiresAt: null });
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "ok");
    assert.equal(oauth.detail, "Threads OAuth token is stored and readable.");

    await seedConnection(other.id, {
      tokenExpiresAt: "2030-01-01T00:00:00.000Z",
    });
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "ok");
    assert.match(oauth.detail, /valid until 2030-01-01/);

    await store.setConnectionStatus(other.id, "threads", "expired");
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "error");
    assert.match(oauth.detail, /expired/i);

    await seedConnection(other.id, {
      tokenExpiresAt: "2030-01-01T00:00:00.000Z",
      accessTokenEncrypted: "not-a-valid-ciphertext",
    });
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "error");
    assert.match(oauth.detail, /could not be decrypted/);
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes("not-a-valid-ciphertext"), false);
    assert.equal(serialized.includes("access-token-secret-value"), false);

    delete process.env.THREADS_APP_SECRET;
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    oauth = check(report, "threads_oauth");
    assert.equal(oauth.status, "warning");
    assert.match(oauth.detail, /not fully configured/);
    assert.match(oauth.detail, /THREADS_APP_ID/);
    assert.match(oauth.detail, /THREADS_APP_SECRET/);
    assert.match(oauth.detail, /TOKEN_ENCRYPTION_KEY/);
  });

  it("checks the encrypted owner home-feed cookie and exempts other accounts", async () => {
    resetEnv();
    enableThreads();
    await store.deleteConnection(owner.id, "threads");
    await store.deleteThreadsHomeFeedCookie(owner.id);
    await seedConnection(owner.id);

    let report = await getWorkspaceHealthForUser(owner.id, {
      store,
      now: () => NOW,
    });
    let cookie = check(report, "threads_home_feed_cookie");
    assert.equal(cookie.status, "warning");
    assert.match(cookie.detail, /No Threads home-feed cookie is saved/);

    const saved = await store.saveThreadsHomeFeedCookie({
      userId: owner.id,
      cookieEncrypted: encryptSecret(
        "sessionid=super-secret-cookie; csrftoken=xyz",
        ENCRYPTION_KEY,
      ),
    });
    report = await getWorkspaceHealthForUser(owner.id, {
      store,
      now: () => NOW,
    });
    cookie = check(report, "threads_home_feed_cookie");
    assert.equal(cookie.status, "ok");
    assert.match(cookie.detail, /stored encrypted and readable/);
    assert.deepEqual(cookie.metadata, { updatedAt: saved.updatedAt });
    const okSerialized = JSON.stringify(report);
    assert.equal(okSerialized.includes("super-secret-cookie"), false);
    assert.equal(okSerialized.includes(saved.cookieEncrypted), false);

    await store.saveThreadsHomeFeedCookie({
      userId: owner.id,
      cookieEncrypted: "corrupt-cookie-ciphertext",
    });
    report = await getWorkspaceHealthForUser(owner.id, {
      store,
      now: () => NOW,
    });
    cookie = check(report, "threads_home_feed_cookie");
    assert.equal(cookie.status, "error");
    assert.match(cookie.detail, /could not be decrypted/);
    assert.equal(
      JSON.stringify(report).includes("corrupt-cookie-ciphertext"),
      false,
    );

    const freshCookie = encryptSecret(
      "sessionid=fresh-cookie-secret",
      ENCRYPTION_KEY,
    );
    await store.saveThreadsHomeFeedCookie({
      userId: owner.id,
      cookieEncrypted: freshCookie,
    });
    delete process.env.TOKEN_ENCRYPTION_KEY;
    report = await getWorkspaceHealthForUser(owner.id, {
      store,
      now: () => NOW,
    });
    cookie = check(report, "threads_home_feed_cookie");
    assert.equal(cookie.status, "error");
    assert.match(cookie.detail, /TOKEN_ENCRYPTION_KEY is not configured/);
    assert.equal(check(report, "threads_oauth").status, "warning");
    assert.match(check(report, "threads_oauth").detail, /not fully configured/);
    assert.equal(JSON.stringify(report).includes("fresh-cookie-secret"), false);
    assert.equal(JSON.stringify(report).includes(freshCookie), false);

    resetEnv();
    enableThreads();
    await seedConnection(other.id);
    await store.saveThreadsHomeFeedCookie({
      userId: other.id,
      cookieEncrypted: "non-owner-cookie-secret-value",
    });
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    cookie = check(report, "threads_home_feed_cookie");
    assert.equal(cookie.status, "ok");
    assert.match(cookie.detail, /not used by this account/);
    assert.equal(cookie.metadata, undefined);
    assert.equal(
      JSON.stringify(report).includes("non-owner-cookie-secret-value"),
      false,
    );
  });

  it("reports healthy, cooling down, and rejected Groq key states with safe snapshots", async () => {
    resetEnv();
    enableThreads();
    await store.deleteThreadsHomeFeedCookie(other.id);
    await seedConnection(other.id);

    let report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    let groq = check(report, "groq_keys");
    assert.equal(groq.status, "warning");
    assert.match(groq.detail, /No Groq API keys are configured/);
    assert.equal(report.groq.configuredKeys, 0);
    assert.deepEqual(report.groq.keys, []);

    const primary = "gsk_primary_secret_key_111111";
    const secondary = "gsk_secondary_secret_key_222222";
    process.env.GROQ_MODEL = "test-model";
    process.env.GROQ_API_KEY = primary;
    process.env.GROQ_API_KEYS = `${secondary}, ${primary}`;

    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    groq = check(report, "groq_keys");
    assert.equal(report.status, "ok");
    assert.equal(groq.status, "ok");
    assert.equal(
      groq.detail,
      "2 of 2 Groq API keys are healthy for model test-model.",
    );
    assert.deepEqual(groq.metadata, { configuredKeys: 2 });
    assert.equal(report.groq.model, "test-model");
    assert.equal(report.groq.configuredKeys, 2);
    assert.equal(report.groq.healthyKeys, 2);
    assert.equal(report.groq.coolingDownKeys, 0);
    assert.equal(report.groq.authFailedKeys, 0);
    assert.deepEqual(
      report.groq.keys.map((key) => [key.label, key.state, key.fingerprint]),
      [
        ["key-1", "healthy", groqKeyFingerprint(primary)],
        ["key-2", "healthy", groqKeyFingerprint(secondary)],
      ],
    );
    for (const key of report.groq.keys) {
      assert.match(key.fingerprint, /^[0-9a-f]{16}$/);
      assert.equal(key.cooldownRemainingMs, 0);
      assert.equal(key.failures, 0);
    }
    let serialized = JSON.stringify(report);
    for (const raw of [primary, secondary, "gsk_primary", "gsk_secondary"]) {
      assert.equal(serialized.includes(raw), false);
    }

    const nowMs = NOW.getTime();
    markGroqKeyRateLimited(primary, 60_000, nowMs);
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    groq = check(report, "groq_keys");
    assert.equal(report.status, "warning");
    assert.equal(groq.status, "warning");
    assert.match(groq.detail, /1 of 2 Groq API keys are cooling down/);
    assert.match(groq.detail, /Healthy keys are still used first/);
    assert.deepEqual(groq.metadata, {
      configuredKeys: 2,
      coolingDownKeys: 1,
    });
    assert.equal(report.groq.healthyKeys, 1);
    assert.equal(report.groq.coolingDownKeys, 1);
    assert.equal(report.groq.authFailedKeys, 0);
    assert.equal(report.groq.keys[0].state, "cooldown");
    assert.equal(report.groq.keys[0].cooldownRemainingMs, 60_000);
    assert.equal(report.groq.keys[0].failures, 1);
    assert.equal(report.groq.keys[0].lastStatus, 429);
    assert.equal(report.groq.keys[1].state, "healthy");
    serialized = JSON.stringify(report);
    assert.equal(serialized.includes(primary), false);
    assert.equal(serialized.includes(secondary), false);

    markGroqKeyAuthFailed(primary, nowMs);
    markGroqKeyAuthFailed(secondary, nowMs);
    report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    groq = check(report, "groq_keys");
    assert.equal(report.status, "error");
    assert.equal(groq.status, "error");
    assert.equal(
      groq.detail,
      "All 2 configured Groq API keys were rejected. Update GROQ_API_KEY or GROQ_API_KEYS.",
    );
    assert.deepEqual(groq.metadata, { configuredKeys: 2 });
    assert.equal(report.groq.healthyKeys, 0);
    assert.equal(report.groq.coolingDownKeys, 0);
    assert.equal(report.groq.authFailedKeys, 2);
    assert.deepEqual(
      report.groq.keys.map((key) => key.state),
      ["auth_failed", "auth_failed"],
    );
    serialized = JSON.stringify(report);
    assert.equal(serialized.includes(primary), false);
    assert.equal(serialized.includes(secondary), false);
  });

  it("degrades to safe warnings instead of throwing when store reads fail", async () => {
    resetEnv();
    enableThreads();

    const failingStore = {
      async getConnection(): Promise<never> {
        throw new Error("connection read failed");
      },
      async getUser(): Promise<never> {
        throw new Error("user read failed");
      },
      async getThreadsHomeFeedCookie(): Promise<never> {
        throw new Error("cookie read failed");
      },
    } as unknown as DataStore;

    const report = await getWorkspaceHealthForUser("missing-user", {
      store: failingStore,
      now: () => NOW,
    });
    assert.equal(check(report, "threads_oauth").status, "warning");
    assert.match(
      check(report, "threads_oauth").detail,
      /No Threads account is connected/,
    );
    assert.equal(check(report, "threads_home_feed_cookie").status, "ok");
    assert.match(
      check(report, "threads_home_feed_cookie").detail,
      /not used by this account/,
    );
    assert.equal(check(report, "groq_keys").status, "warning");
    assert.equal(report.status, "warning");
    assert.equal(report.checkedAt, NOW.toISOString());

    const ownerCookieFailure = {
      async getConnection(): Promise<never> {
        throw new Error("connection read failed");
      },
      async getUser(): Promise<User> {
        return owner;
      },
      async getThreadsHomeFeedCookie(): Promise<never> {
        throw new Error("cookie read failed");
      },
    } as unknown as DataStore;
    const ownerReport = await getWorkspaceHealthForUser(owner.id, {
      store: ownerCookieFailure,
      now: () => NOW,
    });
    assert.equal(check(ownerReport, "threads_home_feed_cookie").status, "warning");
    assert.match(
      check(ownerReport, "threads_home_feed_cookie").detail,
      /No Threads home-feed cookie is saved/,
    );
  });
});

describe("workspace health Adaption provider", () => {
  it("reports active Adaption provider status without exposing secrets", async () => {
    resetEnv();
    enableThreads();
    await store.deleteThreadsHomeFeedCookie(other.id);
    await seedConnection(other.id);

    const key = "adaption_secret_key_123456";
    process.env.ADAPTION_API_KEY = key;
    process.env.GROQ_API_KEY = "groq-key-present";

    const report = await getWorkspaceHealthForUser(other.id, {
      store,
      now: () => NOW,
    });
    assert.equal(report.provider.kind, "adaption");
    assert.equal(report.provider.label, "Adaption");
    assert.equal(report.provider.model, "glm-5.3-flash");
    assert.equal(report.groq.model, "glm-5.3-flash");
    assert.equal(report.groq.configuredKeys, 1);
    const checkEntry = check(report, "groq_keys");
    assert.equal(checkEntry.label, "Adaption API keys");
    assert.equal(
      checkEntry.detail,
      "1 of 1 Adaption API keys are healthy for model glm-5.3-flash.",
    );
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes(key), false);
    assert.equal(serialized.includes("groq-key-present"), false);
  });
});
