import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getSupabaseSecretKey, getSupabaseUrl } from "@/lib/env";
import type { SupabaseServerClient } from "./server";

/**
 * Service-role Supabase client for trusted scheduled jobs (learning cron).
 * Bypasses RLS, so callers must still scope every query by an explicit
 * user_id. Returns null when the server-only key is not configured.
 */
export function createSupabaseAdminClient(): SupabaseServerClient | null {
  const url = getSupabaseUrl();
  const secretKey = getSupabaseSecretKey();
  if (!url || !secretKey) return null;
  return createClient(url, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  }) as unknown as SupabaseServerClient;
}
