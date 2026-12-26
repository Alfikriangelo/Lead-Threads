"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconRefresh } from "./icons";
import { buttonSmall } from "./ui";

export default function AutomationJobRetryButton({ jobId }: { jobId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function retry() {
    if (pending) return;
    setError(null);
    setPending(true);
    const result = await apiRequest<{ job: { id: string } }>(
      `/api/automation/jobs/${jobId}/retry`,
      { method: "POST" },
    );
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    router.refresh();
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        className={`${buttonSmall} h-8 px-3 text-xs`}
        onClick={() => void retry()}
        disabled={pending}
      >
        <IconRefresh className={`h-3.5 w-3.5 ${pending ? "animate-spin" : ""}`} />
        {pending ? "Queueing..." : "Retry job"}
      </button>
      {error ? (
        <span className="flex items-center gap-1 text-[0.6875rem] text-danger" role="alert">
          <IconAlert className="h-3 w-3" />
          {error}
        </span>
      ) : null}
    </div>
  );
}
