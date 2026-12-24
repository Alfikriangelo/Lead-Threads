"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconTrash } from "./icons";
import { buttonSmall } from "./ui";

export default function ThreadsDisconnectButton({
  username,
}: {
  username: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function disconnect() {
    if (pending) return;
    const confirmed = window.confirm(
      `Disconnect Threads (@${username})? We will revoke access when Threads allows it and remove the connection from this workspace. Data already in your workspace is kept until you delete it.`,
    );
    if (!confirmed) return;
    setError(null);
    setPending(true);
    const result = await apiRequest("/api/data-sources/threads/disconnect", {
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
        onClick={() => void disconnect()}
        disabled={pending}
      >
        <IconTrash className="h-3.5 w-3.5" />
        {pending ? "Disconnecting..." : "Disconnect Threads"}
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
