import "server-only";
import { createHash } from "node:crypto";

export type GroqKeyHealthState = "healthy" | "cooldown" | "auth_failed";

export type GroqKeyHealthEntry = {
  /** Short non-reversible fingerprint; never the raw key. */
  fingerprint: string;
  state: GroqKeyHealthState;
  cooldownUntil: string | null;
  cooldownRemainingMs: number;
  failures: number;
  successes: number;
  lastStatus: number | null;
  lastUsedAt: string | null;
};

export type GroqKeyHealthSnapshot = {
  configuredKeys: number;
  healthyKeys: number;
  coolingDownKeys: number;
  authFailedKeys: number;
  keys: Array<GroqKeyHealthEntry & { label: string }>;
  checkedAt: string;
};

type KeyHealthRecord = {
  cooldownUntilMs: number;
  authFailedUntilMs: number;
  failures: number;
  successes: number;
  lastStatus: number | null;
  lastUsedAtMs: number | null;
};

const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 120_000;
const DEFAULT_AUTH_COOLDOWN_MS = 10 * 60_000;
const MAX_TRACKED_KEYS = 200;

const globalForKeyHealth = globalThis as unknown as {
  __tlfGroqKeyHealth?: Map<string, KeyHealthRecord>;
};

function registry(): Map<string, KeyHealthRecord> {
  if (!globalForKeyHealth.__tlfGroqKeyHealth) {
    globalForKeyHealth.__tlfGroqKeyHealth = new Map();
  }
  return globalForKeyHealth.__tlfGroqKeyHealth;
}

/** Non-reversible identifier safe to persist or display. */
export function groqKeyFingerprint(apiKey: string): string {
  return createHash("sha256").update(apiKey).digest("hex").slice(0, 16);
}

function getRecord(fingerprint: string): KeyHealthRecord | undefined {
  return registry().get(fingerprint);
}

function ensureRecord(apiKey: string): KeyHealthRecord {
  const store = registry();
  const fingerprint = groqKeyFingerprint(apiKey);
  let record = store.get(fingerprint);
  if (!record) {
    record = {
      cooldownUntilMs: 0,
      authFailedUntilMs: 0,
      failures: 0,
      successes: 0,
      lastStatus: null,
      lastUsedAtMs: null,
    };
    store.set(fingerprint, record);
    if (store.size > MAX_TRACKED_KEYS) {
      const oldest = store.keys().next().value;
      if (oldest && oldest !== fingerprint) store.delete(oldest);
    }
  }
  return record;
}

export function resetGroqKeyHealth(): void {
  globalForKeyHealth.__tlfGroqKeyHealth = new Map();
}

export function markGroqKeyRateLimited(
  apiKey: string,
  retryAfterMs: number | null = null,
  nowMs: number = Date.now(),
): void {
  const record = ensureRecord(apiKey);
  const requested =
    retryAfterMs !== null && Number.isFinite(retryAfterMs)
      ? retryAfterMs
      : null;
  const backoff =
    requested !== null
      ? Math.max(1_000, requested)
      : Math.min(
          MAX_COOLDOWN_MS,
          DEFAULT_COOLDOWN_MS * 2 ** Math.min(4, record.failures),
        );
  const cooldownMs = Math.min(MAX_COOLDOWN_MS, Math.max(1_000, backoff));
  record.failures += 1;
  record.lastStatus = 429;
  record.lastUsedAtMs = nowMs;
  record.cooldownUntilMs = Math.max(
    record.cooldownUntilMs,
    nowMs + cooldownMs,
  );
}

export function markGroqKeyAuthFailed(
  apiKey: string,
  nowMs: number = Date.now(),
): void {
  const record = ensureRecord(apiKey);
  record.failures += 1;
  record.lastStatus = 401;
  record.lastUsedAtMs = nowMs;
  record.authFailedUntilMs = Math.max(
    record.authFailedUntilMs,
    nowMs + DEFAULT_AUTH_COOLDOWN_MS,
  );
}

