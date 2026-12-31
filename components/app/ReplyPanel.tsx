"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/client";
import { copyText } from "@/lib/clipboard";
import {
  REPLY_SEND_SOURCE_LABELS,
  type ReplyOutcomeRecord,
  type ReplySuggestionRecord,
} from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import { THREADS_REPLY_MAX_CHARS } from "@/lib/site";
import { ProviderBadge } from "./Badges";
import ReplyOutcomeFeedback from "./ReplyOutcomeFeedback";
import {
  IconAlert,
  IconCheck,
  IconCopy,
  IconRefresh,
  IconSend,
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

const MAX_REPLY = THREADS_REPLY_MAX_CHARS;

type ReplySendReadiness = {
  ready: boolean;
  postSendable: boolean;
  reason: string | null;
};

const DEFAULT_SEND_READINESS: ReplySendReadiness = {
  ready: false,
  postSendable: false,
  reason: null,
};

export default function ReplyPanel({
  leadId,
  initialReplies,
  sendReadiness = DEFAULT_SEND_READINESS,
  initialOutcomes = {},
}: {
  leadId: string;
  initialReplies: ReplySuggestionRecord[];
  sendReadiness?: ReplySendReadiness;
  initialOutcomes?: Record<string, ReplyOutcomeRecord>;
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
            Draft a helpful reply, then edit and copy it. Replies are not
            posted automatically unless you turn on scheduled auto-send in
            Settings. When direct send is available, the Send button publishes
            the reply from your connected Threads account only after you
            confirm.
          </p>
          {sendReadiness.reason ? (
            <p className={`${hintClass} mt-2`}>
              {sendReadiness.reason}
              {!sendReadiness.ready &&
              sendReadiness.postSendable &&
              /settings/i.test(sendReadiness.reason) ? (
                <>
                  {" "}
                  <Link
                    href="/settings"
                    className="font-medium text-accent underline-offset-4 hover:underline"
                  >
                    Open Settings
                  </Link>
                </>
              ) : null}
            </p>
          ) : null}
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
              <ReplyDraftCard
                reply={reply}
                sendReadiness={sendReadiness}
                initialOutcome={initialOutcomes[reply.id] ?? null}
                onUpdated={replaceReply}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ReplyDraftCard({
  reply,
  sendReadiness,
  initialOutcome,
  onUpdated,
}: {
  reply: ReplySuggestionRecord;
  sendReadiness: ReplySendReadiness;
  initialOutcome: ReplyOutcomeRecord | null;
  onUpdated: (updated: ReplySuggestionRecord) => void;
}) {
  const [content, setContent] = useState(reply.generatedContent);
  const [savedContent, setSavedContent] = useState(reply.generatedContent);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    };
  }, []);

  const dirty = content.trim() !== savedContent.trim();
  const sent = Boolean(reply.sentAt);

  async function save() {
    if (saving || !dirty || sent) return;
    const trimmed = content.trim();
    if (!trimmed) {
      setError("Reply cannot be empty.");
      return;
    }
    if (trimmed.length > MAX_REPLY) {
      setError(`Keep the reply under ${MAX_REPLY} characters.`);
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

  async function send() {
    if (sending || sent || !sendReadiness.ready) return;
    const trimmed = content.trim();
    if (!trimmed) {
      setError("Reply cannot be empty.");
      return;
    }
    if (trimmed.length > MAX_REPLY) {
      setError(`Keep the reply under ${MAX_REPLY} characters.`);
      return;
    }
    const confirmed = window.confirm(
      "Send this reply to Threads now? It will be published as a reply from your connected Threads account. This cannot be undone and this draft cannot be sent again.",
    );
    if (!confirmed) return;
    setError(null);
    setSending(true);
    const result = await apiRequest<{ reply: ReplySuggestionRecord }>(
      `/api/replies/${reply.id}/send`,
      { method: "POST", json: { content: trimmed } },
    );
    setSending(false);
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
        {reply.sentAt ? (
          <span className="text-xs font-medium text-positive">
            Sent via {REPLY_SEND_SOURCE_LABELS[reply.sendSource]}
          </span>
        ) : null}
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
        readOnly={sent}
        className={`${textareaClass} mt-2.5 bg-surface`}
      />

      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <p className="text-xs text-muted">
          {content.trim().length}/{MAX_REPLY} characters
        </p>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <button
            type="button"
            className={`${buttonSmall} flex-1 justify-center sm:flex-none`}
            onClick={() => void save()}
            disabled={saving || !dirty || sent}
          >
            {saving ? "Saving..." : dirty ? "Save changes" : "Saved"}
          </button>
          <button
            type="button"
            className={`${buttonSmall} flex-1 justify-center sm:flex-none`}
            onClick={() => void copy()}
          >
            {copied === "ok" ? (
              <IconCheck className="h-3.5 w-3.5" />
            ) : (
              <IconCopy className="h-3.5 w-3.5" />
            )}
            {copied === "ok" ? "Copied" : "Copy reply"}
          </button>
          <button
            type="button"
            className={`${buttonSmallPrimary} flex-1 justify-center sm:flex-none`}
            onClick={() => void send()}
            disabled={sending || sent || !sendReadiness.ready}
            title={!sendReadiness.ready ? sendReadiness.reason ?? undefined : undefined}
          >
            <IconSend className="h-3.5 w-3.5" />
            {sending ? "Sending..." : sent ? "Sent to Threads" : "Send to Threads"}
          </button>
        </div>
      </div>

      {reply.sentAt ? (
        <>
          <p className={`${alertSuccessClass} mt-3`} role="status">
            <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Sent to Threads {formatDateTime(reply.sentAt)} via{" "}
              {REPLY_SEND_SOURCE_LABELS[reply.sendSource]}.
              {reply.remoteReplyId
                ? ` Threads reply ID: ${reply.remoteReplyId}.`
                : ""}
            </span>
          </p>
          <ReplyOutcomeFeedback
            replyId={reply.id}
            initialOutcome={initialOutcome}
          />
        </>
      ) : null}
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
