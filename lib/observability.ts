/**
 * Lightweight in-process counters for AI and search observability.
 * No secrets or provider payloads are recorded; only safe event counts.
 */

const globalForMetrics = globalThis as unknown as {
  __tlfMetrics?: Record<string, number>;
};

function metrics(): Record<string, number> {
  if (!globalForMetrics.__tlfMetrics) {
    globalForMetrics.__tlfMetrics = {};
  }
  return globalForMetrics.__tlfMetrics;
}

export function recordMetric(name: string, amount = 1): void {
  if (!Number.isFinite(amount) || amount === 0) return;
  const store = metrics();
  store[name] = (store[name] ?? 0) + amount;
}

export function getMetricsSnapshot(): Record<string, number> {
  return { ...metrics() };
}

export function resetMetrics(): void {
  globalForMetrics.__tlfMetrics = {};
}
