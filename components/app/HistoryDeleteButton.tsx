"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconTrash } from "./icons";
import { buttonSmall } from "./ui";

export default function HistoryDeleteButton({
  id,
  keyword,
}: {
  id: string;
  keyword: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (pending) return;
    const confirmed = window.confirm(
      `Delete the search history entry for "${keyword}"? This removes only this history entry. Leads, posts, and analyses are not deleted.`,
    );
    if (!confirmed) return;
    setError(null);
    setPending(true);
    const result = await apiRequest(`/api/search-history/${id}`, {
      method: "DELETE",
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    router.refresh();
  }

  return (
    <div className="text-left sm:text-right">
      <button
        type="button"
        className={`${buttonSmall} h-8 px-3 text-xs`}
        onClick={() => void remove()}
        disabled={pending}
        aria-label={`Delete search history entry: ${keyword}`}
      >
        <IconTrash className="h-3.5 w-3.5" />
        {pending ? "Deleting..." : "Delete"}
      </button>
      {error ? (
        <p role="alert" className="mt-1.5 flex items-center justify-start gap-1.5 text-xs text-danger sm:justify-end">
          <IconAlert className="h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}
