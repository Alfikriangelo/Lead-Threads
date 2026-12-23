import "server-only";
import { createHmac } from "node:crypto";
import { randomToken, safeEqual } from "@/lib/crypto";
import { getThreadsConfig } from "@/lib/env";
import { ConnectorError } from "./types";

const AUTHORIZE_URL = "https://threads.com/oauth/authorize";
const TOKEN_URL = "https://graph.threads.com/oauth/access_token";
const LONG_LIVED_URL = "https://graph.threads.com/access_token";
const GRAPH_BASE = "https://graph.threads.com";
const REQUEST_TIMEOUT_MS = 20_000;
const DEFAULT_LONG_LIVED_DAYS = 60;

type ThreadsTokenPayload = {
  access_token?: string;
  expires_in?: number;
  error_message?: string;
  error?: { message?: string; code?: number };
  code?: number;
};

async function readJson(
  response: Response,
): Promise<Record<string, unknown> | null> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function errorMessage(
  payload: ThreadsTokenPayload | null,
  fallback: string,
): string {
  const raw = payload?.error_message ?? payload?.error?.message ?? "";
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return fallback;
  return clean.length > 180 ? `${clean.slice(0, 177)}...` : clean;
}

function requireOAuthConfig() {
  const config = getThreadsConfig();
  if (!config.appId || !config.appSecret) {
    throw new ConnectorError(
      "not_configured",
      "Threads is not configured on this deployment yet.",
    );
  }
  return config;
}

function signState(nonce: string, userId: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`${nonce}:${userId}`)
    .digest("base64url");
}

/** Creates a CSRF state value bound to the signed-in user. */
export function createThreadsOAuthState(userId: string): string {
  const { appSecret } = requireOAuthConfig();
  const nonce = randomToken(24);
  return `${nonce}.${signState(nonce, userId, appSecret!)}`;
}

export function verifyThreadsOAuthState(
  state: string,
  userId: string,
): boolean {
  const config = getThreadsConfig();
  if (!config.appSecret) return false;
  const [nonce, signature, ...rest] = state.split(".");
  if (!nonce || !signature || rest.length > 0) return false;
  return safeEqual(signature, signState(nonce, userId, config.appSecret));
}

export function buildThreadsAuthorizeUrl(userId: string): {
  url: string;
  state: string;
} {
  const config = requireOAuthConfig();
  const state = createThreadsOAuthState(userId);
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", config.appId!);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", config.scopes);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", state);
  return { url: url.toString(), state };
}

/** Exchanges an authorization code for a long-lived Threads token. */
export async function exchangeThreadsCode(code: string): Promise<{
  accessToken: string;
  expiresAt: string;
}> {
  const config = requireOAuthConfig();

  // Step 1: short-lived token (valid for about one hour).
  let shortResponse: Response;
  try {
    shortResponse = await fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: config.appId!,
        client_secret: config.appSecret!,
        grant_type: "authorization_code",
        redirect_uri: config.redirectUri,
        code,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ConnectorError(
      "provider_error",
      "Could not reach Threads to complete the connection.",
    );
  }

  const shortPayload = (await readJson(
    shortResponse,
  )) as ThreadsTokenPayload | null;
  const shortToken = shortPayload?.access_token;
  if (!shortResponse.ok || !shortToken) {
    throw new ConnectorError(
      "provider_error",
      errorMessage(
        shortPayload,
        "Threads rejected the authorization code. Please try connecting again.",
      ),
    );
  }

  // Step 2: exchange for a long-lived token (~60 days).
  let longResponse: Response;
  try {
    const url = new URL(LONG_LIVED_URL);
    url.searchParams.set("grant_type", "th_exchange_token");
    url.searchParams.set("client_secret", config.appSecret!);
    url.searchParams.set("access_token", shortToken);
    longResponse = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ConnectorError(
      "provider_error",
      "Could not reach Threads to finish the connection.",
    );
  }

  const longPayload = (await readJson(
    longResponse,
  )) as ThreadsTokenPayload | null;
  const longToken = longPayload?.access_token;
  if (!longResponse.ok || !longToken) {
    throw new ConnectorError(
      "provider_error",
      errorMessage(
        longPayload,
        "Could not obtain a long-lived Threads token. Please try again.",
      ),
    );
  }

  const expiresInSeconds =
    typeof longPayload?.expires_in === "number" &&
    Number.isFinite(longPayload.expires_in) &&
    longPayload.expires_in > 0
      ? longPayload.expires_in
      : DEFAULT_LONG_LIVED_DAYS * 24 * 60 * 60;
  return {
    accessToken: longToken,
    expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString(),
  };
}

export async function fetchThreadsProfile(accessToken: string): Promise<{
  id: string;
  username: string;
}> {
  let response: Response;
  try {
    const url = new URL(`${GRAPH_BASE}/v1.0/me`);
    url.searchParams.set("fields", "id,username");
    response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new ConnectorError(
      "provider_error",
      "Could not reach Threads to load your profile.",
    );
  }

  const payload = (await readJson(response)) as
    | (ThreadsTokenPayload & { id?: string; username?: string })
    | null;
  if (!response.ok || !payload?.id) {
    if (payload?.error?.code === 190 || response.status === 401) {
      throw new ConnectorError(
        "token_expired",
        "Threads did not accept the new token. Please try connecting again.",
      );
    }
    throw new ConnectorError(
      "provider_error",
      errorMessage(payload, "Could not load your Threads profile."),
    );
  }

  return {
    id: payload.id,
    username: payload.username || "threads_user",
  };
}

/**
 * Best-effort permission revocation when a user disconnects. Local token
 * deletion always happens even if this request fails.
 */
export async function revokeThreadsPermissions(
  accessToken: string,
): Promise<boolean> {
  try {
    const url = new URL(`${GRAPH_BASE}/v1.0/me/permissions`);
    url.searchParams.set("access_token", accessToken);
    const response = await fetch(url, {
      method: "DELETE",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
