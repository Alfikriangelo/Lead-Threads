import "server-only";
import {
  getAiProviderConfig,
  getGroqConfig,
  getThreadsConfig,
  isMetaThreadsApiEnabled,
  isThreadsConfigured,
  isEngineMode,
} from "@/lib/env";
import { decryptSecret } from "@/lib/crypto";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import {
  getGroqKeyHealthSnapshot,
  type GroqKeyHealthSnapshot,
} from "@/lib/ai/key-health";
import type { AutomationMetadata } from "@/lib/domain";
import { getStore, type DataStore } from "@/lib/store";
import { engineData } from "@/lib/engine-api";

export type HealthStatus = "ok" | "warning" | "error";

export type WorkspaceHealthCheck = {
  id: "threads_oauth" | "threads_home_feed_cookie" | "groq_keys";
  label: string;
  status: HealthStatus;
  detail: string;
  metadata?: AutomationMetadata;
};

export type SafeGroqKeyStatus = {
  label: string;
  fingerprint: string;
  state: GroqKeyHealthSnapshot["keys"][number]["state"];
  cooldownRemainingMs: number;
  failures: number;
  successes: number;
  lastStatus: number | null;
  lastUsedAt: string | null;
};

export type WorkspaceHealthReport = {
  status: HealthStatus;
  checkedAt: string;
  checks: WorkspaceHealthCheck[];
  /** Active AI provider metadata. */
  provider: {
    kind: "adaption" | "groq" | "heuristic";
    label: string;
    model: string;
  };
  /** Kept under `groq` for backward compatibility; holds active provider keys. */
  groq: {
    model: string;
    configuredKeys: number;
    healthyKeys: number;
    coolingDownKeys: number;
    authFailedKeys: number;
    keys: SafeGroqKeyStatus[];
  };
};

const TOKEN_EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1_000;

function worstStatus(statuses: readonly HealthStatus[]): HealthStatus {
  if (statuses.includes("error")) return "error";
  if (statuses.includes("warning")) return "warning";
  return "ok";
}

