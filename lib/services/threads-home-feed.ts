import "server-only";
import { ApiError } from "@/lib/api";
import { ConnectorError } from "@/lib/connectors/types";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import type { User } from "@/lib/domain";
import { getThreadsConfig, isEngineMode } from "@/lib/env";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import type { DataStore } from "@/lib/store/types";
import { engineData } from "@/lib/engine-api";

export type ThreadsHomeFeedCookieStatus = {
  hasCookie: boolean;
  updatedAt: string | null;
};

export function requireHomeFeedOwner(
  user: { email?: string | null } | null | undefined,
): void {
  if (!isThreadsHomeFeedOwner(user)) {
    throw new ApiError(
      "SOURCE_NOT_AUTHORIZED",
      "Threads home feed is only available to the workspace owner.",
      403,
    );
  }
}

function encryptionKeyOrThrow(): string {
  const { encryptionKey } = getThreadsConfig();
  if (!encryptionKey) {
    throw new ApiError(
      "SOURCE_DISABLED",
      "Saving a Threads session cookie is unavailable right now because TOKEN_ENCRYPTION_KEY is not configured.",
      503,
    );
  }
  return encryptionKey;
}

export async function getThreadsHomeFeedCookieStatusForUser(
  userId: string,
  store: DataStore,
  user?: User | null,
): Promise<ThreadsHomeFeedCookieStatus> {
  if (isEngineMode()) {
    const data = await engineData<{ status: ThreadsHomeFeedCookieStatus }>(
      "/api/data-sources/threads-home-feed/cookie",
    );
    return data.status;
  }
  const resolvedUser = user === undefined ? await store.getUser(userId) : user;
  requireHomeFeedOwner(resolvedUser);
  const record = await store.getThreadsHomeFeedCookie(userId);
  return {
    hasCookie: Boolean(record),
    updatedAt: record?.updatedAt ?? null,
  };
}

/**
 * Encrypts and stores the owner's pasted Threads session cookie. The raw value
 * is never returned, logged, or persisted unencrypted.
 */
export async function saveThreadsHomeFeedCookieForUser(input: {
  userId: string;
  user?: User | null;
  cookie: string;
  store: DataStore;
}): Promise<ThreadsHomeFeedCookieStatus> {
  if (isEngineMode()) {
    const data = await engineData<{ status: ThreadsHomeFeedCookieStatus }>(
      "/api/data-sources/threads-home-feed/cookie",
      { method: "PUT", body: { cookie: input.cookie } },
    );
    return data.status;
  }
  const user =
    input.user === undefined ? await input.store.getUser(input.userId) : input.user;
  requireHomeFeedOwner(user);
  const cookie = input.cookie.trim();
  if (!cookie || /[\r\n\u0000-\u001f\u007f]/.test(cookie) || !cookie.includes("=")) {
    throw new ApiError(
      "INVALID_COOKIE",
      "Paste the Threads session cookie in name=value format.",
      400,
    );
  }
  const encryptionKey = encryptionKeyOrThrow();
  const cookieEncrypted = encryptSecret(cookie, encryptionKey);
  const saved = await input.store.saveThreadsHomeFeedCookie({
    userId: input.userId,
    cookieEncrypted,
  });
  return { hasCookie: true, updatedAt: saved.updatedAt };
}

export async function deleteThreadsHomeFeedCookieForUser(input: {
  userId: string;
  user?: User | null;
  store: DataStore;
}): Promise<ThreadsHomeFeedCookieStatus> {
  if (isEngineMode()) {
    const data = await engineData<{ status: ThreadsHomeFeedCookieStatus }>(
      "/api/data-sources/threads-home-feed/cookie",
      { method: "DELETE" },
    );
    return data.status;
  }
  const user =
    input.user === undefined ? await input.store.getUser(input.userId) : input.user;
  requireHomeFeedOwner(user);
  await input.store.deleteThreadsHomeFeedCookie(input.userId);
  return { hasCookie: false, updatedAt: null };
}

/**
 * Decrypts the owner's saved session cookie for an owner-only connector call.
 * Fails closed with a ConnectorError so callers can record a safe search
 * history error without leaking the cookie or encryption details.
 */
export async function loadThreadsHomeFeedCookieForSearch(input: {
  userId: string;
  store: DataStore;
}): Promise<{ cookie: string }> {
  const user = await input.store.getUser(input.userId);
  if (!isThreadsHomeFeedOwner(user)) {
    throw new ConnectorError(
      "not_authorized",
      "Threads home feed is only available to the workspace owner.",
    );
  }
  const record = await input.store.getThreadsHomeFeedCookie(input.userId);
  if (!record) {
    throw new ConnectorError(
      "not_connected",
      "Save your Threads session cookie in Settings to scrape your home feed.",
    );
  }
  const { encryptionKey } = getThreadsConfig();
  if (!encryptionKey) {
    throw new ConnectorError(
      "not_configured",
      "Threads home feed is unavailable right now because TOKEN_ENCRYPTION_KEY is not configured.",
    );
  }
  try {
    return { cookie: decryptSecret(record.cookieEncrypted, encryptionKey) };
  } catch {
    throw new ConnectorError(
      "token_expired",
      "Your saved Threads session cookie could not be read. Save a fresh cookie in Settings.",
    );
  }
}
