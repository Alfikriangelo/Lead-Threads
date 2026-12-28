"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  REPLY_REJECTION_REASONS,
  REPLY_REJECTION_REASON_LABELS,
  type ReplyOutcomeRecord,
  type ReplyRejectionReason,
} from "@/lib/domain";
import { IconAlert, IconCheck, IconThumbDown, IconThumbUp } from "./icons";
import { alertErrorClass, alertSuccessClass, buttonSmall, hintClass } from "./ui";

/**
 * Human quality feedback for a sent reply. Saved outcomes feed reply-quality
 * metrics and prompt calibration, so keep labels explicit and bounded.
 */
export default function ReplyOutcomeFeedback({
  replyId,
  initialOutcome,
}: {
  replyId: string;
  initialOutcome: ReplyOutcomeRecord | null;
}) {
  const [outcome, setOutcome] = useState<ReplyOutcomeRecord | null>(
    initialOutcome,
  );
  const [showBadForm, setShowBadForm] = useState(
    initialOutcome?.evaluation === "bad",
  );
  const [reason, setReason] = useState<ReplyRejectionReason | "">(
    initialOutcome?.rejectionReason ?? "",
  );
  const [notes, setNotes] = useState(initialOutcome?.rejectionNotes ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const evaluation = outcome?.evaluation ?? "pending";

  async function save(input: {
    evaluation: "good" | "bad" | "pending";
    rejectionReason?: ReplyRejectionReason | null;
    rejectionNotes?: string | null;
  }) {
    if (pending) return;
    setError(null);
    setSavedMessage(null);
    setPending(true);
    const result = await apiRequest<{ outcome: ReplyOutcomeRecord }>(
      `/api/replies/${replyId}/outcome`,
      {
        method: "POST",
        json: {
          evaluation: input.evaluation,
          ...(input.evaluation === "bad"
            ? {
                rejectionReason:
                  input.rejectionReason === undefined
                    ? reason || null
                    : input.rejectionReason,
                rejectionNotes:
                  input.rejectionNotes === undefined
                    ? notes.trim() || null
                    : input.rejectionNotes,
              }
            : {}),
        },
      },
    );
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setOutcome(result.data.outcome);
    if (result.data.outcome.evaluation === "bad") {
      setShowBadForm(true);
      setReason(result.data.outcome.rejectionReason ?? "");
      setNotes(result.data.outcome.rejectionNotes ?? "");
      setSavedMessage("Saved. Rejection feedback will guide future drafts.");
    } else if (result.data.outcome.evaluation === "good") {
      setShowBadForm(false);
      setSavedMessage("Saved as a good reply.");
    } else {
      setSavedMessage("Feedback cleared.");
    }
  }

  return (
    <div className="mt-3 rounded-[14px] border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-body">
          How did this sent reply perform?
        </p>
        {outcome?.evaluation === "good" ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-positive">
            <IconCheck className="h-3.5 w-3.5" />
            Marked good
          </span>
        ) : outcome?.evaluation === "bad" ? (
          <span className="text-xs font-medium text-warning">
            Marked needs improvement
          </span>
        ) : (
          <span className="text-xs text-muted">Not rated yet</span>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          aria-pressed={evaluation === "good"}
          disabled={pending}
          onClick={() =>
            void save({ evaluation: "good", rejectionReason: null, rejectionNotes: null })
          }
          className={`${buttonSmall} flex-1 justify-center sm:flex-none ${
            evaluation === "good"
              ? "border-positive bg-positive-soft text-positive"
              : ""
          }`}
        >
          <IconThumbUp className="h-3.5 w-3.5" />
          {pending && !showBadForm ? "Saving..." : "Good reply"}
        </button>
        <button
          type="button"
          aria-pressed={evaluation === "bad"}
          disabled={pending}
          onClick={() => setShowBadForm((open) => !open || evaluation !== "bad")}
          className={`${buttonSmall} flex-1 justify-center sm:flex-none ${
            evaluation === "bad"
              ? "border-[#f2c6c1] bg-danger-soft text-danger"
              : ""
          }`}
        >
          <IconThumbDown className="h-3.5 w-3.5" />
          Needs improvement
        </button>
      </div>

      {showBadForm ? (
        <div className="mt-3 space-y-2 border-t border-line pt-3">
          <label
            htmlFor={`rejection-reason-${replyId}`}
            className="block text-xs font-medium text-body"
          >
            What was wrong with the reply?
          </label>
          <select
            id={`rejection-reason-${replyId}`}
            value={reason}
            onChange={(event) =>
              setReason(event.target.value as ReplyRejectionReason | "")
            }
            className="h-9 w-full rounded-[10px] border border-line-strong bg-surface px-2.5 text-xs text-ink"
          >
            <option value="">Choose a reason (optional)</option>
            {REPLY_REJECTION_REASONS.map((value) => (
              <option key={value} value={value}>
                {REPLY_REJECTION_REASON_LABELS[value]}
              </option>
            ))}
          </select>
          <label
            htmlFor={`rejection-notes-${replyId}`}
            className="block text-xs font-medium text-body"
          >
            Notes for future drafts (optional)
          </label>
          <textarea
            id={`rejection-notes-${replyId}`}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
            rows={2}
            maxLength={300}
            placeholder="Example: mention only the inventory features the post asked about."
            className="w-full rounded-[10px] border border-line-strong bg-surface px-2.5 py-2 text-xs text-ink"
          />
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              void save({
                evaluation: "bad",
                rejectionReason: reason || null,
                rejectionNotes: notes.trim() || null,
              })
            }
            className={buttonSmall}
          >
            {pending ? "Saving..." : "Save rejection feedback"}
          </button>
        </div>
      ) : null}

      {savedMessage ? (
        <p className={`${alertSuccessClass} mt-2`} role="status">
          <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{savedMessage}</span>
        </p>
      ) : null}
      {error ? (
        <p className={`${alertErrorClass} mt-2`} role="alert">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
      {!showBadForm && evaluation !== "bad" ? (
        <p className={`${hintClass} mt-2`}>
          Quality feedback is private to your workspace and helps improve
          future draft prompts.
        </p>
      ) : null}
    </div>
  );
}
