import { NextResponse, type NextRequest } from "next/server";
import {
  THREADS_STATE_COOKIE,
  THREADS_STATE_PATH,
} from "@/app/api/auth/threads/route";
import { getSessionUser } from "@/lib/auth";
import {
  exchangeThreadsCode,
  fetchThreadsProfile,
  verifyThreadsOAuthState,
} from "@/lib/connectors/threads-oauth";
import { encryptSecret, safeEqual } from "@/lib/crypto";
import { getThreadsConfig, isCookieSecure, isThreadsConfigured } from "@/lib/env";
import { getStore } from "@/lib/store";

function settingsRedirect(request: NextRequest, status: string): NextResponse {
  const url = new URL("/settings", request.url);
  url.searchParams.set("threads", status);
  return NextResponse.redirect(url);
}

function clearStateCookie(response: NextResponse): NextResponse {
  response.cookies.set(THREADS_STATE_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isCookieSecure(),
    path: THREADS_STATE_PATH,
    maxAge: 0,
  });
  return response;
}

/**
 * Handles the Threads OAuth redirect. Validates the signed state against the
 * state cookie and the signed-in user before exchanging the code.
 */
export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", "/settings");
    return NextResponse.redirect(login);
  }

  if (!isThreadsConfigured()) {
    return clearStateCookie(settingsRedirect(request, "unconfigured"));
  }

  const { searchParams } = new URL(request.url);
  if (searchParams.get("error")) {
    return clearStateCookie(settingsRedirect(request, "denied"));
  }

  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const stateCookie = request.cookies.get(THREADS_STATE_COOKIE)?.value;

  if (
    !code ||
    !state ||
    !stateCookie ||
    !safeEqual(state, stateCookie) ||
    !verifyThreadsOAuthState(state, user.id)
  ) {
    return clearStateCookie(settingsRedirect(request, "state"));
  }

  try {
    const token = await exchangeThreadsCode(code);
    const profile = await fetchThreadsProfile(token.accessToken);
    const { encryptionKey } = getThreadsConfig();
    if (!encryptionKey) {
      return clearStateCookie(settingsRedirect(request, "unconfigured"));
    }
    const encrypted = encryptSecret(token.accessToken, encryptionKey);
    const store = await getStore();
    await store.saveConnection({
      userId: user.id,
      provider: "threads",
      providerUserId: profile.id,
      username: profile.username,
      accessTokenEncrypted: encrypted,
      tokenExpiresAt: token.expiresAt,
    });
    return clearStateCookie(settingsRedirect(request, "connected"));
  } catch {
    // Never log token material or raw provider payloads here.
    return clearStateCookie(settingsRedirect(request, "token"));
  }
}
