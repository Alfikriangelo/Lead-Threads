import "server-only";
import { ApiError } from "@/lib/api";

type Bucket = { count: number; resetAt: number };

const globalForLimiter = globalThis as unknown as {
  __tlfRateLimiter?: Map<string, Bucket>;
};

function buckets(): Map<string, Bucket> {
  if (!globalForLimiter.__tlfRateLimiter) {
    globalForLimiter.__tlfRateLimiter = new Map();
  }
  return globalForLimiter.__tlfRateLimiter;
}

export type RateLimitOptions = {
  /** Maximum requests in the window. */
  limit?: number;
  /** Window length in milliseconds. */
  windowMs?: number;
};

/**
 * Small in-memory fixed-window limiter for expensive endpoints. It is scoped
 * per user and action on a single server instance and complements, rather
 * than replaces, provider-side limits.
 */
export function enforceRateLimit(
  userId: string,
  action: string,
  options: RateLimitOptions = {},
): void {
  const limit = options.limit ?? 60;
  const windowMs = options.windowMs ?? 60_000;
  const key = `${userId}:${action}`;
  const now = Date.now();
  const store = buckets();
  const existing = store.get(key);
  if (!existing || existing.resetAt <= now) {
    store.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  if (existing.count >= limit) {
    throw new ApiError(
      "RATE_LIMITED",
      "Too many requests. Wait a moment and try again.",
      429,
    );
  }
  existing.count += 1;
}

export function resetRateLimits(): void {
  buckets().clear();
}
