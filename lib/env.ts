/**
 * Environment helpers shared by the app, proxy, and scripts.
 * Intentionally free of "server-only" so `proxy.ts` can read the same config.
 */

import { CONTACT_EMAIL, SITE_NAME } from "./site";

export type AppMode = "demo" | "supabase" | "engine";

// Smaller default analysis model: free-tier token-per-minute limits are far
// higher for 20B than 120B, which prevents rate-limit storms during scheduled
// analysis bursts. Override with GROQ_MODEL; the 120B model stays a fallback.
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";
export const DEFAULT_GROQ_FALLBACK_MODELS = [
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b",
] as const;
export const DEFAULT_ADAPTION_MODEL = "glm-5.3-flash";
export const DEFAULT_ADAPTION_BASE_URL = "https://api.prod.adaptionlabs.ai";
export const DEFAULT_ADAPTION_FALLBACK_MODELS: readonly string[] = [];

export type AiProviderKind = "groq" | "adaption";
export const DEFAULT_THREADS_SCOPES =
  "threads_basic,threads_keyword_search,threads_content_publish,threads_read_replies,threads_manage_insights,threads_delete";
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

/** Server-only key used by scheduled/admin jobs; never exposed to the browser. */
export function getSupabaseSecretKey(): string | undefined {
  return read("SUPABASE_SECRET_KEY") ?? read("SUPABASE_SERVICE_ROLE_KEY");
}

/** Shared secret scheduled cron callers send as `Authorization: Bearer <secret>`. */
export function getCronSecret(): string | undefined {
  return read("CRON_SECRET");
}

export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseAnonKey());
}

/**
 * Explicit opt-in for the same-origin Vercel Rust Function deployment.
 * When enabled, Next rewrites `/api/*` to `/api/engine` and the store talks to
 * the Rust engine through this deployment.
 */
export function isRustEngineMode(): boolean {
  const value = read("RUST_ENGINE_ENABLED")?.toLowerCase();
  return value === "true" || value === "1";
}

