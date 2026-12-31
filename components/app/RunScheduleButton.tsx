"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import type { SearchScheduleRunStatus } from "@/lib/domain";
import { IconAlert, IconBolt, IconCheck, IconRefresh } from "./icons";
import { buttonPrimary } from "./ui";

type RunResponse = {
  result: {
    status: SearchScheduleRunStatus;
    fetchedCount: number;
    leadsSavedCount: number;
    repliedCount: number;
    analysisPending: boolean;
    errorMessage?: string;
  };
};

export default function RunScheduleButton() {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function runNow() {
    if (running) return;
    setRunning(true);
    setMessage(null);
    setError(null);
    const response = await apiRequest<RunResponse>("/api/schedule/run", {
      method: "POST",
    });
    setRunning(false);
    if (!response.ok) {
      setError(response.error.message);
      return;
    }
    const result = response.data.result;
    setMessage(
      `Run finished: ${result.fetchedCount} fetched, ${result.leadsSavedCount} leads saved, ${result.repliedCount} auto-sent.${
        result.analysisPending
          ? " Some analyses will continue on the next scheduled run."
          : ""
      }`,
    );
    if (result.errorMessage) {
      setError(result.errorMessage);
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2 sm:items-end">
      <button
        type="button"
        onClick={runNow}
        disabled={running}
        className={`${buttonPrimary} shrink-0`}
      >
        {running ? (
          <IconRefresh className="h-4 w-4 animate-spin" />
        ) : (
          <IconBolt className="h-4 w-4" />
        )}
        {running ? "Running..." : "Run now"}
      </button>
      {running ? (
        <p className="max-w-xs text-right text-xs leading-relaxed text-muted">
          Searching, analyzing, and sending eligible replies. This can take a
          few seconds.
        </p>
      ) : null}
      {message ? (
        <p
          role="status"
          className="flex max-w-sm items-start gap-1.5 text-left text-xs leading-relaxed text-positive sm:text-right"
        >
          <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{message}</span>
        </p>
      ) : null}
      {error ? (
        <p
          role="alert"
          className="flex max-w-sm items-start gap-1.5 text-left text-xs leading-relaxed text-warning sm:text-right"
        >
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}
