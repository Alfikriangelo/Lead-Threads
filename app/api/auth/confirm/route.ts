import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { getAppMode } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/store/supabase/server";
import { safeNextPath } from "@/lib/validation";

/**
 * Supabase email confirmation / OAuth code landing route. Supports both the
 * PKCE `code` flow and `token_hash` + `type` email links.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const next = safeNextPath(url.searchParams.get("next"));

  if (getAppMode() !== "supabase") {
    return NextResponse.redirect(new URL(next, url));
  }

  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const type = url.searchParams.get("type");
  const supabase = await createSupabaseServerClient();

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(next, url));
  }

  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({
      token_hash: tokenHash,
      type: type as EmailOtpType,
    });
    if (!error) return NextResponse.redirect(new URL(next, url));
  }

  const failed = new URL("/login", url);
  failed.searchParams.set("error", "confirm");
  return NextResponse.redirect(failed);
}
