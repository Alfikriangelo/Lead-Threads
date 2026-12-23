"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconRefresh } from "./icons";
import { buttonSmall } from "./ui";

export default function ReanalyzeButton({ leadId }: { leadId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function rerun() {
    if (pending) return;
    setError(null);
    setPending(true);
    const result = await apiRequest(`/api/leads/${leadId}/analyze`, {
      method: "POST",
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    router.refresh();
  }

  return (
    <div>
      <button
        type="button"
        className={buttonSmall}
        onClick={() => void rerun()}
        disabled={pending}
      >
        <IconRefresh className={`h-3.5 w-3.5 ${pending ? "animate-spin" : ""}`} />
        {pending ? "Re-analyzing..." : "Re-analyze lead"}
      </button>
      {error ? (
        <p role="alert" className="mt-2 flex items-start gap-1.5 text-xs text-danger">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}
