"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconCheck } from "./icons";
import {
  alertErrorClass,
  buttonSmallPrimary,
  cardClass,
  cardPad,
  hintClass,
  sectionTitleClass,
  textareaClass,
} from "./ui";

const MAX_NOTES = 4000;

export default function LeadNotesPanel({
  leadId,
  initialNotes,
}: {
  leadId: string;
  initialNotes: string;
}) {
  const router = useRouter();
  const [notes, setNotes] = useState(initialNotes);
  const [savedNotes, setSavedNotes] = useState(initialNotes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const dirty = notes !== savedNotes;

  async function save() {
    if (saving || !dirty) return;
    setError(null);
    setSaving(true);
    const result = await apiRequest(`/api/leads/${leadId}`, {
      method: "PATCH",
      json: { notes },
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setSavedNotes(notes);
    setSaved(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setSaved(false), 2500);
    router.refresh();
  }

  return (
    <section className={`${cardClass} ${cardPad}`} aria-labelledby="lead-notes-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="lead-notes-title" className={sectionTitleClass}>
          Notes
        </h2>
        {saved ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-positive" role="status">
            <IconCheck className="h-3.5 w-3.5" />
            Notes saved
          </span>
        ) : null}
      </div>
      <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
        Keep context for follow-ups: budget signals, timeline, who you spoke
        with, or next steps. Only you can see these notes.
      </p>

      <form
        className="mt-4 space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {error ? (
          <div className={alertErrorClass} role="alert">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}
        <label htmlFor="lead-notes" className="sr-only">
          Lead notes
        </label>
        <textarea
          id="lead-notes"
          name="notes"
          rows={5}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
          maxLength={MAX_NOTES}
          placeholder="Add a note about this lead..."
          className={textareaClass}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={hintClass}>
            {notes.length}/{MAX_NOTES} characters
          </p>
          <button
            type="submit"
            className={buttonSmallPrimary}
            disabled={saving || !dirty}
          >
            {saving ? "Saving..." : dirty ? "Save notes" : "Saved"}
          </button>
        </div>
      </form>
    </section>
  );
}
