import "server-only";
import { ApiError } from "@/lib/api";
import { detectNonBuyerGuard } from "@/lib/ai/heuristic";
import {
  AUTO_REPLY_MIN_SCORE,
  type AutomationReplyClaim,
  type LeadDetail,
  type ReplySuggestionRecord,
  type SearchHistoryRecord,
  type SearchResultItem,
  type SearchSchedule,
} from "@/lib/domain";
import { isEngineMode } from "@/lib/env";
import { getStore, type DataStore } from "@/lib/store";
import { engineData } from "@/lib/engine-api";
import {
  historyMatchesScheduleScope,
  isInScheduleFreshnessWindow,
  isSendableLeadStatus,
  loadScheduledAutomationSendState,
  matchesScheduleGoalStrictly,
  sendAutomatedReplyForScheduledItem,
  type AutomatedReplyOutcome,
} from "./automation-reply";
import { recordAutomationEventSafe } from "./automation-observability";
import { getReplySendReadinessForUser } from "./leads";

export type AutoReplyEligibilityCheck = {
  id:
    | "auto_send_setting"
    | "scheduled_search"
    | "goal_match"
    | "freshness"
    | "score_threshold"
    | "lead_status"
    | "no_sent_reply"
    | "threads_send_ready"
    | "claim_available"
    | "reply_budget";
  label: string;
  passed: boolean;
  detail: string;
};

export type LeadAutoReplyEligibility = {
  leadId: string;
  postId: string;
  eligible: boolean;
  scheduleConfigured: boolean;
  scheduleEnabled: boolean;
  remainingReplies: number | null;
  maxRepliesPerRun: number | null;
  activeClaim: AutomationReplyClaim | null;
  checkedAt: string;
  summary: string;
  checks: AutoReplyEligibilityCheck[];
};

type EligibilityEvaluation = {
  eligibility: LeadAutoReplyEligibility;
  lead: LeadDetail;
  schedule: SearchSchedule | null;
  history: SearchHistoryRecord | null;
  item: SearchResultItem | null;
};

