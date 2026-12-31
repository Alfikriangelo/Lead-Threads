import "server-only";
import { ApiError } from "@/lib/api";
import { getAppMode } from "@/lib/env";
import { DemoStore } from "./demo-store";
import { createSupabaseAdminClient } from "./supabase/admin";
import { createSupabaseServerClient } from "./supabase/server";
import { SupabaseStore } from "./supabase-store";
import { EngineStore } from "./engine-store";
import type { DataStore } from "./types";

export type { DataStore } from "./types";

/**
 * Returns the storage implementation for the active mode. Callers must still
 * pass the authenticated userId to every method.
 */
export async function getStore(): Promise<DataStore> {
  const mode = getAppMode();
  if (mode === "engine") {
    return new EngineStore();
  }
  if (mode === "supabase") {
    return new SupabaseStore(await createSupabaseServerClient());
  }
  return new DemoStore();
}

/**
 * Trusted storage for scheduled/admin jobs without a signed-in user. In
 * Supabase mode it requires the server-only secret key; demo mode uses the
 * same local JSON workspace as getStore().
 */
export async function getAdminStore(): Promise<DataStore> {
  if (getAppMode() === "engine") {
    throw new ApiError(
      "ADMIN_NOT_AVAILABLE",
      "Scheduled jobs run in the Rust engine.",
      503,
    );
  }
  if (getAppMode() === "supabase") {
    const client = createSupabaseAdminClient();
    if (!client) {
      throw new ApiError(
        "ADMIN_NOT_CONFIGURED",
        "Scheduled jobs are currently unavailable.",
        503,
      );
    }
    return new SupabaseStore(client);
  }
  return new DemoStore();
}
