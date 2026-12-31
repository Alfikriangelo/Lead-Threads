"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/client";
import type { ReplySuggestionRecord } from "@/lib/domain";
import type { LeadAutoReplyEligibility } from "@/lib/services/auto-reply-eligibility";
import { formatDateTime } from "@/lib/format";
import { IconAlert, IconCheck, IconRefresh, IconSend } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  badgeBase,
  buttonSmallPrimary,
  cardClass,
  cardPad,
  sectionTitleClass,
} from "./ui";

function outcomeMessage(eligibility: LeadAutoReplyEligibility): string {
  if (eligibility.eligible) return eligibility.summary;
  return eligibility.summary;
}

/**
 * Transparency checklist for automated replies plus a manual retry action.
 * The server re-checks every rule and uses the same atomic claim as workers.
 */
export default function LeadAutoReplyPanel({
  leadId,
  initialEligibility,
}: {
  leadId: string;
  initialEligibility: LeadAutoReplyEligibility;
}) {
  const [eligibility, setEligibility] = useState(initialEligibility);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentReply, setSentReply] = useState<ReplySuggestionRecord | null>(
    null,
  );

  async function retry() {
    if (pending || !eligibility.eligible) return;
    const confirmed = window.confirm(
      "Retry auto-reply now? This publishes a reply to the Threads post from your connected account. It cannot be undone.",
    );
    if (!confirmed) return;
    setError(null);
    setPending(true);
    const result = await apiRequest<{
      outcome: { kind: string };
      reply: ReplySuggestionRecord | null;
      eligibility: LeadAutoReplyEligibility;
    }>(`/api/leads/${leadId}/auto-reply`, { method: "POST" });
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setEligibility(result.data.eligibility);
    setSentReply(result.data.reply);
  }

  const passedCount = eligibility.checks.filter((check) => check.passed).length;

  return (
    <section
      className={`${cardClass} ${cardPad}`}
      aria-labelledby="auto-reply-readiness-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-52">
          <h2 id="auto-reply-readiness-title" className={sectionTitleClass}>
            Auto-reply readiness
          </h2>
          <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
            {outcomeMessage(eligibility)}
          </p>
        </div>
        <span
          className={`${badgeBase} ${
            eligibility.eligible
              ? "border-[#bfe3d2] bg-positive-soft text-positive"
              : "border-line bg-paper text-muted"
          }`}
        >
          {eligibility.eligible
            ? "Eligible"
            : `${passedCount}/${eligibility.checks.length} checks`}
        </span>
      </div>

      {!eligibility.scheduleEnabled && eligibility.scheduleConfigured ? (
        <p className="mt-2 text-xs leading-relaxed text-muted">
          Scheduled automation is paused; manual retry is still allowed when
          every rule below passes.
        </p>
      ) : null}

      <ul className="mt-3 space-y-2">
        {eligibility.checks.map((check) => (
          <li key={check.id} className="flex items-start gap-2">
            <span
              className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                check.passed
                  ? "bg-positive-soft text-positive"
                  : "bg-paper text-muted"
              }`}
              aria-hidden="true"
            >
              {check.passed ? (
                <IconCheck className="h-3 w-3" />
              ) : (
                <IconAlert className="h-3 w-3" />
              )}
            </span>
            <div className="min-w-0">
              <p
                className={`text-xs font-medium ${
                  check.passed ? "text-ink" : "text-warning"
                }`}
              >
                {check.label}
              </p>
              <p className="mt-0.5 break-words text-[0.6875rem] leading-relaxed text-muted">
                {check.detail}
              </p>
            </div>
          </li>
        ))}
      </ul>

      {sentReply ? (
        <p className={`${alertSuccessClass} mt-3`} role="status">
          <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Auto-reply sent {formatDateTime(sentReply.sentAt ?? "")} to Threads.
          </span>
        </p>
      ) : null}

      {error ? (
        <div className={`${alertErrorClass} mt-3`} role="alert">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      <button
        type="button"
        className={`${buttonSmallPrimary} mt-3`}
        onClick={() => void retry()}
        disabled={pending || !eligibility.eligible}
        title={!eligibility.eligible ? eligibility.summary : undefined}
      >
        {pending ? (
          <IconRefresh className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <IconSend className="h-3.5 w-3.5" />
        )}
        {pending ? "Sending..." : "Retry auto-reply"}
      </button>
      <p className="mt-2 text-[0.6875rem] leading-relaxed text-muted">
        Last checked {formatDateTime(eligibility.checkedAt)}. Every rule is
        re-checked on the server, and an atomic lock prevents duplicate
        replies from overlapping workers.
      </p>
    </section>
  );
}