export function markGroqKeySuccess(
  apiKey: string,
  status = 200,
  nowMs: number = Date.now(),
): void {
  const record = ensureRecord(apiKey);
  record.failures = 0;
  record.successes += 1;
  record.lastStatus = status;
  record.lastUsedAtMs = nowMs;
  record.cooldownUntilMs = 0;
  record.authFailedUntilMs = 0;
}

export function markGroqKeyProviderError(
  apiKey: string,
  status: number | null,
  nowMs: number = Date.now(),
): void {
  const record = ensureRecord(apiKey);
  record.lastStatus = status;
  record.lastUsedAtMs = nowMs;
  if (status === 401 || status === 403) {
    record.authFailedUntilMs = Math.max(
      record.authFailedUntilMs,
      nowMs + DEFAULT_AUTH_COOLDOWN_MS,
    );
  }
}

function keyState(
  record: KeyHealthRecord | undefined,
  nowMs: number,
): GroqKeyHealthState {
  if (!record) return "healthy";
  if (record.authFailedUntilMs > nowMs) return "auth_failed";
  if (record.cooldownUntilMs > nowMs) return "cooldown";
  return "healthy";
}

function keyPriority(
  record: KeyHealthRecord | undefined,
  index: number,
  nowMs: number,
): number {
  const state = keyState(record, nowMs);
  if (state === "healthy") return index;
  const until =
    state === "auth_failed"
      ? record?.authFailedUntilMs ?? nowMs
      : record?.cooldownUntilMs ?? nowMs;
  return 10_000 + Math.max(0, until - nowMs) + index / 1_000;
}

/**
 * Orders configured keys healthy-first while preserving configured order among
 * healthy keys. Cooling-down or auth-failed keys remain last-resort fallbacks
 * ordered by the earliest time they become usable again.
 */
export function orderGroqKeysByHealth(
  apiKeys: readonly string[],
  nowMs: number = Date.now(),
): string[] {
  return apiKeys
    .map((apiKey, index) => ({
      apiKey,
      index,
      priority: keyPriority(
        getRecord(groqKeyFingerprint(apiKey)),
        index,
        nowMs,
      ),
    }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map((entry) => entry.apiKey);
}

/** Safe, secret-free per-key health status for monitoring UI and health API. */
export function getGroqKeyHealthSnapshot(
  apiKeys?: readonly string[],
  nowMs: number = Date.now(),
): GroqKeyHealthSnapshot {
  const configured = apiKeys ? [...apiKeys] : [];
  const fingerprints =
    configured.length > 0
      ? configured.map(groqKeyFingerprint)
      : [...registry().keys()];
  const keys = fingerprints.map((fingerprint, index) => {
    const record = getRecord(fingerprint);
    const state = keyState(record, nowMs);
    const cooldownRemainingMs =
      state === "cooldown" && record
        ? Math.max(0, record.cooldownUntilMs - nowMs)
        : 0;
    return {
      label: configured.length > 0 ? `key-${index + 1}` : `key-${index + 1}`,
      fingerprint,
      state,
      cooldownUntil:
        state === "cooldown" && record
          ? new Date(record.cooldownUntilMs).toISOString()
          : null,
      cooldownRemainingMs,
      failures: record?.failures ?? 0,
      successes: record?.successes ?? 0,
      lastStatus: record?.lastStatus ?? null,
      lastUsedAt:
        record?.lastUsedAtMs != null
          ? new Date(record.lastUsedAtMs).toISOString()
          : null,
    };
  });
  return {
    configuredKeys: configured.length,
    healthyKeys: keys.filter((key) => key.state === "healthy").length,
    coolingDownKeys: keys.filter((key) => key.state === "cooldown").length,
    authFailedKeys: keys.filter((key) => key.state === "auth_failed").length,
    keys,
    checkedAt: new Date(nowMs).toISOString(),
  };
}