async function evaluateLeadAutoReplyEligibility(
  userId: string,
  leadId: string,
  options: { store?: DataStore; now?: () => Date } = {},
): Promise<EligibilityEvaluation> {
  const store = options.store ?? (await getStore());
  const now = options.now ?? (() => new Date());
  const nowDate = now();
  const nowMs = nowDate.getTime();
  const lead = await store.getLeadDetail(userId, leadId);
  if (!lead) {
    throw new ApiError("NOT_FOUND", "Lead not found.", 404);
  }
  const schedule = await store.getSearchSchedule(userId);
  const histories = await store.listSearchHistory(userId, 200, 0);

  let matchingHistory: SearchHistoryRecord | null = null;
  let goalMatched = false;
  if (schedule) {
    const scopedHistories = histories.filter(
      (history) =>
        history.parameters.schedule === true &&
        historyMatchesScheduleScope(schedule, history),
    );
    if (scopedHistories.length > 0) {
      const links = await store.findSearchResultHistoryLinks(
        userId,
        scopedHistories.map((history) => history.id),
        [lead.postId],
      );
      const scopedById = new Map(
        scopedHistories.map((history) => [history.id, history]),
      );
      for (const link of links) {
        const history = scopedById.get(link.historyId);
        if (!history) continue;
        const candidate: SearchResultItem = {
          post: lead.post,
          analysis: lead.analysis,
          leadId: lead.id,
        };
        if (
          matchesScheduleGoalStrictly(history, candidate) &&
          !detectNonBuyerGuard(lead.post.content)
        ) {
          matchingHistory = history;
          goalMatched = true;
          break;
        }
        if (!matchingHistory) matchingHistory = history;
      }
    }
  }

  const item: SearchResultItem | null = matchingHistory
    ? {
        post: lead.post,
        analysis: lead.analysis,
        leadId: lead.id,
      }
    : null;

  const freshnessOk = isInScheduleFreshnessWindow(
    lead.post.publishedAt,
    nowDate,
  );
  const scoreOk =
    lead.analysis.isRelevant && lead.analysis.score >= AUTO_REPLY_MIN_SCORE;
  const leadStatusOk = isSendableLeadStatus(lead.status);
  const sentReplies = lead.replies.filter((reply) => Boolean(reply.sentAt));
  const noSentReply = sentReplies.length === 0;
  const readiness = await getReplySendReadinessForUser(userId, lead.post, {
    store,
  });

  const activeClaim = await store
    .getAutomationReplyClaim(userId, lead.postId)
    .catch(() => null);
  const leaseExpiresMs = activeClaim?.leaseExpiresAt
    ? Date.parse(activeClaim.leaseExpiresAt)
    : Number.NaN;
  const claimActive =
    activeClaim !== null &&
    (activeClaim.status === "sent" ||
      (activeClaim.status === "claimed" &&
        Number.isFinite(leaseExpiresMs) &&
        leaseExpiresMs > nowMs));

  let remainingReplies: number | null = null;
  let maxRepliesPerRun: number | null = schedule
    ? schedule.maxRepliesPerRun
    : null;
  let budgetOk = false;
  if (schedule) {
    try {
      const state = await loadScheduledAutomationSendState({
        store,
        schedule,
        nowMs,
      });
      remainingReplies = Math.max(0, state.maxReplies - state.replied);
      maxRepliesPerRun = state.maxReplies;
      budgetOk = state.maxReplies > 0 && remainingReplies > 0;
    } catch {
      remainingReplies = null;
      budgetOk = false;
    }
  }

  const checks: AutoReplyEligibilityCheck[] = [
    {
      id: "auto_send_setting",
      label: "Auto-send is enabled",
      passed: Boolean(schedule?.autoReply),
      detail: !schedule
        ? "Set up scheduled automation in Settings first."
        : schedule.autoReply
          ? "Auto-send is turned on in the saved schedule."
          : "Turn on auto-send in Settings to let automation send replies.",
    },
    {
      id: "scheduled_search",
      label: "Post came from a scheduled search",
      passed: Boolean(matchingHistory),
      detail: matchingHistory
        ? "This lead was found by a search created by your automation schedule."
        : "Only posts found by your saved schedule are eligible for auto-reply.",
    },
    {
      id: "goal_match",
      label: "Post matches the saved goal",
      passed: goalMatched,
      detail: goalMatched
        ? "The post satisfies the saved schedule goal's search plan."
        : "This post does not match the saved schedule goal, so auto-send will not reply to it.",
    },
    {
      id: "freshness",
      label: "Published within the last 7 days (WIB)",
      passed: freshnessOk,
      detail: freshnessOk
        ? "The post is inside the fresh 7-day search window."
        : "The post is older than the 7-day window, so auto-send skips it.",
    },
    {
      id: "score_threshold",
      label: `High priority lead scoring ${AUTO_REPLY_MIN_SCORE}+`,
      passed: scoreOk,
      detail: lead.analysis.isRelevant
        ? `Score ${lead.analysis.score}/100. Auto-send requires a relevant post scoring at least ${AUTO_REPLY_MIN_SCORE}.`
        : "The analysis marked this post as not relevant, so it is not auto-replied.",
    },
    {
      id: "lead_status",
      label: "Lead is open for contact",
      passed: leadStatusOk,
      detail: leadStatusOk
        ? `Current lead status: ${lead.status}.`
        : `Current lead status is ${lead.status}. Contacted, Converted, and Not Interested leads are not auto-replied again.`,
    },
    {
      id: "no_sent_reply",
      label: "No reply has been sent yet",
      passed: noSentReply,
      detail: noSentReply
        ? "No sent reply exists on this lead yet."
        : "A reply was already sent for this lead, so a new automated reply will not be published.",
    },
    {
      id: "threads_send_ready",
      label: "Threads sending is ready",
      passed: readiness.ready,
      detail:
        readiness.reason ??
        "Your connected Threads account is ready to publish replies.",
    },
    {
      id: "claim_available",
      label: "No active reply lock",
      passed: !claimActive,
      detail:
        activeClaim?.status === "sent"
          ? "An automated reply claim was already completed for this post."
          : claimActive
            ? "Another automation worker currently holds the reply lock for this post. Try again after its lease expires."
            : "No other worker is replying to this post right now.",
    },
    {
      id: "reply_budget",
      label: "Auto-reply budget remains for this run",
      passed: budgetOk,
      detail:
        schedule && maxRepliesPerRun !== null
          ? remainingReplies !== null
            ? `${remainingReplies} of ${maxRepliesPerRun} auto-replies remain in this run's budget (maxRepliesPerRun).`
            : "Could not read this run's auto-reply usage."
          : "Save an automation schedule to set maxRepliesPerRun.",
    },
  ];

  const firstFailure = checks.find((check) => !check.passed);
  const eligible = !firstFailure;
  const summary = eligible
    ? "This lead meets every auto-send rule and can be sent by clicking Retry auto-reply."
    : `Retry auto-reply is unavailable: ${firstFailure?.label}. ${firstFailure?.detail ?? ""}`.trim();

  return {
    eligibility: {
      leadId: lead.id,
      postId: lead.postId,
      eligible,
      scheduleConfigured: Boolean(schedule),
      scheduleEnabled: schedule?.enabled ?? false,
      remainingReplies,
      maxRepliesPerRun,
      activeClaim,
      checkedAt: nowDate.toISOString(),
      summary,
      checks,
    },
    lead,
    schedule,
    history: matchingHistory,
    item,
  };
}

