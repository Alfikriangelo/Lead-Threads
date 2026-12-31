"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import type { UserLearningProfile } from "@/lib/domain";
import { normalizeLearnedPreferences } from "@/lib/learning-preferences";
import { IconAlert, IconCheck, IconRefresh } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  alertWarningClass,
  buttonSmallPrimary,
} from "./ui";

type RetrainResult = {
  learned: boolean;
  reason: "learned" | "no_feedback" | "no_new_feedback" | "error";
  feedbackCount: number;
  newFeedbackCount: number;
  profile: UserLearningProfile | null;
  errorMessage?: string;
};

type Notice = {
  tone: "success" | "warning";
  message: string;
};

function learnedSignalSummary(profile: UserLearningProfile | null): string {
  if (!profile) return "";
  const preferences = normalizeLearnedPreferences(profile.preferences);
  const preferred = Array.from(
    new Set([...preferences.preferredTopics, ...preferences.preferredKeywords]),
  ).slice(0, 5);
  const suppressed = Array.from(
    new Set([
      ...preferences.suppressedTopics,
      ...preferences.suppressedKeywords,
    ]),
  ).slice(0, 4);
  const causes = preferences.relevanceCauses.slice(0, 2);
  const parts: string[] = [];
  if (preferred.length > 0) {
    parts.push(`Preferred: ${preferred.join(", ")}.`);
  }
  if (suppressed.length > 0) {
    parts.push(`Avoiding: ${suppressed.join(", ")}.`);
  }
  if (causes.length > 0) {
    parts.push(`Signals: ${causes.join(" | ")}.`);
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

export default function RetrainLearningButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function retrain() {
    if (pending) return;
    setPending(true);
    setError(null);
    setNotice(null);
    const result = await apiRequest<RetrainResult>("/api/learning/retrain", {
      method: "POST",
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    const data = result.data;
    if (data.reason === "learned") {
      const profile = data.profile;
      setNotice({
        tone: "success",
        message: profile
          ? `Profile retrained from ${data.feedbackCount} feedback items (${profile.relevantCount} relevant, ${profile.irrelevantCount} not relevant).${learnedSignalSummary(profile)} New searches, ranking, analyses, and auto leads will use it right away.`
          : `Profile retrained from ${data.feedbackCount} feedback items. New searches, ranking, analyses, and auto leads will use it right away.`,
      });
    } else if (data.reason === "no_new_feedback") {
      setNotice({
        tone: "warning",
        message: `Profile is already up to date (${data.feedbackCount} feedback items). Change or add feedback, then retrain again.`,
      });
    } else if (data.reason === "no_feedback") {
      setNotice({
        tone: "warning",
        message:
          "No feedback yet. Mark an analysis as Relevant or Not relevant first.",
      });
    } else {
      setError(data.errorMessage ?? "Learning could not be retrained.");
    }
    router.refresh();
  }

  return (
    <div>
      {error ? (
        <div className={`${alertErrorClass} mb-3`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {notice ? (
        <div
          className={`${
            notice.tone === "success" ? alertSuccessClass : alertWarningClass
          } mb-3`}
          role={notice.tone === "success" ? "status" : "alert"}
        >
          {notice.tone === "success" ? (
            <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span>{notice.message}</span>
        </div>
      ) : null}
      <button
        type="button"
        className={buttonSmallPrimary}
        onClick={() => void retrain()}
        disabled={pending}
      >
        <IconRefresh className="h-4 w-4" />
        {pending ? "Retraining..." : "Retrain now"}
      </button>
    </div>
  );
}