function formatShortDate(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * Privacy-safe workspace health: checks credentials can be read and reports
 * status without ever returning tokens, cookies, API keys, or provider bodies.
 */
export async function getWorkspaceHealthForUser(
  userId: string,
  options: { store?: DataStore; now?: () => Date } = {},
): Promise<WorkspaceHealthReport> {
  if (isEngineMode()) {
    const data = await engineData<{ health: WorkspaceHealthReport }>(
      "/api/workspace-health",
    );
    return data.health;
  }
  const store = options.store ?? (await getStore());
  const now = options.now?.() ?? new Date();
  const nowMs = now.getTime();
  const checkedAt = now.toISOString();
  const threadsConfig = getThreadsConfig();

  const checks: WorkspaceHealthCheck[] = [];

  // Threads OAuth token
  const connection = await store
    .getConnection(userId, "threads")
    .catch(() => null);
  if (!isThreadsConfigured()) {
    checks.push({
      id: "threads_oauth",
      label: "Threads OAuth token",
      status: "warning",
      detail: isMetaThreadsApiEnabled()
        ? "Threads OAuth is not fully configured. Add THREADS_APP_ID, THREADS_APP_SECRET, and TOKEN_ENCRYPTION_KEY in Settings or deployment environment variables."
        : "Direct Threads sending is disabled in this deployment. Enable THREADS_META_API_ENABLED and configure Threads OAuth to send replies.",
    });
  } else if (!connection || connection.connectionStatus === "disconnected") {
    checks.push({
      id: "threads_oauth",
      label: "Threads OAuth token",
      status: "warning",
      detail: "No Threads account is connected. Connect Threads in Settings to send replies.",
    });
  } else {
    const expiresMs = connection.tokenExpiresAt
      ? Date.parse(connection.tokenExpiresAt)
      : Number.NaN;
    const expired =
      connection.connectionStatus === "expired" ||
      (Number.isFinite(expiresMs) && expiresMs <= nowMs);
    if (expired) {
      checks.push({
        id: "threads_oauth",
        label: "Threads OAuth token",
        status: "error",
        detail: "Your Threads OAuth token has expired. Reconnect Threads in Settings.",
        metadata: { username: connection.username },
      });
    } else {
      let readable = false;
      try {
        decryptSecret(
          connection.accessTokenEncrypted,
          threadsConfig.encryptionKey ?? "",
        );
        readable = true;
      } catch {
        readable = false;
      }
      if (!readable) {
        checks.push({
          id: "threads_oauth",
          label: "Threads OAuth token",
          status: "error",
          detail:
            "The stored Threads OAuth token could not be decrypted. Reconnect Threads in Settings.",
          metadata: { username: connection.username },
        });
      } else if (
        Number.isFinite(expiresMs) &&
        expiresMs - nowMs <= TOKEN_EXPIRY_WARNING_MS
      ) {
        checks.push({
          id: "threads_oauth",
          label: "Threads OAuth token",
          status: "warning",
          detail: `The Threads OAuth token is valid but expires ${formatShortDate(
            new Date(expiresMs).toISOString(),
          )}. Reconnect Threads in Settings before then.`,
          metadata: { username: connection.username },
        });
      } else {
        checks.push({
          id: "threads_oauth",
          label: "Threads OAuth token",
          status: "ok",
          detail: Number.isFinite(expiresMs)
            ? `Threads OAuth token is stored, readable, and valid until ${formatShortDate(
                new Date(expiresMs).toISOString(),
              )}.`
            : "Threads OAuth token is stored and readable.",
          metadata: { username: connection.username },
        });
      }
    }
  }

  // Encrypted home-feed cookie (owner-only)
  const user = await store.getUser(userId).catch(() => null);
  const isOwner = isThreadsHomeFeedOwner(user);
  if (!isOwner) {
    checks.push({
      id: "threads_home_feed_cookie",
      label: "Threads home-feed cookie",
      status: "ok",
      detail: "The owner-only Threads home-feed cookie is not used by this account.",
    });
  } else {
    const saved = await store
      .getThreadsHomeFeedCookie(userId)
      .catch(() => null);
    if (!saved) {
      checks.push({
        id: "threads_home_feed_cookie",
        label: "Threads home-feed cookie",
        status: "warning",
        detail:
          "No Threads home-feed cookie is saved. Save your session cookie in Settings to include home-feed posts.",
      });
    } else if (!threadsConfig.encryptionKey) {
      checks.push({
        id: "threads_home_feed_cookie",
        label: "Threads home-feed cookie",
        status: "error",
        detail:
          "TOKEN_ENCRYPTION_KEY is not configured, so the saved home-feed cookie cannot be read. Add TOKEN_ENCRYPTION_KEY and save a fresh cookie.",
        metadata: { updatedAt: saved.updatedAt },
      });
    } else {
      let readable = false;
      try {
        decryptSecret(saved.cookieEncrypted, threadsConfig.encryptionKey);
        readable = true;
      } catch {
        readable = false;
      }
      checks.push(
        readable
          ? {
              id: "threads_home_feed_cookie",
              label: "Threads home-feed cookie",
              status: "ok",
              detail: `Saved Threads home-feed cookie is stored encrypted and readable (updated ${formatShortDate(
                saved.updatedAt,
              )}).`,
              metadata: { updatedAt: saved.updatedAt },
            }
          : {
              id: "threads_home_feed_cookie",
              label: "Threads home-feed cookie",
              status: "error",
              detail:
                "The saved Threads home-feed cookie could not be decrypted. Save a fresh cookie in Settings.",
              metadata: { updatedAt: saved.updatedAt },
            },
      );
    }
  }

  // Active AI provider API keys (Adaption when configured, else Groq)
  const aiConfig = getAiProviderConfig();
  const providerKind = aiConfig?.provider ?? "heuristic";
  const providerLabel = providerKind === "adaption" ? "Adaption" : "Groq";
  const model =
    aiConfig?.model ??
    (providerKind === "heuristic" ? getGroqConfig().model : "heuristic");
  const apiKeys = aiConfig?.apiKeys ?? [];
  const snapshot = getGroqKeyHealthSnapshot(apiKeys, nowMs);
  if (apiKeys.length === 0) {
    checks.push({
      id: "groq_keys",
      label: "Groq API keys",
      status: "warning",
      detail:
        "No Groq API keys are configured. Analysis uses the deterministic local heuristic fallback.",
    });
  } else if (snapshot.authFailedKeys >= snapshot.configuredKeys) {
    checks.push({
      id: "groq_keys",
      label: `${providerLabel} API keys`,
      status: "error",
      detail: `All ${snapshot.configuredKeys} configured ${providerLabel} API keys were rejected. Update ${providerKind === "adaption" ? "ADAPTION_API_KEY or ADAPTION_API_KEYS" : "GROQ_API_KEY or GROQ_API_KEYS"}.`,
      metadata: { configuredKeys: snapshot.configuredKeys },
    });
  } else if (snapshot.coolingDownKeys > 0) {
    checks.push({
      id: "groq_keys",
      label: `${providerLabel} API keys`,
      status: "warning",
      detail: `${snapshot.coolingDownKeys} of ${snapshot.configuredKeys} ${providerLabel} API keys are cooling down after rate limits. Healthy keys are still used first.`,
      metadata: {
        configuredKeys: snapshot.configuredKeys,
        coolingDownKeys: snapshot.coolingDownKeys,
      },
    });
  } else {
    checks.push({
      id: "groq_keys",
      label: `${providerLabel} API keys`,
      status: "ok",
      detail: `${snapshot.healthyKeys} of ${snapshot.configuredKeys} ${providerLabel} API keys are healthy for model ${model}.`,
      metadata: { configuredKeys: snapshot.configuredKeys },
    });
  }

  return {
    status: worstStatus(checks.map((check) => check.status)),
    checkedAt,
    checks,
    provider: {
      kind: providerKind,
      label: providerKind === "heuristic" ? "Built-in" : providerLabel,
      model,
    },
    groq: {
      model,
      configuredKeys: snapshot.configuredKeys,
      healthyKeys: snapshot.healthyKeys,
      coolingDownKeys: snapshot.coolingDownKeys,
      authFailedKeys: snapshot.authFailedKeys,
      keys: snapshot.keys.map((key) => ({
        label: key.label,
        fingerprint: key.fingerprint,
        state: key.state,
        cooldownRemainingMs: key.cooldownRemainingMs,
        failures: key.failures,
        successes: key.successes,
        lastStatus: key.lastStatus,
        lastUsedAt: key.lastUsedAt,
      })),
    },
  };
}