function normalizeOrigin(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

/** Base URL of the same-origin Vercel Rust engine when engine mode is enabled. */
export function getEngineApiOrigin(): string | undefined {
  if (!isRustEngineMode()) return undefined;
  const vercelHost =
    read("VERCEL_PROJECT_PRODUCTION_URL") ?? read("VERCEL_URL");
  if (vercelHost) return normalizeOrigin(vercelHost);
  const site = read("NEXT_PUBLIC_SITE_URL");
  if (site) return normalizeOrigin(site);
  return "http://localhost:3000";
}

export function isEngineMode(): boolean {
  return getAppMode() === "engine";
}

export function getAppMode(): AppMode {
  if (read("APP_MODE")?.toLowerCase() === "demo") return "demo";
  if (isRustEngineMode()) return "engine";
  return isSupabaseConfigured() ? "supabase" : "demo";
}

export function isDemoMode(): boolean {
  return getAppMode() === "demo";
}

export function getSiteUrl(): string {
  return (read("NEXT_PUBLIC_SITE_URL") ?? DEFAULT_SITE_URL).replace(/\/+$/, "");
}

function readList(name: string): string[] | undefined {
  if (process.env[name] === undefined) return undefined;
  return (process.env[name] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function getGroqConfig(): {
  apiKey?: string;
  /** Ordered, deduplicated keys tried for failover. Primary key is first. */
  apiKeys: string[];
  model: string;
  fallbackModels: string[];
} {
  const model = read("GROQ_MODEL") ?? DEFAULT_GROQ_MODEL;
  const configured = readList("GROQ_FALLBACK_MODELS");
  const fallbackModels = (
    configured === undefined ? [...DEFAULT_GROQ_FALLBACK_MODELS] : configured
  ).filter((candidate) => candidate !== model);
  const primaryKey = read("GROQ_API_KEY");
  const additionalKeys = readList("GROQ_API_KEYS") ?? [];
  const apiKeys = [
    ...new Set(
      [primaryKey, ...additionalKeys].filter(
        (key): key is string => typeof key === "string" && key.length > 0,
      ),
    ),
  ];
  return {
    apiKey: apiKeys[0],
    apiKeys,
    model,
    fallbackModels,
  };
}

export function getAdaptionConfig(): {
  apiKey?: string;
  /** Ordered, deduplicated keys tried for failover. Primary key is first. */
  apiKeys: string[];
  model: string;
  fallbackModels: string[];
  baseUrl: string;
} {
  const model = read("ADAPTION_MODEL") ?? DEFAULT_ADAPTION_MODEL;
  const configured = readList("ADAPTION_FALLBACK_MODELS");
  const fallbackModels = (
    configured === undefined
      ? [...DEFAULT_ADAPTION_FALLBACK_MODELS]
      : configured
  ).filter((candidate) => candidate !== model);
  const primaryKey = read("ADAPTION_API_KEY");
  const additionalKeys = readList("ADAPTION_API_KEYS") ?? [];
  const apiKeys = [
    ...new Set(
      [primaryKey, ...additionalKeys].filter(
        (key): key is string => typeof key === "string" && key.length > 0,
      ),
    ),
  ];
  const baseUrl = (
    read("ADAPTION_BASE_URL") ?? DEFAULT_ADAPTION_BASE_URL
  ).replace(/\/+$/, "");
  return {
    apiKey: apiKeys[0],
    apiKeys,
    model,
    fallbackModels,
    baseUrl,
  };
}

export type AiProviderConfig = {
  provider: AiProviderKind;
  apiKey?: string;
  apiKeys: string[];
  model: string;
  fallbackModels: string[];
  baseUrl?: string;
};

/**
 * Active LLM provider configuration. Adaption takes priority when configured;
 * otherwise the existing Groq configuration is used. Returns null when no
 * provider key is configured so callers can fall back to the local heuristic.
 */
export function getAiProviderConfig(): AiProviderConfig | null {
  const adaption = getAdaptionConfig();
  if (adaption.apiKeys.length > 0) {
    return {
      provider: "adaption",
      apiKey: adaption.apiKey,
      apiKeys: adaption.apiKeys,
      model: adaption.model,
      fallbackModels: adaption.fallbackModels,
      baseUrl: adaption.baseUrl,
    };
  }
  const groq = getGroqConfig();
  if (groq.apiKeys.length > 0) {
    return {
      provider: "groq",
      apiKey: groq.apiKey,
      apiKeys: groq.apiKeys,
      model: groq.model,
      fallbackModels: groq.fallbackModels,
    };
  }
  return null;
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

export const DEFAULT_SEARCH_MAX_KEYWORDS = 20;
export const DEFAULT_SEARCH_MAX_RESULTS = 60;
/** Hard upper bound for a single connector candidate pool fetch. */
export const MAX_SEARCH_CANDIDATE_LIMIT = 600;
export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_AI_ANALYSIS_CAP_PER_SEARCH = 25;
export const DEFAULT_AI_TOKEN_BUDGET_PER_MIN = 7_000;
export const DEFAULT_AI_REQUESTS_PER_MIN = 10;
export const DEFAULT_AI_MIN_REQUEST_INTERVAL_MS = 6_000;
export const DEFAULT_AI_RETRY_BASE_DELAY_MS = 500;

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
      200,
    ),
  };
}

/**
 * Candidate pool requested from a connector before seen/suppressed filtering.
 * The final result still honors the caller's limit, but fetching extra
 * candidates lets fresh posts backfill slots taken by already-seen ones.
 */
export function getSearchCandidateLimit(requestedLimit: number): number {
  const safeLimit = Number.isFinite(requestedLimit)
    ? Math.max(1, Math.floor(requestedLimit))
    : 1;
  return Math.min(
    MAX_SEARCH_CANDIDATE_LIMIT,
    Math.max(safeLimit, safeLimit * 3),
  );
}

export function getAiRequestTimeoutMs(): number {
  return readPositiveInt(
    "AI_REQUEST_TIMEOUT_MS",
    DEFAULT_AI_REQUEST_TIMEOUT_MS,
    1_000,
    120_000,
  );
}

/** Maximum posts per search that are queued for AI analysis. */
export function getAiAnalysisCapPerSearch(): number {
  return readPositiveInt(
    "AI_ANALYSIS_CAP_PER_SEARCH",
    DEFAULT_AI_ANALYSIS_CAP_PER_SEARCH,
    1,
    100,
  );
}

export type AiRateLimitConfig = {
  requestsPerMin: number;
  tokensPerMin: number;
  minIntervalMs: number;
};

/** Client-side budget and pacing shared by every Groq request. */
export function getAiRateLimitConfig(): AiRateLimitConfig {
  return {
    requestsPerMin: readPositiveInt(
      "AI_REQUESTS_PER_MIN",
      DEFAULT_AI_REQUESTS_PER_MIN,
      1,
      120,
    ),
    tokensPerMin: readPositiveInt(
      "AI_TOKEN_BUDGET_PER_MIN",
      DEFAULT_AI_TOKEN_BUDGET_PER_MIN,
      500,
      200_000,
    ),
    minIntervalMs: readPositiveInt(
      "AI_MIN_REQUEST_INTERVAL_MS",
      DEFAULT_AI_MIN_REQUEST_INTERVAL_MS,
      0,
      60_000,
    ),
  };
}

export function getAiRetryBaseDelayMs(): number {
  return readPositiveInt(
    "AI_RETRY_BASE_DELAY_MS",
    DEFAULT_AI_RETRY_BASE_DELAY_MS,
    0,
    10_000,
  );
}

export const DEFAULT_AUTO_REPLY_MIN_INTERVAL_MS = 60_000;
export const DEFAULT_AUTO_REPLY_RATE_LIMIT_BACKOFF_MS = 5 * 60_000;
export const DEFAULT_AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS = 15 * 60_000;
const MAX_REPLY_PACING_MS = 24 * 60 * 60_000;

export type ReplyPacingConfig = {
  /** Minimum delay between two automated Threads replies. 0 disables spacing. */
  minIntervalMs: number;
  /** Cooldown after a Threads `rate_limited` send failure. */
  rateLimitBackoffMs: number;
  /** Auto-resolve window for other global reply alerts. */
  globalErrorCooldownMs: number;
};

/** Server-side persisted pacing/backoff between automated Threads replies. */
export function getReplyPacingConfig(): ReplyPacingConfig {
  return {
    minIntervalMs: readPositiveInt(
      "AUTO_REPLY_MIN_INTERVAL_MS",
      DEFAULT_AUTO_REPLY_MIN_INTERVAL_MS,
      0,
      MAX_REPLY_PACING_MS,
    ),
    rateLimitBackoffMs: readPositiveInt(
      "AUTO_REPLY_RATE_LIMIT_BACKOFF_MS",
      DEFAULT_AUTO_REPLY_RATE_LIMIT_BACKOFF_MS,
      0,
      MAX_REPLY_PACING_MS,
    ),
    globalErrorCooldownMs: readPositiveInt(
      "AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS",
      DEFAULT_AUTO_REPLY_GLOBAL_ERROR_COOLDOWN_MS,
      0,
      MAX_REPLY_PACING_MS,
    ),
  };
}

/**
 * When the AI provider fails (rate limit, provider error, timeout, or an
 * invalid response), fall back to the deterministic local heuristic and label
 * the analysis `demo-heuristic`. Enabled by default; set to `false` to surface
 * failed analyses instead.
 */
export function isAiHeuristicFallbackEnabled(): boolean {
  const explicit = read("AI_FALLBACK_HEURISTIC_ON_429")?.toLowerCase();
  if (explicit === "false" || explicit === "0" || explicit === "no" || explicit === "off") {
    return false;
  }
  return true;
}

export function getDemoDataFile(): string | undefined {
  return read("DEMO_DATA_FILE");
}

/** Server-only Google Maps Platform key used for Places API (New) searches. */
export function getGoogleMapsApiKey(): string | undefined {
  return read("GOOGLE_MAPS_API");
}

export function isGoogleMapsConfigured(): boolean {
  return Boolean(getGoogleMapsApiKey());
}

/** Destination and provider settings for public demo request emails. */
export function getDemoRequestEmailConfig(): {
  toEmail: string;
  fromEmail: string;
  resendApiKey?: string;
  formsubmitToken?: string;
} {
  return {
    toEmail: read("DEMO_REQUEST_TO_EMAIL") ?? CONTACT_EMAIL,
    fromEmail:
      read("DEMO_REQUEST_FROM_EMAIL") ??
      `${SITE_NAME} <onboarding@resend.dev>`,
    resendApiKey: read("RESEND_API_KEY"),
    formsubmitToken: read("DEMO_REQUEST_FORMSUBMIT_TOKEN"),
  };
}

export function isCookieSecure(): boolean {
  const explicit = read("COOKIE_SECURE")?.toLowerCase();
  if (explicit === "true") return true;
  if (explicit === "false") return false;
  return Boolean(process.env.VERCEL);
}
