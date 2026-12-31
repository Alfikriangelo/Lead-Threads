"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import type { AnalysisFeedback as FeedbackValue } from "@/lib/domain";
import {
  IconAlert,
  IconThumbDown,
  IconThumbUp,
} from "./icons";
import { buttonBase } from "./ui";

export default function AnalysisFeedback({
  analysisId,
  initialFeedback,
  compact = false,
}: {
  analysisId: string;
  initialFeedback: FeedbackValue | null;
  compact?: boolean;
}) {
  const router = useRouter();
  const [feedback, setFeedback] = useState<FeedbackValue | null>(initialFeedback);
  const [pending, setPending] = useState<FeedbackValue | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(value: FeedbackValue) {
    if (pending) return;
    setError(null);
    setPending(value);
    const result = await apiRequest<{
      analysis: { feedback: FeedbackValue | null };
    }>(`/api/analysis/${analysisId}/feedback`, {
      method: "POST",
      json: { feedback: value },
    });
    setPending(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setFeedback(result.data.analysis.feedback);
    router.refresh();
  }

  const chip = `${buttonBase} min-h-11 gap-1.5 border px-3 text-xs sm:min-h-9`;

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      {compact ? (
        <span className="sr-only">Was this analysis useful?</span>
      ) : (
        <span className="text-xs font-medium text-muted">
          Was this analysis useful?
        </span>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-pressed={feedback === "relevant"}
          disabled={pending !== null}
          onClick={() => void submit("relevant")}
          className={`${chip} ${
            feedback === "relevant"
              ? "border-positive bg-positive-soft text-positive"
              : "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft hover:text-ink"
          }`}
        >
          <IconThumbUp className="h-3.5 w-3.5" />
          {compact
            ? pending === "relevant"
              ? "Saving..."
              : "Relevant"
            : pending === "relevant"
              ? "Saving..."
              : "Relevant"}
        </button>
        <button
          type="button"
          aria-pressed={feedback === "irrelevant"}
          disabled={pending !== null}
          onClick={() => void submit("irrelevant")}
          className={`${chip} ${
            feedback === "irrelevant"
              ? "border-[#f2c6c1] bg-danger-soft text-danger"
              : "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft hover:text-ink"
          }`}
        >
          <IconThumbDown className="h-3.5 w-3.5" />
          {pending === "irrelevant" ? "Saving..." : "Not relevant"}
        </button>
      </div>
      {error ? (
        <p role="alert" className="flex w-full items-start gap-1.5 text-xs text-danger">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}
