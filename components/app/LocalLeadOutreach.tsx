"use client";

import { useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from "react";
import { copyText } from "@/lib/clipboard";
import type { LocalBusinessLeadRecord } from "@/lib/domain";
import {
  buildLocalLeadOutreachMessage,
  buildLocalLeadWhatsAppUrl,
} from "@/lib/local-lead-outreach";
import { IconCheck, IconCopy, IconSend } from "./icons";

function useLocalLeadMessage(lead: LocalBusinessLeadRecord): string {
  // Start with a time-neutral greeting so SSR and hydration always match.
  const [message, setMessage] = useState(() =>
    buildLocalLeadOutreachMessage(lead, { greeting: null }),
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setMessage(buildLocalLeadOutreachMessage(lead));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [lead]);

  return message;
}

type LocalLeadWhatsAppLinkProps = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  "href"
> & {
  lead: LocalBusinessLeadRecord;
  children: ReactNode;
};

export function LocalLeadWhatsAppLink({
  lead,
  children,
  ...anchorProps
}: LocalLeadWhatsAppLinkProps) {
  const message = useLocalLeadMessage(lead);
  const href = buildLocalLeadWhatsAppUrl(lead, { message });
  if (!href) {
    return <span className={anchorProps.className}>{children}</span>;
  }
  return (
    <a
      {...anchorProps}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}

export function LocalLeadOutreachCard({
  lead,
  className = "",
}: {
  lead: LocalBusinessLeadRecord;
  className?: string;
}) {
  const message = useLocalLeadMessage(lead);
  const [copied, setCopied] = useState<"idle" | "ok" | "error">("idle");

  useEffect(() => {
    if (copied === "idle") return;
    const timer = window.setTimeout(() => setCopied("idle"), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function onCopy() {
    const ok = await copyText(message);
    setCopied(ok ? "ok" : "error");
  }

  return (
    <details
      className={`rounded-control border border-line bg-paper/60 px-3 py-2 text-xs ${className}`}
    >
      <summary className="cursor-pointer select-none font-medium text-ink marker:text-muted">
        Rekomendasi pesan WhatsApp
      </summary>
      <p className="mt-2 whitespace-pre-line leading-relaxed text-body">
        {message}
      </p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        {lead.phone ? (
          <LocalLeadWhatsAppLink
            lead={lead}
            className="inline-flex h-8 items-center gap-1.5 rounded-control border border-line-strong bg-surface px-3 text-[11px] font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft"
          >
            <IconSend className="h-3.5 w-3.5" />
            Buka WhatsApp
          </LocalLeadWhatsAppLink>
        ) : null}
        <button
          type="button"
          onClick={() => void onCopy()}
          className="inline-flex h-8 items-center gap-1.5 rounded-control border border-line-strong bg-surface px-3 text-[11px] font-medium text-ink transition-colors hover:border-accent hover:bg-accent-soft"
        >
          {copied === "ok" ? (
            <IconCheck className="h-3.5 w-3.5 text-positive" />
          ) : (
            <IconCopy className="h-3.5 w-3.5" />
          )}
          {copied === "ok"
            ? "Pesan tersalin"
            : copied === "error"
              ? "Gagal menyalin"
              : "Salin pesan"}
        </button>
      </div>
    </details>
  );
}
