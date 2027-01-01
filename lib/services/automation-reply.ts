import "server-only";
import { AiError } from "@/lib/ai";
import {
  analysisMatchesScheduleGoal,
  effectiveGoalForSchedule,
} from "@/lib/ai/goal";
import { ConnectorError } from "@/lib/connectors/types";
import {
  AUTO_REPLY_MIN_SCORE,
  type SearchHistoryRecord,
  type SearchResultItem,
  type SearchSchedule,
  type SearchScheduleRunTrigger,
} from "@/lib/domain";
import {
  getQuickSearchDateRange,
  isWithinWibDateRange,
} from "@/lib/search-date-range";
import type { DataStore } from "@/lib/store/types";
import {
  recordAutomationEventSafe,
  raiseAutomationAlertSafe,
  resolveAutomationAlertSafe,
  safeErrorText,
} from "./automation-observability";
import { getReplyPacingConfig } from "@/lib/env";
import { isReplyDraftStaleForFeedback } from "./reply-quality";
import { getReplyPacingState } from "./reply-pacing";
import {
  generateDraftReplyForLead,
  getReplySendReadinessForUser,
  isAlreadyCommentedReplyError,
  saveLeadForUser,
  sendReplyForUser,
} from "./leads";

const GLOBAL_REPLY_ERROR_CODES = new Set<ConnectorError["code"]>([
  "rate_limited",
  "token_expired",
  "not_connected",
  "not_authorized",
  "not_configured",
  "disabled",
]);

const RECURRING_REPLY_ERROR_WINDOW_MS = 60 * 60_000;
const RECURRING_REPLY_ERROR_THRESHOLD = 3;

function countEventsInRecurringWindow(
  events: Awaited<ReturnType<DataStore["listAutomationEvents"]>>,
  nowMs: number,
): number {
  const cutoff = nowMs - RECURRING_REPLY_ERROR_WINDOW_MS;
  return events.filter((event) => {
    if (event.metadata?.permanent === true) return false;
    const createdMs = Date.parse(event.createdAt);
    return Number.isFinite(createdMs) && createdMs >= cutoff;
  }).length;
}

async function countRecentAutoReplyErrors(
  store: DataStore,
  userId: string,
  nowMs: number = Date.now(),
): Promise<number> {
  try {
    const events = await store.listAutomationEvents(userId, {
      kind: "auto_reply_error",
      limit: 50,
    });
    return countEventsInRecurringWindow(events, nowMs);
  } catch {
    return 0;
  }
}

/**
 * Resolves the recurring auto-reply alert once fewer than the threshold of
 * non-permanent errors remain inside the rolling hour window. Runs on every
 * scheduler tick so an old alert cannot stay active merely because no new
 * reply was sent.
 */
export async function reconcileRecurringReplyErrorAlert(
  store: DataStore,
  userId: string,
  nowMs: number = Date.now(),
): Promise<void> {
  let events;
  try {
    events = await store.listAutomationEvents(userId, {
      kind: "auto_reply_error",
      limit: 50,
    });
  } catch {
    events = null;
  }
  if (
    events &&
    countEventsInRecurringWindow(events, nowMs) <
      RECURRING_REPLY_ERROR_THRESHOLD
  ) {
    await resolveAutomationAlertSafe(
      store,
      userId,
      "auto_reply_recurring_error",
    );
  }
  await reconcileGlobalReplyErrorAlert(store, userId, nowMs);
}

/**
 * Clears a stale `auto_reply_global_error` alert after its cooldown expires or
 * after a later automated reply succeeds. Cooldown is the rate-limit backoff
 * for `rate_limited` failures and the configured global-error cooldown for
 * other provider/connection failures. Active errors are re-raised on retry.
 */
