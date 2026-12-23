"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { LEAD_STATUSES, type LeadStatus } from "@/lib/domain";
import { IconAlert, IconRefresh, IconTrash } from "./icons";
import {
  alertErrorClass,
  buttonDangerSoft,
  cardClass,
  cardPad,
  hintClass,
  labelClass,
  sectionTitleClass,
  selectClass,
} from "./ui";

export default function LeadControls({
  leadId,
  initialStatus,
}: {
  leadId: string;
  initialStatus: LeadStatus;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<LeadStatus>(initialStatus);
  const [savedStatus, setSavedStatus] = useState<LeadStatus>(initialStatus);
  const [savingStatus, setSavingStatus] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function changeStatus(next: LeadStatus) {
    setError(null);
    setStatus(next);
    setSavingStatus(true);
    const result = await apiRequest(`/api/leads/${leadId}`, {
      method: "PATCH",
      json: { status: next },
    });
    setSavingStatus(false);
    if (!result.ok) {
      setStatus(savedStatus);
      setError(result.error.message);
      return;
    }
    setSavedStatus(next);
    router.refresh();
  }

  async function removeLead() {
    if (deleting) return;
    const confirmed = window.confirm(
      "Delete this lead? The saved lead pipeline entry, its notes, and its reply drafts will be removed. This cannot be undone.",
    );
    if (!confirmed) return;
    setError(null);
    setDeleting(true);
    const result = await apiRequest(`/api/leads/${leadId}`, {
      method: "DELETE",
    });
    if (!result.ok) {
      setDeleting(false);
      setError(result.error.message);
      return;
    }
    router.push("/leads");
    router.refresh();
  }

  return (
    <section className={`${cardClass} ${cardPad}`} aria-labelledby="lead-controls-title">
      <h2 id="lead-controls-title" className={sectionTitleClass}>
        Lead pipeline
      </h2>

      {error ? (
        <div className={`${alertErrorClass} mt-3`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      <div className="mt-4">
        <label htmlFor="lead-status" className={labelClass}>
          Status
        </label>
        <select
          id="lead-status"
          name="status"
          value={status}
          disabled={savingStatus || deleting}
          onChange={(event) => void changeStatus(event.target.value as LeadStatus)}
          className={selectClass}
        >
          {LEAD_STATUSES.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
        <p className={hintClass} role="status">
          {savingStatus
            ? "Saving status..."
            : "Changes are saved automatically. Track each lead from New through Converted or Not Interested."}
        </p>
      </div>

      <div className="mt-5 border-t border-line pt-4">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
          Danger zone
        </p>
        <button
          type="button"
          className={`${buttonDangerSoft} mt-2.5 w-full`}
          onClick={() => void removeLead()}
          disabled={deleting}
        >
          {deleting ? (
            <IconRefresh className="h-4 w-4 animate-spin" />
          ) : (
            <IconTrash className="h-4 w-4" />
          )}
          {deleting ? "Deleting lead..." : "Delete lead"}
        </button>
      </div>
    </section>
  );
}
