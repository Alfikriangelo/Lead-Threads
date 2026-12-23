/**
 * Environment helpers shared by the app, proxy, and scripts.
 * Intentionally free of "server-only" so `proxy.ts` can read the same config.
 */

export type AppMode = "demo" | "supabase";

export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-120b";
export const DEFAULT_THREADS_SCOPES = "threads_basic,threads_keyword_search";
export const DEFAULT_SITE_URL = "https://threadsleadfinder.com";

function read(name: string): string | undefined {
  const value = process.env[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function getSupabaseUrl(): string | undefined {
  return read("SUPABASE_URL") ?? read("NEXT_PUBLIC_SUPABASE_URL");
}

export function getSupabaseAnonKey(): string | undefined {
  return read("SUPABASE_ANON_KEY") ?? read("NEXT_PUBLIC_SUPABASE_ANON_KEY");
}

export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseAnonKey());
}

export function getAppMode(): AppMode {
  if (read("APP_MODE")?.toLowerCase() === "demo") return "demo";
  return isSupabaseConfigured() ? "supabase" : "demo";
}

export function isDemoMode(): boolean {
  return getAppMode() === "demo";
}

export function getSiteUrl(): string {
  return (read("NEXT_PUBLIC_SITE_URL") ?? DEFAULT_SITE_URL).replace(/\/+$/, "");
}

export function getGroqConfig(): { apiKey?: string; model: string } {
  return {
    apiKey: read("GROQ_API_KEY"),
    model: read("GROQ_MODEL") ?? DEFAULT_GROQ_MODEL,
  };
}

export function getThreadsConfig(): {
  appId?: string;
  appSecret?: string;
  redirectUri: string;
  scopes: string;
  encryptionKey?: string;
} {
  return {
    appId: read("THREADS_APP_ID"),
    appSecret: read("THREADS_APP_SECRET"),
    redirectUri:
      read("THREADS_REDIRECT_URI") ??
      `${getSiteUrl()}/api/auth/threads/callback`,
    scopes: read("THREADS_SCOPES") ?? DEFAULT_THREADS_SCOPES,
    encryptionKey: read("TOKEN_ENCRYPTION_KEY"),
  };
}

/**
 * The official Meta Threads API connector (OAuth plus keyword search) is
 * optional and disabled by default. The deployment uses ckelepel-threads as
 * its live Threads source unless this flag is explicitly enabled.
 */
export function isMetaThreadsApiEnabled(): boolean {
  return read("THREADS_META_API_ENABLED")?.toLowerCase() === "true";
}

export function isThreadsConfigured(): boolean {
  if (!isMetaThreadsApiEnabled()) return false;
  const config = getThreadsConfig();
  return Boolean(config.appId && config.appSecret && config.encryptionKey);
}

export type CkelepelAuthorizationStatus = "pending" | "approved";

export type CkelepelGate = {
  /** Raw feature flag. Only the exact string "true" enables the connector. */
  enabled: boolean;
  authorizationStatus: CkelepelAuthorizationStatus;
  /** Internal review reference; never expose this value through API responses. */
  reviewReference?: string;
  /**
   * Fail-closed decision. The live connector may only run when the flag is
   * explicitly enabled, the authorization status is "approved", and an
   * internal review reference is recorded. "approved" is a configuration
   * label, not proof of authorization by itself.
   */
  available: boolean;
  reason:
    | "enabled"
    | "disabled"
    | "authorization_pending"
    | "review_reference_missing";
};

export function getCkelepelGate(): CkelepelGate {
  const enabled = read("THREADS_CKELEPEL_ENABLED")?.toLowerCase() === "true";
  const rawStatus = read("THREADS_CKELEPEL_AUTHORIZATION_STATUS")?.toLowerCase();
  const authorizationStatus: CkelepelAuthorizationStatus =
    rawStatus === "approved" ? "approved" : "pending";
  const reviewReference = read("THREADS_CKELEPEL_REVIEW_REFERENCE");

  if (!enabled) {
    return {
      enabled,
      authorizationStatus,
      reviewReference,
      available: false,
      reason: "disabled",
    };
  }
  if (authorizationStatus !== "approved") {
    return {
      enabled,
      authorizationStatus,
      reviewReference,
      available: false,
      reason: "authorization_pending",
    };
  }
  if (!reviewReference) {
    return {
      enabled,
      authorizationStatus,
      reviewReference,
      available: false,
      reason: "review_reference_missing",
    };
  }
  return {
    enabled,
    authorizationStatus,
    reviewReference,
    available: true,
    reason: "enabled",
  };
}

function readPositiveInt(name: string, fallback: number, min: number, max: number): number {
  const value = read(name);
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export const DEFAULT_SEARCH_MAX_KEYWORDS = 5;
export const DEFAULT_SEARCH_MAX_RESULTS = 50;
export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 30_000;

export function getSearchLimits(): { maxKeywords: number; maxResults: number } {
  return {
    maxKeywords: readPositiveInt(
      "SEARCH_MAX_KEYWORDS",
      DEFAULT_SEARCH_MAX_KEYWORDS,
      1,
      20,
    ),
    maxResults: readPositiveInt(
      "SEARCH_MAX_RESULTS",
      DEFAULT_SEARCH_MAX_RESULTS,
      1,
      100,
    ),
  };
}

export function getAiRequestTimeoutMs(): number {
  return readPositiveInt(
    "AI_REQUEST_TIMEOUT_MS",
    DEFAULT_AI_REQUEST_TIMEOUT_MS,
    1_000,
    120_000,
  );
}

export function getDemoDataFile(): string | undefined {
  return read("DEMO_DATA_FILE");
}

export function isCookieSecure(): boolean {
  const explicit = read("COOKIE_SECURE")?.toLowerCase();
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  return Boolean(process.env.VERCEL);
}
