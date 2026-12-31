import "server-only";
import { ApiError } from "@/lib/api";
import type { ContentDashboard, ContentSettingsPayload } from "@/lib/content";
import { engineData } from "@/lib/engine-api";
import { isEngineMode } from "@/lib/env";

export type ContentServiceResult<T> =
  | { available: true; data: T }
  | { available: false; reason: string };

function unavailableReason(error: unknown): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return "Tech content automation is not available right now.";
}

const NOT_ENGINE_REASON =
  "Tech content automation runs on the shared Rust engine. Enable RUST_ENGINE_ENABLED=true in production to use drafts, publishing, and insight learning.";

export async function getContentDashboardData(): Promise<
  ContentServiceResult<ContentDashboard>
> {
  if (!isEngineMode()) {
    return { available: false, reason: NOT_ENGINE_REASON };
  }
  try {
    const data = await engineData<ContentDashboard>("/api/content/dashboard");
    return { available: true, data };
  } catch (error) {
    return { available: false, reason: unavailableReason(error) };
  }
}

export async function getContentSettingsData(): Promise<
  ContentServiceResult<ContentSettingsPayload>
> {
  if (!isEngineMode()) {
    return { available: false, reason: NOT_ENGINE_REASON };
  }
  try {
    const data = await engineData<ContentSettingsPayload>(
      "/api/content/settings",
    );
    return { available: true, data };
  } catch (error) {
    return { available: false, reason: unavailableReason(error) };
  }
}
