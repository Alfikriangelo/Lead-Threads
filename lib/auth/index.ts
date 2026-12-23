import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { User } from "@/lib/domain";
import { getAppMode, getSiteUrl, isCookieSecure } from "@/lib/env";
import { seedDemoWorkspace } from "@/lib/services/demo-seed";
import { getStore } from "@/lib/store";
import {
  DEMO_SESSION_COOKIE,
  DEMO_SESSION_DAYS,
  createDemoSession,
  createDemoUser,
  deleteDemoSession,
  ensureDemoUser,
  findDemoUserByEmail,
  getDemoUserBySessionToken,
  verifyDemoCredentials,
} from "@/lib/store/demo-auth";
import { createSupabaseServerClient } from "@/lib/store/supabase/server";

export type AuthResult =
  | { ok: true; needsConfirmation?: boolean }
  | { ok: false; error: string };

export function isDemoWorkspaceAvailable(): boolean {
  return getAppMode() === "demo";
}

function demoCookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isCookieSecure(),
    path: "/",
    maxAge,
  };
}

async function setDemoSessionCookie(
  token: string,
  expiresAt: Date,
): Promise<void> {
  const cookieStore = await cookies();
  const maxAge = Math.max(
    1,
    Math.floor((expiresAt.getTime() - Date.now()) / 1000),
  );
  cookieStore.set(DEMO_SESSION_COOKIE, token, demoCookieOptions(maxAge));
}

async function clearDemoSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(DEMO_SESSION_COOKIE, "", demoCookieOptions(0));
}

function mapSupabaseAuthError(message: string | undefined): string {
  const lower = (message ?? "").toLowerCase();
  if (lower.includes("invalid login credentials")) {
    return "Invalid email or password.";
  }
  if (lower.includes("email not confirmed")) {
    return "Confirm your email address before signing in.";
  }
  if (lower.includes("already registered") || lower.includes("already exists")) {
    return "An account with this email already exists. Try signing in.";
  }
  if (lower.includes("rate limit") || lower.includes("too many")) {
    return "Too many attempts. Wait a moment and try again.";
  }
  if (lower.includes("password")) {
    return "Password does not meet the requirements.";
  }
  if (lower.includes("email")) {
    return "Enter a valid email address.";
  }
  return "Authentication failed. Please try again.";
}

/** Returns the signed-in user for the active mode, or null. */
export async function getSessionUser(): Promise<User | null> {
  if (getAppMode() === "demo") {
    const cookieStore = await cookies();
    const token = cookieStore.get(DEMO_SESSION_COOKIE)?.value;
    if (!token) return null;
    return getDemoUserBySessionToken(token);
  }

  const supabase = await createSupabaseServerClient();
  const {
    data: { user: authUser },
    error,
  } = await supabase.auth.getUser();
  if (error || !authUser) return null;

  try {
    const store = await getStore();
    const profile = await store.getUser(authUser.id);
    if (profile) return profile;
  } catch {
    // Fall through to auth metadata if the profile row is unavailable.
  }

  const metadataName =
    typeof authUser.user_metadata?.full_name === "string"
      ? authUser.user_metadata.full_name
      : "";
  const email = authUser.email ?? "";
  const timestamp = authUser.created_at ?? new Date().toISOString();
  return {
    id: authUser.id,
    email,
    fullName: metadataName || email.split("@")[0] || "User",
    createdAt: timestamp,
    updatedAt: authUser.updated_at ?? timestamp,
  };
}

export async function requireUser(): Promise<User> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  return user;
}

export async function signInWithPassword(
  email: string,
  password: string,
): Promise<AuthResult> {
  if (getAppMode() === "demo") {
    const user = await verifyDemoCredentials(email, password);
    if (!user) return { ok: false, error: "Invalid email or password." };
    const session = await createDemoSession(user.id);
    await setDemoSessionCookie(session.token, session.expiresAt);
    return { ok: true };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  if (error) return { ok: false, error: mapSupabaseAuthError(error.message) };
  return { ok: true };
}

export async function signUpWithPassword(input: {
  fullName: string;
  email: string;
  password: string;
}): Promise<AuthResult> {
  if (getAppMode() === "demo") {
    const existing = await findDemoUserByEmail(input.email);
    if (existing) {
      return {
        ok: false,
        error: "An account with this email already exists. Try signing in.",
      };
    }
    try {
      const user = await createDemoUser(input);
      const session = await createDemoSession(user.id);
      await setDemoSessionCookie(session.token, session.expiresAt);
      return { ok: true, needsConfirmation: false };
    } catch (error) {
      if (error instanceof Error && /already exists/i.test(error.message)) {
        return {
          ok: false,
          error: "An account with this email already exists. Try signing in.",
        };
      }
      return {
        ok: false,
        error: "Could not create your account. Please try again.",
      };
    }
  }

  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signUp({
    email: input.email,
    password: input.password,
    options: {
      data: { full_name: input.fullName },
      emailRedirectTo: `${getSiteUrl()}/api/auth/confirm?next=/dashboard`,
    },
  });
  if (error) return { ok: false, error: mapSupabaseAuthError(error.message) };

  if (
    data.user &&
    Array.isArray(data.user.identities) &&
    data.user.identities.length === 0
  ) {
    return {
      ok: false,
      error: "An account with this email already exists. Try signing in.",
    };
  }

  return { ok: true, needsConfirmation: !data.session };
}

export async function signOut(): Promise<void> {
  if (getAppMode() === "demo") {
    const cookieStore = await cookies();
    const token = cookieStore.get(DEMO_SESSION_COOKIE)?.value;
    if (token) await deleteDemoSession(token);
    await clearDemoSessionCookie();
    return;
  }

  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
}

/**
 * Demo mode only: signs into the shared local demo workspace (and seeds it on
 * first use). Disabled whenever Supabase auth is active.
 */
export async function signInDemo(): Promise<AuthResult> {
  if (getAppMode() !== "demo") {
    return {
      ok: false,
      error:
        "The demo workspace is only available in local demo mode. Sign in with your account instead.",
    };
  }

  try {
    const user = await ensureDemoUser();
    await seedDemoWorkspace(user.id);
    const session = await createDemoSession(user.id);
    await setDemoSessionCookie(session.token, session.expiresAt);
    return { ok: true };
  } catch (error) {
    console.error(
      "[auth] Could not open the demo workspace:",
      error instanceof Error ? error.message : "unknown",
    );
    return {
      ok: false,
      error: "Could not open the demo workspace. Please try again.",
    };
  }
}

export { DEMO_SESSION_DAYS };
