import "server-only";
import { AiError } from "@/lib/ai";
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
import { matchesSearchItemCriteria } from "@/lib/search-plan";
import type { DataStore } from "@/lib/store/types";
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
 * Rebuilds the per-run reply budget from the schedule's last hourly run.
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
  /** Whether the work came from the hourly sweep or a manual Run now. */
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
 * Auto-send stays strict: a post must satisfy the goal plan criteria even if a
 * historical scheduled search was stored before strict filtering was enforced.
 */
export function matchesScheduleGoalStrictly(
  history: SearchHistoryRecord,
  item: SearchResultItem,
): boolean {
  const plan = history.parameters.plan;
  if (!plan) return true;
  return matchesSearchItemCriteria(item, plan.criteria);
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
  if (!matchesScheduleGoalStrictly(history, item)) return { kind: "skipped" };
  // Auto-send is reserved for High priority leads (score 75+). Lower-scoring
  // relevant posts still become leads for manual review and follow-up.
  if (item.analysis.score < AUTO_REPLY_MIN_SCORE) return { kind: "skipped" };
  if (now().getTime() >= deadlineAt) return { kind: "incomplete" };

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
      return { kind: "blocked", reason: readiness.reason };
    }
    return { kind: "skipped" };
  }

  try {
    const draft =
      detail.replies.find((reply) => !reply.sentAt) ??
      (await generateDraftReplyForLead(userId, lead.id, {
        store,
        now,
        deadlineAt,
      }));
    if (now().getTime() >= deadlineAt) {
      return { kind: "incomplete" };
    }
    await sendReplyForUser(userId, draft.id, draft.generatedContent, {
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
      return { kind: "skipped" };
    }
    if (
      now().getTime() >= deadlineAt ||
      (error instanceof AiError && error.deadlineExhausted)
    ) {
      return { kind: "incomplete" };
    }
    const message = safeErrorMessage(
      error,
      "Could not send an automated reply.",
    );
    if (
      error instanceof ConnectorError &&
      GLOBAL_REPLY_ERROR_CODES.has(error.code)
    ) {
      return { kind: "global_error", message };
    }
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
 * for the next hourly scheduler pass.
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
  if (!matchesScheduleGoalStrictly(history, item)) return;

  let lead = await store.findLeadByPost(userId, item.post.id);
  if (!lead) {
    try {
      lead = await saveLeadForUser(userId, item.post.id, item.analysis.id, {
        store,
      });
      state.leadsSaved += 1;
    } catch (error) {
      state.errors.push(
        safeErrorMessage(error, "Could not save a scheduled lead."),
      );
      return;
    }
  }

  if (state.halted) return;
  if (state.replied >= state.maxReplies) return;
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
}