async function reconcileGlobalReplyErrorAlert(
  store: DataStore,
  userId: string,
  nowMs: number,
): Promise<void> {
  let alerts;
  try {
    alerts = await store.listAutomationAlerts(userId, {
      includeResolved: false,
      limit: 50,
    });
  } catch {
    return;
  }
  const alert = alerts.find(
    (item) => item.alertKey === "auto_reply_global_error",
  );
  if (!alert) return;

  let latestErrorMs = Date.parse(alert.lastSeenAt);
  if (!Number.isFinite(latestErrorMs)) latestErrorMs = Date.parse(alert.createdAt);
  let latestErrorCode =
    typeof alert.metadata?.code === "string" ? alert.metadata.code : null;
  try {
    const events = await store.listAutomationEvents(userId, {
      kind: "auto_reply_global_error",
      limit: 20,
    });
    for (const event of events) {
      const code =
        typeof event.metadata?.code === "string" ? event.metadata.code : null;
      if (latestErrorCode === null && code !== null) latestErrorCode = code;
      const createdMs = Date.parse(event.createdAt);
      if (!Number.isFinite(createdMs)) continue;
      if (!Number.isFinite(latestErrorMs) || createdMs > latestErrorMs) {
        latestErrorMs = createdMs;
        latestErrorCode = code;
      }
      break;
    }
  } catch {
    // Fall back to the alert timestamps/code above.
  }

  try {
    const sent = await store.listAutomationSentReplies(userId, {
      trigger: "all",
      limit: 1,
    });
    const sentMs = sent[0]?.sentAt ? Date.parse(sent[0].sentAt) : Number.NaN;
    if (Number.isFinite(sentMs) && (!Number.isFinite(latestErrorMs) || sentMs >= latestErrorMs)) {
      await resolveAutomationAlertSafe(
        store,
        userId,
        "auto_reply_global_error",
      );
      return;
    }
  } catch {
    // Cooldown check below still applies.
  }

  const pacing = getReplyPacingConfig();
  const cooldownMs =
    latestErrorCode === "rate_limited"
      ? pacing.rateLimitBackoffMs
      : pacing.globalErrorCooldownMs;
  if (
    cooldownMs <= 0 ||
    !Number.isFinite(latestErrorMs) ||
    nowMs >= latestErrorMs + cooldownMs
  ) {
    await resolveAutomationAlertSafe(
      store,
      userId,
      "auto_reply_global_error",
    );
  }
}

async function maybeRaiseRecurringReplyErrorAlert(
  store: DataStore,
  userId: string,
  input: { leadId: string; postId: string; message: string },
): Promise<void> {
  const count = await countRecentAutoReplyErrors(store, userId);
  if (count < RECURRING_REPLY_ERROR_THRESHOLD) return;
  await raiseAutomationAlertSafe(store, userId, {
    alertKey: "auto_reply_recurring_error",
    severity: "warning",
    title: "Auto-reply failures are recurring",
    message: `${count} replies failed in the last hour. Latest: ${input.message}`,
    metadata: {
      count,
      windowMinutes: 60,
      leadId: input.leadId,
      postId: input.postId,
    },
  });
}

export type AutomationSendState = {
  maxReplies: number;
  replied: number;
  leadsSaved: number;
  errors: string[];
  blockedReasons: Set<string>;
  incomplete: boolean;
  halted: boolean;
};

export function createAutomationSendState(
  maxRepliesPerRun: number,
): AutomationSendState {
  return {
    maxReplies: Math.max(0, Math.floor(maxRepliesPerRun)),
    replied: 0,
    leadsSaved: 0,
    errors: [],
    blockedReasons: new Set<string>(),
    incomplete: false,
    halted: false,
  };
}

/**
 * Rebuilds the per-run reply budget from the schedule's last scheduled run.
 * Replies sent after that run by the minute worker count against the same
 * maxRepliesPerRun cap so overlapping workers never exceed the configured cap.
 */
