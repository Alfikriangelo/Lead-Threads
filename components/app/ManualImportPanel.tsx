"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconArrowRight } from "./icons";
import {
  alertErrorClass,
  buttonPrimary,
  cardClass,
  cardPad,
  hintClass,
  inputClass,
  labelClass,
  sectionTitleClass,
  textareaClass,
} from "./ui";

export default function ManualImportPanel() {
  const router = useRouter();
  const [content, setContent] = useState("");
  const [author, setAuthor] = useState("");
  const [publishedAt, setPublishedAt] = useState("");
  const [permalink, setPermalink] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const trimmed = content.trim();
    if (trimmed.length < 10) {
      setError("Paste at least 10 characters of the post.");
      return;
    }
    if (trimmed.length > 1000) {
      setError("Keep the imported post under 1,000 characters.");
      return;
    }

    setError(null);
    setPending(true);
    const result = await apiRequest<{ leadId: string }>("/api/import", {
      method: "POST",
      json: {
        content: trimmed,
        authorIdentifier: author.trim() || undefined,
        publishedAt: publishedAt || undefined,
        permalink: permalink.trim() || undefined,
      },
    });
    setPending(false);

    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    router.push(`/leads/${result.data.leadId}`);
    router.refresh();
  }

  return (
    <section className={`${cardClass} ${cardPad}`} aria-labelledby="manual-import-title">
      <p className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.16em] text-accent">
        Manual import
      </p>
      <h2 id="manual-import-title" className={`mt-1.5 ${sectionTitleClass}`}>
        Paste a post yourself
      </h2>
      <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
        Found a relevant post elsewhere? Paste it here and the AI analysis runs
        the same way. It is saved as a new lead with New status.
      </p>

      <form className="mt-4 space-y-3.5" onSubmit={onSubmit} noValidate>
        {error ? (
          <div className={alertErrorClass} role="alert">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        <div>
          <label htmlFor="import-content" className={labelClass}>
            Post text
          </label>
          <textarea
            id="import-content"
            name="content"
            rows={5}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="Paste the full post text here..."
            maxLength={1000}
            required
            className={textareaClass}
          />
          <p className={hintClass}>{content.length}/1000 characters</p>
        </div>

        <div className="grid gap-3.5 sm:grid-cols-2">
          <div>
            <label htmlFor="import-author" className={labelClass}>
              Author handle <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id="import-author"
              name="authorIdentifier"
              type="text"
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
              placeholder="username"
              maxLength={80}
              autoComplete="off"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="import-date" className={labelClass}>
              Published date <span className="font-normal text-muted">(optional)</span>
            </label>
            <input
              id="import-date"
              name="publishedAt"
              type="date"
              value={publishedAt}
              onChange={(event) => setPublishedAt(event.target.value)}
              className={inputClass}
            />
          </div>
        </div>

        <div>
          <label htmlFor="import-permalink" className={labelClass}>
            Post link <span className="font-normal text-muted">(optional)</span>
          </label>
          <input
            id="import-permalink"
            name="permalink"
            type="url"
            value={permalink}
            onChange={(event) => setPermalink(event.target.value)}
            placeholder="https://www.threads.net/..."
            maxLength={500}
            autoComplete="off"
            className={inputClass}
          />
        </div>

        <button type="submit" className={`${buttonPrimary} w-full`} disabled={pending}>
          {pending ? "Analyzing post..." : "Import and analyze"}
          {!pending ? <IconArrowRight className="h-4 w-4" /> : null}
        </button>
        <p className={hintClass}>
          Only import posts you are allowed to use. Do not paste private
          messages or personal data.
        </p>
      </form>
    </section>
  );
}
