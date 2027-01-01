import "server-only";
import { getReplyPacingConfig, type ReplyPacingConfig } from "@/lib/env";
import type { DataStore } from "@/lib/store/types";

export type ReplyPacingState = {
  allowed: boolean;
  /** Epoch ms when the next automated reply may be sent. Null when allowed. */
  waitUntilMs: number | null;
  reason: string | null;
  lastReplySentAtMs: number | null;
  rateLimitedAtMs: number | null;
};

export type ReplyPacingOptions = {
  store: DataStore;
  userId: string;
  nowMs?: number;
  config?: ReplyPacingConfig;
};

/**
 * Computes persisted pacing between automated Threads replies from the latest
 * sent automated reply and the latest `rate_limited` failure. This state
 * survives cron ticks and serverless invocations, so scheduled sweeps and the
 * minute queue worker cannot burst replies back to back.
 */
export async function getReplyPacingState(
  options: ReplyPacingOptions,
): Promise<ReplyPacingState> {
  const config = options.config ?? getReplyPacingConfig();
  const nowMs = options.nowMs ?? Date.now();

  let lastReplySentAtMs: number | null = null;
  try {
    const sent = await options.store.listAutomationSentReplies(
      options.userId,
      { trigger: "all", limit: 1 },
    );
    const latest = sent
      .map((reply) => (reply.sentAt ? Date.parse(reply.sentAt) : Number.NaN))
      .filter((value) => Number.isFinite(value))
      .sort((a, b) => b - a)[0];
    if (typeof latest === "number") lastReplySentAtMs = latest;
  } catch {
    lastReplySentAtMs = null;
  }

  let rateLimitedAtMs: number | null = null;
  if (config.rateLimitBackoffMs > 0) {
    try {
      const events = await options.store.listAutomationEvents(
        options.userId,
        { kind: "auto_reply_global_error", limit: 20 },
      );
      for (const event of events) {
        if (event.metadata?.code !== "rate_limited") continue;
        const createdMs = Date.parse(event.createdAt);
        if (Number.isFinite(createdMs)) {
          rateLimitedAtMs = createdMs;
          break;
        }
      }
    } catch {
      rateLimitedAtMs = null;
    }
    // A successful automated reply after the rate-limit error shows the
    // provider accepted sends again, so the stale backoff no longer applies.
    if (
      rateLimitedAtMs !== null &&
      lastReplySentAtMs !== null &&
      lastReplySentAtMs >= rateLimitedAtMs
    ) {
      rateLimitedAtMs = null;
    }
  }

  let waitUntilMs = 0;
  let reason: string | null = null;
  if (lastReplySentAtMs !== null && config.minIntervalMs > 0) {
    const next = lastReplySentAtMs + config.minIntervalMs;
    if (next > waitUntilMs) {
      waitUntilMs = next;
      reason = `Reply pacing waits at least ${Math.ceil(config.minIntervalMs / 1000)}s between automated replies.`;
    }
  }
  if (rateLimitedAtMs !== null) {
    const next = rateLimitedAtMs + config.rateLimitBackoffMs;
    if (next > waitUntilMs) {
      waitUntilMs = next;
      reason = "Threads rate-limit backoff is active before the next automated reply.";
    }
  }
  if (waitUntilMs > nowMs) {
    return {
      allowed: false,
      waitUntilMs,
      reason: `${reason ?? "Reply pacing is active."} Next allowed at ${new Date(waitUntilMs).toISOString()}.`,
      lastReplySentAtMs,
      rateLimitedAtMs,
    };
  }
  return {
    allowed: true,
    waitUntilMs: null,
    reason: null,
    lastReplySentAtMs,
    rateLimitedAtMs,
  };
}