export async function loadScheduledAutomationSendState(input: {
  store: DataStore;
  schedule: Pick<
    SearchSchedule,
    "userId" | "maxRepliesPerRun" | "lastRunAt" | "lastRepliedCount"
  >;
  nowMs: number;
}): Promise<AutomationSendState> {
  const state = createAutomationSendState(input.schedule.maxRepliesPerRun);
  const lastRunMs = input.schedule.lastRunAt
    ? Date.parse(input.schedule.lastRunAt)
    : Number.NaN;
  let alreadySent = 0;
  if (
    Number.isFinite(lastRunMs) &&
    lastRunMs <= input.nowMs &&
    input.schedule.lastRunAt
  ) {
    alreadySent =
      Math.max(0, input.schedule.lastRepliedCount) +
      (await input.store.countAutomationSentRepliesSince(
        input.schedule.userId,
        input.schedule.lastRunAt,
      ));
  } else {
    alreadySent = await input.store.countAutomationSentRepliesSince(
      input.schedule.userId,
      new Date(input.nowMs - 60 * 60_000).toISOString(),
    );
  }
  state.replied = Math.min(state.maxReplies, alreadySent);
  return state;
}

export type ScheduledAutomationOptions = {
  /** Whether the work came from the scheduled sweep or a manual Run now. */
  trigger: SearchScheduleRunTrigger;
  /** A manual scheduler run may finish even if the saved schedule is disabled. */
  allowDisabledSchedule?: boolean;
  /** Absolute epoch-ms deadline for auto-send work in this invocation. */
  deadlineAt?: number;
  /** Shared run budget so immediate and stage sends respect maxRepliesPerRun. */
  state?: AutomationSendState;
};

export type ImmediateAutomationContext = {
  history: SearchHistoryRecord;
  schedule: SearchSchedule;
  trigger: SearchScheduleRunTrigger;
  allowDisabledSchedule: boolean;
  now: () => Date;
  deadlineAt: number;
  state: AutomationSendState;
};

export type AutomatedReplyOutcome =
  | { kind: "sent" }
  | { kind: "skipped" }
  | { kind: "blocked"; reason: string }
  | { kind: "incomplete" }
  | { kind: "error"; message: string }
  | { kind: "global_error"; message: string };

function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message.replace(/\s+/g, " ").trim().slice(0, 240);
  }
  return fallback;
}

function normalizeScheduleScope(value: string | undefined | null): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeScopeKeywords(keywords: readonly string[] | undefined): string[] {
  return [
    ...new Set(
      (keywords ?? [])
        .map((keyword) => normalizeScheduleScope(keyword))
        .filter(Boolean),
    ),
  ].sort();
}

/**
 * Scope work to the schedule's current goal (or keywords when no goal is set).
 * Changing the goal must not auto-send replies to older searches that were
 * planned for a different goal.
 */
export function historyMatchesScheduleScope(
  schedule: Pick<SearchSchedule, "goal" | "keywords">,
  history: SearchHistoryRecord,
): boolean {
  const scheduleGoal = normalizeScheduleScope(schedule.goal);
  if (scheduleGoal) {
    return normalizeScheduleScope(history.parameters.goal) === scheduleGoal;
  }
  if (normalizeScheduleScope(history.parameters.goal)) return false;
  const scheduleKeywords = normalizeScopeKeywords(schedule.keywords);
  const historyKeywords = normalizeScopeKeywords(history.parameters.keywords);
  return (
    scheduleKeywords.length > 0 &&
    scheduleKeywords.join("\u0000") === historyKeywords.join("\u0000")
  );
}

export function isSendableLeadStatus(status: string): boolean {
  return (
    status !== "Contacted" &&
    status !== "Converted" &&
    status !== "Not Interested"
  );
}

/**
 * Older scheduled histories may still contain posts fetched before the fresh
 * 7-day window existed. Never save or auto-send those stale posts.
 */
export function isInScheduleFreshnessWindow(
  publishedAt: string | null | undefined,
  now: Date,
): boolean {
  const { dateFrom, dateTo } = getQuickSearchDateRange("1w", now);
  return isWithinWibDateRange(publishedAt, dateFrom, dateTo);
}