export async function getLeadAutoReplyEligibility(
  userId: string,
  leadId: string,
  options: { store?: DataStore; now?: () => Date } = {},
): Promise<LeadAutoReplyEligibility> {
  if (isEngineMode()) {
    const data = await engineData<{ eligibility: LeadAutoReplyEligibility }>(
      `/api/leads/${encodeURIComponent(leadId)}/auto-reply-eligibility`,
    );
    return data.eligibility;
  }
  return (await evaluateLeadAutoReplyEligibility(userId, leadId, options))
    .eligibility;
}

export type RetryAutoReplyResult = {
  outcome: AutomatedReplyOutcome;
  reply: ReplySuggestionRecord | null;
  eligibility: LeadAutoReplyEligibility;
};

/**
 * Manual retry from the lead page. Uses the exact same eligibility gates as
 * scheduled auto-send (goal match, freshness, score 75+, sendable lead, reply
 * readiness, per-run budget) and the same atomic per-post claim + durable
 * reply job, so overlapping workers can still never duplicate a reply.
 */
export async function retryAutomatedReplyForLead(
  userId: string,
  leadId: string,
  options: {
    store?: DataStore;
    now?: () => Date;
    deadlineAt?: number;
    trigger?: "manual" | "hourly";
  } = {},
): Promise<RetryAutoReplyResult> {
  if (isEngineMode()) {
    return engineData<RetryAutoReplyResult>(
      `/api/leads/${encodeURIComponent(leadId)}/auto-reply`,
      { method: "POST" },
    );
  }
  const store = options.store ?? (await getStore());
  const now = options.now ?? (() => new Date());
  const evaluation = await evaluateLeadAutoReplyEligibility(userId, leadId, {
    store,
    now,
  });
  const { eligibility, lead, schedule, history, item } = evaluation;
  if (!eligibility.eligible || !schedule || !history || !item) {
    throw new ApiError("AUTO_REPLY_NOT_ELIGIBLE", eligibility.summary, 409);
  }

  // A previously dead-lettered reply job must be made claimable again before
  // the send helper enqueues with the same dedupe key.
  const replyDedupeKey = `reply:${history.id}:${item.post.id}`;
  try {
    const jobs = await store.listAutomationJobs(userId, {
      type: "reply",
      limit: 200,
    });
    const existingJob = jobs.find((job) => job.dedupeKey === replyDedupeKey);
    if (existingJob?.status === "dead_letter") {
      await store.retryAutomationJob(
        userId,
        existingJob.id,
        now().toISOString(),
      );
    }
  } catch {
    // Best effort; the send helper still guards duplicates atomically.
  }

  const startedAt = now();
  const deadlineAt = options.deadlineAt ?? startedAt.getTime() + 30_000;
  const outcome = await sendAutomatedReplyForScheduledItem({
    store,
    userId,
    history,
    item,
    schedule,
    trigger: options.trigger ?? "manual",
    allowDisabledSchedule: true,
    now,
    deadlineAt,
  });

  await recordAutomationEventSafe(store, userId, {
    kind: "auto_reply_manual_retry",
    level: outcome.kind === "sent" ? "info" : "warning",
    message:
      outcome.kind === "sent"
        ? "Manual retry sent the automated reply."
        : outcome.kind === "blocked"
          ? outcome.reason
          : outcome.kind === "skipped"
            ? "Manual retry was skipped because the lead no longer qualifies or is locked."
            : outcome.kind === "incomplete"
              ? "Manual retry ran out of time before sending."
              : outcome.message,
    metadata: {
      leadId: lead.id,
      postId: lead.postId,
      outcome: outcome.kind,
    },
  });

  if (outcome.kind === "blocked") {
    throw new ApiError("AUTO_REPLY_BLOCKED", outcome.reason, 409);
  }
  if (outcome.kind === "skipped") {
    throw new ApiError(
      "AUTO_REPLY_SKIPPED",
      "Auto-reply was skipped because the lead was already handled or another worker is replying to it.",
      409,
    );
  }
  if (outcome.kind === "incomplete") {
    throw new ApiError(
      "AUTO_REPLY_INCOMPLETE",
      "Auto-reply ran out of time before sending. Try again.",
      503,
    );
  }
  if (outcome.kind === "error" || outcome.kind === "global_error") {
    throw new ApiError("AUTO_REPLY_FAILED", outcome.message, 502);
  }

  const refreshed = await store
    .getLeadDetail(userId, lead.id)
    .catch(() => null);
  const sentReplies = (refreshed?.replies ?? [])
    .filter((reply) => Boolean(reply.sentAt))
    .sort((left, right) =>
      (right.sentAt ?? "").localeCompare(left.sentAt ?? ""),
    );
  const refreshedEligibility = await getLeadAutoReplyEligibility(
    userId,
    lead.id,
    { store, now },
  );
  return {
    outcome,
    reply: sentReplies[0] ?? null,
    eligibility: refreshedEligibility,
  };
}
