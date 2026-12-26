"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { formatDateTime } from "@/lib/format";
import { IconAlert, IconCheck, IconTrash } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  buttonSmall,
  buttonSmallPrimary,
  hintClass,
  textareaClass,
} from "./ui";

export default function ThreadsHomeFeedCookieForm({
  initial,
}: {
  initial: { hasCookie: boolean; updatedAt: string | null };
}) {
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const [cookie, setCookie] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!cookie.trim()) {
      setError("Paste your Threads session cookie first.");
      return;
    }
    setError(null);
    setMessage(null);
    setPending(true);
    const result = await apiRequest("/api/data-sources/threads-home-feed/cookie", {
      method: "PUT",
      json: { cookie },
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    const next = (
      result.data as { status?: { hasCookie: boolean; updatedAt: string | null } }
    )?.status;
    if (next) setStatus(next);
    setCookie("");
    setMessage(
      "Threads session cookie saved encrypted. Live Threads search now includes home-feed posts and selected Threads Communities.",
    );
    router.refresh();
  }

  async function remove() {
    if (pending) return;
    const confirmed = window.confirm(
      "Delete the saved Threads session cookie? Live Threads search will continue with public results only.",
    );
    if (!confirmed) return;
    setError(null);
    setMessage(null);
    setPending(true);
    const result = await apiRequest("/api/data-sources/threads-home-feed/cookie", {
      method: "DELETE",
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setStatus({ hasCookie: false, updatedAt: null });
    setMessage("Threads session cookie deleted.");
    router.refresh();
  }

  return (
    <div className="mt-3">
      {error ? (
        <div className={`${alertErrorClass} mb-3 text-xs`} role="alert">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {message ? (
        <div className={`${alertSuccessClass} mb-3 text-xs`} role="status">
          <IconCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{message}</span>
        </div>
      ) : null}

      <form onSubmit={save} className="space-y-3" noValidate>
        <div>
          <label
            htmlFor="threads-home-feed-cookie"
            className="mb-1.5 block text-xs font-medium text-ink"
          >
            Threads session cookie
          </label>
          <textarea
            id="threads-home-feed-cookie"
            name="cookie"
            rows={3}
            value={cookie}
            onChange={(event) => setCookie(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            placeholder="sessionid=...; ds_user_id=...; csrftoken=..."
            className={`${textareaClass} font-mono text-xs`}
          />
          <p className={hintClass}>
            The cookie is encrypted at rest and never shown again. For the
            owner account, home-feed posts and posts from selected Threads
            Communities are merged into Live Threads search and tagged with a
            Home feed or community badge. Public Threads search still runs if
            the cookie is missing, expires, or is challenged.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={buttonSmallPrimary} disabled={pending}>
            {pending ? "Saving..." : status.hasCookie ? "Replace cookie" : "Save cookie"}
          </button>
          {status.hasCookie ? (
            <button
              type="button"
              className={buttonSmall}
              onClick={() => void remove()}
              disabled={pending}
            >
              <IconTrash className="h-3.5 w-3.5" />
              Delete cookie
            </button>
          ) : null}
          {status.hasCookie && status.updatedAt ? (
            <span className="text-xs text-muted">
              Saved {formatDateTime(status.updatedAt)}
            </span>
          ) : null}
        </div>
      </form>
    </div>
  );
}