/**
 * Publishes one automated reply for a scheduled item after re-checking every
 * eligibility rule. Callers own the per-run reply budget and lead creation.
 */
export async function sendAutomatedReplyForScheduledItem(input: {
  store: DataStore;
  userId: string;
  history: SearchHistoryRecord;
  item: SearchResultItem;
  schedule: SearchSchedule;
  trigger: SearchScheduleRunTrigger;
  allowDisabledSchedule?: boolean;
  now: () => Date;
  deadlineAt: number;
}): Promise<AutomatedReplyOutcome> {
  const {
    store,
    userId,
    history,
    item,
    schedule,
    trigger,
    allowDisabledSchedule = false,
    now,
    deadlineAt,
  } = input;

  if (!schedule.autoReply) return { kind: "skipped" };
  if (!schedule.enabled && !allowDisabledSchedule) return { kind: "skipped" };
  if (!isInScheduleFreshnessWindow(item.post.publishedAt, now())) {
    return { kind: "skipped" };
  }
  if (!item.analysis?.isRelevant) return { kind: "skipped" };
  if (
    !analysisMatchesScheduleGoal(
      item.analysis,
      effectiveGoalForSchedule(schedule),
    )
  ) {
    return { kind: "skipped" };
  }
  // Auto-send is reserved for High priority leads (score 75+). Lower-scoring
  // relevant posts still become leads for manual review and follow-up.
  if (item.analysis.score < AUTO_REPLY_MIN_SCORE) return { kind: "skipped" };
  if (now().getTime() >= deadlineAt) return { kind: "incomplete" };

  const pacing = await getReplyPacingState({
    store,
    userId,
    nowMs: now().getTime(),
  });
  if (!pacing.allowed) {
    if (trigger === "hourly") return { kind: "incomplete" };
    const reason = pacing.reason ?? "Automated replies are cooling down.";
    await recordAutomationEventSafe(store, userId, {
      kind: "auto_reply_blocked",
      level: "warning",
      message: reason,
      metadata: {
        postId: item.post.id,
        pacing: true,
        waitUntil: pacing.waitUntilMs
          ? new Date(pacing.waitUntilMs).toISOString()
          : null,
      },
    });
    return { kind: "blocked", reason };
  }

  const lead = await store.findLeadByPost(userId, item.post.id);
  if (!lead) return { kind: "skipped" };
  const detail = await store.getLeadDetail(userId, lead.id);
  if (!detail) return { kind: "skipped" };
  if (detail.replies.some((reply) => Boolean(reply.sentAt))) {
    return { kind: "skipped" };
  }
  if (!isSendableLeadStatus(detail.status)) return { kind: "skipped" };

  const readiness = await getReplySendReadinessForUser(userId, item.post, {
    store,
  });
  if (!readiness.ready) {
    if (readiness.postSendable && readiness.reason) {
      await recordAutomationEventSafe(store, userId, {
        kind: "auto_reply_blocked",
        level: "warning",
        message: readiness.reason,
        metadata: { postId: item.post.id, leadId: lead.id },
      });
      return { kind: "blocked", reason: readiness.reason };
    }
    return { kind: "skipped" };
  }

  // Durable reply job: attempts are bounded and exhausted jobs dead-letter
  // until a human retries them from the lead page.
  const createdAtMs = now().getTime();
  const claimNowIso = new Date(createdAtMs).toISOString();
  const jobLeaseMs = 2 * 60_000;
  let replyJobId: string | null = null;
  try {
    const queued = await store.enqueueAutomationJob({
      userId,
      type: "reply",
      dedupeKey: `reply:${history.id}:${item.post.id}`,
      maxAttempts: 3,
      availableAt: claimNowIso,
      payload: { leadId: lead.id, historyId: history.id },
    });
    if (queued.status === "completed" || queued.status === "dead_letter") {
      return { kind: "skipped" };
    }
    const claimedJob = await store.claimAutomationJob({
      userId,
      types: ["reply"],
      jobId: queued.id,
      nowIso: claimNowIso,
      leaseExpiresAt: new Date(createdAtMs + jobLeaseMs).toISOString(),
    });
    if (!claimedJob) return { kind: "skipped" };
    replyJobId = claimedJob.id;
  } catch {
    // Queue bookkeeping must not block the atomic reply claim below.
    replyJobId = null;
  }
  const finishReplyJob = async (): Promise<void> => {
    if (!replyJobId) return;
    try {
      await store.completeAutomationJob(userId, replyJobId);
    } catch {
      // Best effort; the sent reply/claim is the source of truth.
    }
  };
  const retryReplyJob = async (): Promise<void> => {
    if (!replyJobId) return;
    try {
      await store.retryAutomationJob(userId, replyJobId);
    } catch {
      // Best effort.
    }
  };
  const failReplyJob = async (
    message: string,
    deadLetter = false,
  ): Promise<void> => {
    if (!replyJobId) return;
    try {
      await store.failAutomationJob(userId, replyJobId, {
        error: message,
        deadLetter,
      });
    } catch {
      // Best effort.
    }
  };

  // Atomic per-post claim with a lease so scheduled and minute workers (or
  // concurrent requests) can never publish two replies for the same post.
  let claimedReply = false;
  try {
    const claim = await store.claimAutomationReply({
      userId,
      postId: item.post.id,
      leadId: lead.id,
      historyId: history.id,
      nowIso: claimNowIso,
      leaseExpiresAt: new Date(createdAtMs + 2 * 60_000).toISOString(),
    });
    if (!claim) {
      await retryReplyJob();
      return { kind: "skipped" };
    }
    claimedReply = true;
  } catch (error) {
    const message = safeErrorMessage(
      error,
      "Could not lock this post for an automated reply.",
    );
    await failReplyJob(message);
    await recordAutomationEventSafe(store, userId, {
      kind: "auto_reply_claim_error",
      level: "error",
      message,
      metadata: { postId: item.post.id, leadId: lead.id },
    });
    return { kind: "error", message };
  }
  const releaseReplyClaim = async (): Promise<void> => {
    if (!claimedReply) return;
    claimedReply = false;
    try {
      await store.releaseAutomationReply(userId, item.post.id);
    } catch {
      // The lease expiry remains the recovery path.
    }
  };

  try {
    let draft = detail.replies.find((reply) => !reply.sentAt);
    if (
      draft &&
      (await isReplyDraftStaleForFeedback(store, userId, draft.createdAt))
    ) {
      draft = undefined;
    }
    if (!draft) {
      draft = await generateDraftReplyForLead(userId, lead.id, {
        store,
        now,
        deadlineAt,
      });
    }
    if (now().getTime() >= deadlineAt) {
      await releaseReplyClaim();
      await retryReplyJob();
      return { kind: "incomplete" };
    }
    const sent = await sendReplyForUser(userId, draft.id, draft.generatedContent, {
      store,
      now,
      deadlineAt,
      sendSource:
        trigger === "hourly" ? "hourly_automation" : "manual_automation",
    });
    try {
      await store.updateLead(userId, lead.id, { status: "Contacted" });
    } catch {
      // The reply was already published; a failed status update must not
      // trigger a duplicate send on the next run.
    }
    try {
      await store.completeAutomationReply(userId, item.post.id, {
        replyId: sent.id,
      });
    } catch {
      // The sent reply and lead status still prevent future duplicates.
    }
    await finishReplyJob();
    try {
      await store.upsertReplyOutcome({
        userId,
        replyId: sent.id,
        leadId: lead.id,
        sentAt: sent.sentAt,
        modelProvider: draft.modelProvider,
        promptVersion: detail.analysis.promptVersion ?? null,
        leadScore: detail.analysis.score,
        leadCategory: detail.analysis.classification,
      });
    } catch {
      // Quality feedback can be recorded later from the lead page.
    }
    await recordAutomationEventSafe(store, userId, {
      kind: "auto_reply_sent",
      level: "info",
      message: "Automated reply sent.",
      metadata: {
        postId: item.post.id,
        leadId: lead.id,
        replyId: sent.id,
        trigger,
        score: detail.analysis.score,
      },
    });
    if (
      (await countRecentAutoReplyErrors(store, userId)) <
      RECURRING_REPLY_ERROR_THRESHOLD
    ) {
      await resolveAutomationAlertSafe(
        store,
        userId,
        "auto_reply_recurring_error",
      );
    }
    await resolveAutomationAlertSafe(
      store,
      userId,
      "auto_reply_global_error",
    );
    return { kind: "sent" };
  } catch (error) {
    if (isAlreadyCommentedReplyError(error)) {
      // The connected account already commented on this post (for example
      // manually in the Threads app). Record it as contacted so future runs
      // skip it instead of checking and skipping on every sweep.
      try {
        await store.updateLead(userId, lead.id, { status: "Contacted" });
      } catch {
        // Best effort; the comment check still prevents duplicate replies.
      }
      try {
        await store.completeAutomationReply(userId, item.post.id);
      } catch {
        // Best effort.
      }
      await finishReplyJob();
      await recordAutomationEventSafe(store, userId, {
        kind: "auto_reply_already_commented",
        level: "info",
        message: "The connected account already commented on this post.",
        metadata: { postId: item.post.id, leadId: lead.id },
      });
      return { kind: "skipped" };
    }
    if (
      now().getTime() >= deadlineAt ||
      (error instanceof AiError && error.deadlineExhausted)
    ) {
      await releaseReplyClaim();
      await retryReplyJob();
      return { kind: "incomplete" };
    }
    const message = safeErrorMessage(
      error,
      "Could not send an automated reply.",
    );
    const permanent =
      error instanceof ConnectorError && error.permanent === true;
    await releaseReplyClaim();
    if (permanent) {
      // The post itself cannot be replied to (deleted, private, restricted,
      // or its media ID could not be resolved). Retrying or dead-lettering
      // would only create repeated failure alerts, so treat it as a terminal
      // skip and keep the job completed.
      await finishReplyJob();
      await recordAutomationEventSafe(store, userId, {
        kind: "auto_reply_blocked",
        level: "warning",
        message,
        metadata: {
          postId: item.post.id,
          leadId: lead.id,
          trigger,
          permanent: true,
          ...(error instanceof ConnectorError ? { code: error.code } : {}),
        },
      });
      return { kind: "skipped" };
    }
    // Transient errors keep bounded retry/backoff ownership on the reply job.
    await failReplyJob(message, false);
    const globalError =
      error instanceof ConnectorError &&
      GLOBAL_REPLY_ERROR_CODES.has(error.code);
    await recordAutomationEventSafe(store, userId, {
      kind: globalError ? "auto_reply_global_error" : "auto_reply_error",
      level: "error",
      message,
      metadata: {
        postId: item.post.id,
        leadId: lead.id,
        trigger,
        permanent,
        ...(error instanceof ConnectorError ? { code: error.code } : {}),
      },
    });
    if (globalError) {
      await raiseAutomationAlertSafe(store, userId, {
        alertKey: "auto_reply_global_error",
        severity: "error",
        title: "Automated replies are halted",
        message,
        metadata: {
          leadId: lead.id,
          postId: item.post.id,
          ...(error instanceof ConnectorError ? { code: error.code } : {}),
        },
      });
      return { kind: "global_error", message };
    }
    await maybeRaiseRecurringReplyErrorAlert(store, userId, {
      leadId: lead.id,
      postId: item.post.id,
      message,
    });
    return { kind: "error", message };
  }
}

