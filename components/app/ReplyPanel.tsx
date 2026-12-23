"use client";

import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/client";
import { copyText } from "@/lib/clipboard";
import type { ReplySuggestionRecord } from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import { ProviderBadge } from "./Badges";
import {
  IconAlert,
  IconCheck,
  IconCopy,
  IconRefresh,
  IconSparkles,
} from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  buttonSmall,
  buttonSmallPrimary,
  cardClass,
  cardPad,
  hintClass,
  sectionTitleClass,
  textareaClass,
} from "./ui";

const MAX_REPLY = 1200;

export default function ReplyPanel({
  leadId,
  initialReplies,
}: {
  leadId: string;
  initialReplies: ReplySuggestionRecord[];
}) {
  const [replies, setReplies] = useState(initialReplies);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function generate() {
    if (generating) return;
    setError(null);
    setGenerating(true);
    const result = await apiRequest<{ reply: ReplySuggestionRecord }>(
      `/api/leads/${leadId}/reply-suggestion`,
      { method: "POST" },
    );
    setGenerating(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setReplies((previous) => [result.data.reply, ...previous]);
  }

  function replaceReply(updated: ReplySuggestionRecord) {
    setReplies((previous) =>
      previous.map((item) => (item.id === updated.id ? updated : item)),
    );
  }

  return (
    <section className={`${cardClass} ${cardPad}`} aria-labelledby="reply-panel-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="reply-panel-title" className={sectionTitleClass}>
            Reply drafts
          </h2>
          <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
            Draft a helpful reply, then edit and copy it. Drafts are never
            posted or sent automatically. You stay in control of what you send.
          </p>
        </div>
      </div>

      <button
        type="button"
        className={`${buttonSmallPrimary} mt-4`}
        onClick={() => void generate()}
        disabled={generating}
      >
        {generating ? (
          <IconRefresh className="h-4 w-4 animate-spin" />
        ) : (
          <IconSparkles className="h-4 w-4" />
        )}
        {generating ? "Drafting..." : replies.length > 0 ? "Generate another draft" : "Generate reply draft"}
      </button>

      {error ? (
        <div className={`${alertErrorClass} mt-4`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {replies.length === 0 ? (
        <p className={`${hintClass} mt-4`}>
          No drafts yet. Generate one to get a friendly starting point based on
          the post and analysis.
        </p>
      ) : (
        <ul className="mt-4 space-y-4">
          {replies.map((reply) => (
            <li key={reply.id}>
              <ReplyDraftCard reply={reply} onUpdated={replaceReply} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ReplyDraftCard({
  reply,
  onUpdated,
}: {
  reply: ReplySuggestionRecord;
  onUpdated: (updated: ReplySuggestionRecord) => void;
}) {
  const [content, setContent] = useState(reply.generatedContent);
  const [savedContent, setSavedContent] = useState(reply.generatedContent);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const dirty = content.trim() !== savedContent.trim();

  async function save() {
    if (saving || !dirty) return;
    const trimmed = content.trim();
    if (!trimmed) {
      setError("Reply cannot be empty.");
      return;
    }
    if (trimmed.length > MAX_REPLY) {
      setError("Keep the reply under 1,200 characters.");
      return;
    }
    setError(null);
    setSaving(true);
    const result = await apiRequest<{ reply: ReplySuggestionRecord }>(
      `/api/replies/${reply.id}`,
      { method: "PATCH", json: { content: trimmed } },
    );
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setContent(result.data.reply.generatedContent);
    setSavedContent(result.data.reply.generatedContent);
    onUpdated(result.data.reply);
  }

  async function copy() {
    const ok = await copyText(content.trim());
    setCopied(ok ? "ok" : "failed");
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(null), 2500);
  }

  return (
    <article className="rounded-[14px] border border-line bg-paper/60 p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <ProviderBadge provider={reply.modelProvider} />
        <span className="text-xs text-muted">
          Drafted{" "}
          <time dateTime={reply.createdAt}>{formatDateTime(reply.createdAt)}</time>
        </span>
      </div>

      {error ? (
        <div className={`${alertErrorClass} mt-3`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      <label htmlFor={`reply-${reply.id}`} className="sr-only">
        Reply draft text
      </label>
      <textarea
        id={`reply-${reply.id}`}
        value={content}
        onChange={(event) => setContent(event.target.value)}
        rows={5}
        maxLength={MAX_REPLY}
        className={`${textareaClass} mt-2.5 bg-surface`}
      />

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">
          {content.trim().length}/{MAX_REPLY} characters
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonSmall}
            onClick={() => void save()}
            disabled={saving || !dirty}
          >
            {saving ? "Saving..." : dirty ? "Save changes" : "Saved"}
          </button>
          <button
            type="button"
            className={buttonSmallPrimary}
            onClick={() => void copy()}
          >
            {copied === "ok" ? (
              <IconCheck className="h-3.5 w-3.5" />
            ) : (
              <IconCopy className="h-3.5 w-3.5" />
            )}
            {copied === "ok" ? "Copied" : "Copy reply"}
          </button>
        </div>
      </div>

      {copied === "ok" ? (
        <p className={`${alertSuccessClass} mt-3`} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Reply copied. Paste it into Threads when you are ready to send it
            yourself.
          </span>
        </p>
      ) : null}
      {copied === "failed" ? (
        <p className={`${alertErrorClass} mt-3`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Could not copy automatically. Select the draft text and copy it
            manually.
          </span>
        </p>
      ) : null}
    </article>
  );
}
