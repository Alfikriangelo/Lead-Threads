import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getAppMode, getSupabaseAnonKey, getSupabaseUrl } from "@/lib/env";

/**
 * Refreshes the Supabase auth session cookies on app routes. In demo mode
 * there is nothing to refresh; demo sessions are validated by the layout.
 */
export async function proxy(request: NextRequest) {
  if (getAppMode() !== "supabase") {
    return NextResponse.next();
  }

  const url = getSupabaseUrl();
  const anonKey = getSupabaseAnonKey();
  if (!url || !anonKey) {
    return NextResponse.next();
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  try {
    await supabase.auth.getUser();
  } catch {
    // A failed refresh should not break public pages or login.
  }

  return response;
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/search/:path*",
    "/leads/:path*",
    "/history/:path*",
    "/settings/:path*",
    "/login",
    "/register",
    "/request-demo",
    "/api/:path*",
  ],
};