export function recordAutomationOutcome(
  state: AutomationSendState,
  outcome: AutomatedReplyOutcome,
): void {
  switch (outcome.kind) {
    case "sent":
      state.replied += 1;
      break;
    case "blocked":
      state.blockedReasons.add(outcome.reason);
      break;
    case "error":
      state.errors.push(outcome.message);
      break;
    case "global_error":
      state.errors.push(outcome.message);
      state.halted = true;
      break;
    case "incomplete":
      state.incomplete = true;
      break;
    case "skipped":
      break;
  }
}

/**
 * Saves a matching scheduled lead as soon as its analysis completes and, when
 * auto-send is enabled, sends the reply in the same moment instead of waiting
 * for the next scheduled automation pass.
 */
export async function handleScheduledAnalysisItem(input: {
  store: DataStore;
  userId: string;
  item: SearchResultItem;
  context: ImmediateAutomationContext;
}): Promise<void> {
  const { store, userId, item, context } = input;
  const { history, schedule, state } = context;
  if (!isInScheduleFreshnessWindow(item.post.publishedAt, context.now())) {
    return;
  }
  if (!item.analysis?.isRelevant) return;
  if (
    !analysisMatchesScheduleGoal(
      item.analysis,
      effectiveGoalForSchedule(schedule),
    )
  ) {
    return;
  }

  // Durable analysis dispatch job: tracks bounded attempts/retries for the
  // save-lead-and-auto-reply stage that follows classification.
  let analysisJobId: string | null = null;
  try {
    const nowMs = context.now().getTime();
    const queued = await store.enqueueAutomationJob({
      userId,
      type: "analysis",
      dedupeKey: `analysis:${history.id}:${item.post.id}`,
      maxAttempts: 3,
      availableAt: new Date(nowMs).toISOString(),
      payload: { historyId: history.id, postId: item.post.id },
    });
    if (queued.status === "completed" || queued.status === "dead_letter") {
      return;
    }
    const claimed = await store.claimAutomationJob({
      userId,
      types: ["analysis"],
      jobId: queued.id,
      nowIso: new Date(nowMs).toISOString(),
      leaseExpiresAt: new Date(nowMs + 120_000).toISOString(),
    });
    if (!claimed) return;
    analysisJobId = claimed.id;
  } catch {
    analysisJobId = null;
  }
  const completeAnalysisJob = async (): Promise<void> => {
    if (!analysisJobId) return;
    try {
      await store.completeAutomationJob(userId, analysisJobId);
    } catch {
      // Best effort.
    }
  };
  const failAnalysisJob = async (message: string): Promise<void> => {
    if (!analysisJobId) return;
    try {
      await store.failAutomationJob(userId, analysisJobId, { error: message });
    } catch {
      // Best effort.
    }
  };

  let lead = await store.findLeadByPost(userId, item.post.id);
  if (!lead) {
    try {
      lead = await saveLeadForUser(userId, item.post.id, item.analysis.id, {
        store,
      });
      state.leadsSaved += 1;
    } catch (error) {
      const message = safeErrorText(
        error,
        "Could not save a scheduled lead.",
      );
      state.errors.push(message);
      await failAnalysisJob(message);
      await recordAutomationEventSafe(store, userId, {
        kind: "scheduled_lead_save_failed",
        level: "error",
        message,
        metadata: { postId: item.post.id, historyId: history.id },
      });
      return;
    }
  }

  if (state.halted) {
    await completeAnalysisJob();
    return;
  }
  if (state.replied >= state.maxReplies) {
    await completeAnalysisJob();
    return;
  }
  const outcome = await sendAutomatedReplyForScheduledItem({
    store,
    userId,
    history,
    item,
    schedule,
    trigger: context.trigger,
    allowDisabledSchedule: context.allowDisabledSchedule,
    now: context.now,
    deadlineAt: context.deadlineAt,
  });
  recordAutomationOutcome(state, outcome);
  // The reply job (when auto-send is enabled) owns reply retries and
  // dead-lettering. The analysis job only covers saving the lead, so it
  // completes even when the reply attempt fails permanently or transiently.
  await completeAnalysisJob();
}
