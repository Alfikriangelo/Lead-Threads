import "server-only";
import { getAiRateLimitConfig } from "@/lib/env";
import { recordMetric } from "@/lib/observability";

const WINDOW_MS = 60_000;

export type AiLimiterOptions = {
  requestsPerMin: number;
  tokensPerMin: number;
  minIntervalMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

type TokenEvent = { at: number; tokens: number };

/**
 * Client-side AI request gate. Serializes requests, enforces minimum pacing,
 * and keeps both request and estimated-token usage inside per-minute budgets.
 * It complements provider limits and never exposes credentials.
 */
export class AiRequestLimiter {
  private readonly events: TokenEvent[] = [];
  private lastRequestAt = Number.NEGATIVE_INFINITY;
  private tail: Promise<void> = Promise.resolve();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: AiLimiterOptions) {
    this.now = options.now ?? (() => Date.now());
    this.sleep =
      options.sleep ??
      ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  }

  /**
   * Reserves a request slot. When `deadlineAt` is supplied, returns false
   * instead of sleeping past the caller's absolute epoch-ms deadline.
   */
  acquire(estimatedTokens: number, deadlineAt?: number): Promise<boolean> {
    const run = this.tail.then(() =>
      this.waitForSlot(Math.max(0, Math.ceil(estimatedTokens)), deadlineAt),
    );
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private pruneEvents(now: number): TokenEvent[] {
    while (this.events.length > 0 && now - this.events[0].at >= WINDOW_MS) {
      this.events.shift();
    }
    return this.events;
  }

  /**
   * True when the next request would wait for the per-minute request or token
   * budget. Used to skip optional AI work (such as goal planning) when quota is
   * nearly exhausted so the remaining budget is kept for post analysis.
   */
  isSaturated(estimatedTokens = 0): boolean {
    const now = this.now();
    const events = this.pruneEvents(now);
    if (events.length >= this.options.requestsPerMin) return true;
    const tokensUsed = events.reduce((sum, event) => sum + event.tokens, 0);
    const requested = Math.min(
      Math.max(0, Math.ceil(estimatedTokens)),
      this.options.tokensPerMin,
    );
    return tokensUsed + requested > this.options.tokensPerMin;
  }

  private async waitForSlot(
    requestedTokens: number,
    deadlineAt?: number,
  ): Promise<boolean> {
    const {
      requestsPerMin,
      tokensPerMin,
      minIntervalMs,
    } = this.options;
    const tokens = Math.min(requestedTokens, tokensPerMin);

    for (;;) {
      const now = this.now();
      if (deadlineAt !== undefined && now >= deadlineAt) return false;
      const events = this.pruneEvents(now);
      const tokensUsed = events.reduce(
        (sum, event) => sum + event.tokens,
        0,
      );
      let waitMs = 0;

      const pacingWait = this.lastRequestAt + minIntervalMs - now;
      if (Number.isFinite(pacingWait) && pacingWait > waitMs) {
        waitMs = pacingWait;
      }

      if (this.events.length >= requestsPerMin) {
        waitMs = Math.max(
          waitMs,
          this.events[0].at + WINDOW_MS - now,
        );
      }

      if (tokensUsed + tokens > tokensPerMin && this.events.length > 0) {
        let needed = tokensUsed + tokens - tokensPerMin;
        for (const event of this.events) {
          needed -= event.tokens;
          waitMs = Math.max(waitMs, event.at + WINDOW_MS - now);
          if (needed <= 0) break;
        }
      }

      if (waitMs <= 0) {
        this.events.push({ at: now, tokens });
        this.lastRequestAt = now;
        return true;
      }

      // Do not start a sleep that would wake after the caller's deadline.
      if (deadlineAt !== undefined && now + waitMs >= deadlineAt) {
        return false;
      }

      recordMetric("ai_rate_limiter_waits_total");
      await this.sleep(Math.max(1, Math.ceil(waitMs)));
    }
  }
}

const globalForLimiter = globalThis as unknown as {
  __tlfAiLimiter?: { key: string; limiter: AiRequestLimiter };
};

/** Shared limiter configured from environment values (recreated if they change). */
export function getAiRequestLimiter(): AiRequestLimiter {
  const config = getAiRateLimitConfig();
  const key = `${config.requestsPerMin}:${config.tokensPerMin}:${config.minIntervalMs}`;
  if (!globalForLimiter.__tlfAiLimiter || globalForLimiter.__tlfAiLimiter.key !== key) {
    globalForLimiter.__tlfAiLimiter = {
      key,
      limiter: new AiRequestLimiter(config),
    };
  }
  return globalForLimiter.__tlfAiLimiter.limiter;
}

export function resetAiRequestLimiter(): void {
  globalForLimiter.__tlfAiLimiter = undefined;
}
