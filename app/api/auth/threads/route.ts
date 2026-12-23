import { NextResponse, type NextRequest } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { buildThreadsAuthorizeUrl } from "@/lib/connectors/threads-oauth";
import { isCookieSecure, isThreadsConfigured } from "@/lib/env";

export const THREADS_STATE_COOKIE = "tlf_threads_state";
export const THREADS_STATE_PATH = "/api/auth/threads";

/** Starts the Threads OAuth flow for the signed-in user. */
export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", "/settings");
    return NextResponse.redirect(login);
  }

  if (!isThreadsConfigured()) {
    const settings = new URL("/settings", request.url);
    settings.searchParams.set("threads", "unconfigured");
    return NextResponse.redirect(settings);
  }

  let authorizeUrl: string;
  let state: string;
  try {
    const result = buildThreadsAuthorizeUrl(user.id);
    authorizeUrl = result.url;
    state = result.state;
  } catch {
    const settings = new URL("/settings", request.url);
    settings.searchParams.set("threads", "unconfigured");
    return NextResponse.redirect(settings);
  }

  const response = NextResponse.redirect(authorizeUrl);
  response.cookies.set(THREADS_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: "lax",
    secure: isCookieSecure(),
    path: THREADS_STATE_PATH,
    maxAge: 600,
  });
  return response;
}
