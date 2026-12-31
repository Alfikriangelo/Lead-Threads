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

import type { AutomationMetadata } from "@/lib/domain";

const SECRET_KEY_PATTERN =
  /(secret|password|passwd|token|cookie|authorization|credential|api[_-]?key|apikey|private|prompt|payload|raw|content|body|email)/i;
const SECRET_VALUE_PATTERN =
  /(?:\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\bgsk_[A-Za-z0-9]+|\bsk-[A-Za-z0-9_-]{8,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/i;

/** Keeps only short primitive values under non-secret keys. */
export function sanitizeAutomationMetadata(
  value: unknown,
): AutomationMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: AutomationMetadata = {};
  for (const [rawKey, rawValue] of Object.entries(
    value as Record<string, unknown>,
  )) {
    const key = rawKey.trim().slice(0, 80);
    if (!key || SECRET_KEY_PATTERN.test(key)) continue;
    if (
      rawValue === null ||
      typeof rawValue === "boolean" ||
      (typeof rawValue === "number" && Number.isFinite(rawValue))
    ) {
      result[key] = rawValue;
      continue;
    }
    if (typeof rawValue === "string") {
      const cleaned = rawValue.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
      if (!cleaned || cleaned.length > 240) continue;
      if (SECRET_VALUE_PATTERN.test(cleaned)) continue;
      result[key] = cleaned;
    }
  }
  return result;
}

/** Removes control characters and obvious credentials from event text. */
export function sanitizeAutomationText(
  value: unknown,
  maxLength = 240,
): string {
  if (typeof value !== "string") return "";
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  const redacted = cleaned.replace(
    new RegExp(SECRET_VALUE_PATTERN.source, "gi"),
    "[redacted]",
  );
  return redacted.slice(0, maxLength);
}
