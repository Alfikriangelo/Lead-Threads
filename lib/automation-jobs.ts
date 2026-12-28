import type { AutomationJobRecord } from "@/lib/domain";

/** Pending jobs due for at least this long are treated as orphaned. */
export const STALE_PENDING_AUTOMATION_JOB_MS = 5 * 60_000;

function parseMs(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

/**
 * Whole-row orphan check used by both stores. A pending job is orphaned once
 * it has been due for the stale window; a running job is orphaned when its
 * lease expired (or, for legacy rows without a lease, when it stopped updating).
 */
export function isOrphanedAutomationJob(
  job: Pick<
    AutomationJobRecord,
    "status" | "availableAt" | "leaseExpiresAt" | "updatedAt"
  >,
  options: { nowMs?: number; stalePendingMs?: number } = {},
): boolean {
  const nowMs = options.nowMs ?? Date.now();
  const stalePendingMs = Math.max(0, options.stalePendingMs ?? STALE_PENDING_AUTOMATION_JOB_MS);
  if (job.status === "pending") {
    const availableMs = parseMs(job.availableAt);
    return Number.isFinite(availableMs) && availableMs <= nowMs - stalePendingMs;
  }
  if (job.status !== "running") return false;
  const leaseMs = parseMs(job.leaseExpiresAt);
  if (Number.isFinite(leaseMs)) return leaseMs <= nowMs;
  const updatedMs = parseMs(job.updatedAt);
  return Number.isFinite(updatedMs) && updatedMs <= nowMs - stalePendingMs;
}

/**
 * Whether a user may manually retry this job from the Automation page.
 * Dead-lettered jobs are always retryable; stuck analysis/discovery jobs are
 * retryable so they never sit pending forever without a worker.
 */
export function isRetryableAutomationJob(
  job: Pick<
    AutomationJobRecord,
    "type" | "status" | "availableAt" | "leaseExpiresAt" | "updatedAt"
  >,
  nowMs: number = Date.now(),
): boolean {
  if (job.status === "dead_letter") return true;
  if (job.type !== "analysis" && job.type !== "discovery") return false;
  if (job.status !== "pending" && job.status !== "running") return false;
  return isOrphanedAutomationJob(job, { nowMs });
}

/**
 * Builds the visible durable-job list for the Automation page. Retryable jobs
 * always come first and are never dropped by the display cap, so an old
 * dead-lettered job stays visible (and its Retry button reachable) even after
 * many newer jobs complete. `limit` only caps how many recent non-retryable
 * jobs are appended after the retryable ones.
 */
export function prioritizeAutomationJobsForDisplay<
  T extends Pick<
    AutomationJobRecord,
    "id" | "type" | "status" | "availableAt" | "leaseExpiresAt" | "updatedAt"
  >,
>(
  jobs: readonly T[],
  options: { nowMs?: number; limit?: number } = {},
): T[] {
  const nowMs = options.nowMs ?? Date.now();
  const limit = Math.max(0, Math.floor(options.limit ?? 12));
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const job of jobs) {
    if (seen.has(job.id)) continue;
    seen.add(job.id);
    unique.push(job);
  }
  const retryable = unique
    .filter((job) => isRetryableAutomationJob(job, nowMs))
    .sort((a, b) => {
      const aMs = Date.parse(a.updatedAt);
      const bMs = Date.parse(b.updatedAt);
      return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
    });
  const recent = unique.filter((job) => !isRetryableAutomationJob(job, nowMs));
  const remainingSlots = Math.max(0, limit - retryable.length);
  return [...retryable, ...recent.slice(0, remainingSlots)];
}
