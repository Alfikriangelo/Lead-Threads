import "server-only";
import { getAppMode } from "@/lib/env";
import { DemoStore } from "./demo-store";
import { createSupabaseServerClient } from "./supabase/server";
import { SupabaseStore } from "./supabase-store";
import type { DataStore } from "./types";

export type { DataStore } from "./types";

/**
 * Returns the storage implementation for the active mode. Callers must still
 * pass the authenticated userId to every method.
 */
export async function getStore(): Promise<DataStore> {
  if (getAppMode() === "supabase") {
    return new SupabaseStore(await createSupabaseServerClient());
  }
  return new DemoStore();
}
