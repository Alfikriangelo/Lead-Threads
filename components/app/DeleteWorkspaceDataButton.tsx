"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconCheck, IconTrash } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  buttonDangerSoft,
} from "./ui";

export default function DeleteWorkspaceDataButton() {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function removeAll() {
    if (pending) return;
    const confirmed = window.confirm(
      "Delete all workspace data? This removes your saved leads, local business leads, notes, reply drafts, search history, analyses, imported posts, and Threads connection. Your login stays active. This cannot be undone.",
    );
    if (!confirmed) return;
    setError(null);
    setDone(false);
    setPending(true);
    const result = await apiRequest("/api/workspace/data", { method: "DELETE" });
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setDone(true);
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
      {done ? (
        <div className={`${alertSuccessClass} mb-3`} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Workspace data deleted. Your login is still active, and your
            searches, leads, and notes now start fresh.
          </span>
        </div>
      ) : null}
      <button
        type="button"
        className={buttonDangerSoft}
        onClick={() => void removeAll()}
        disabled={pending}
      >
        <IconTrash className="h-4 w-4" />
        {pending ? "Deleting workspace data..." : "Delete workspace data"}
      </button>
    </div>
  );
}
