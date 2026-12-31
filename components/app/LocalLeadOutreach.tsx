"use client";

import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type AnchorHTMLAttributes,
  type ReactNode,
} from "react";
import { apiRequest } from "@/lib/client";
import { copyText } from "@/lib/clipboard";
import type { LocalBusinessLeadRecord } from "@/lib/domain";
import {
  buildLocalLeadOutreachMessage,
  buildLocalLeadWhatsAppUrl,
} from "@/lib/local-lead-outreach";
import { IconCheck, IconCopy, IconSend } from "./icons";

type LeadOutreachStatus = "idle" | "loading" | "ready" | "error";

type LeadOutreachState = {
  status: LeadOutreachStatus;
  message: string | null;
  source: "template" | "ai";
  error: string | null;
};

const EMPTY_OUTREACH_STATE: LeadOutreachState = {
  status: "idle",
  message: null,
  source: "template",
  error: null,
};

const leadOutreachStates = new Map<string, LeadOutreachState>();
const leadOutreachListeners = new Map<string, Set<() => void>>();

function emitLeadOutreach(leadId: string) {
  const listeners = leadOutreachListeners.get(leadId);
  if (!listeners) return;
  for (const listener of [...listeners]) listener();
}

function setLeadOutreachState(leadId: string, state: LeadOutreachState) {
  leadOutreachStates.set(leadId, state);
  emitLeadOutreach(leadId);
}

function subscribeToLeadOutreach(leadId: string, listener: () => void) {
  let listeners = leadOutreachListeners.get(leadId);
  if (!listeners) {
    listeners = new Set();
    leadOutreachListeners.set(leadId, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners?.delete(listener);
    if (listeners && listeners.size === 0) {
      leadOutreachListeners.delete(leadId);
    }
  };
}

function getLeadOutreachSnapshot(leadId: string): LeadOutreachState {
  return leadOutreachStates.get(leadId) ?? EMPTY_OUTREACH_STATE;
}

function getEmptyOutreachSnapshot(): LeadOutreachState {
  return EMPTY_OUTREACH_STATE;
}

async function loadLeadOutreachMessage(lead: LocalBusinessLeadRecord) {
  if (typeof window === "undefined") return;
  const current = leadOutreachStates.get(lead.id);
  if (
    current &&
    (current.status === "loading" || current.status === "ready")
  ) {
    return;
  }
  setLeadOutreachState(lead.id, {
    status: "loading",
    message: current?.message ?? null,
    source: current?.source ?? "template",
    error: null,
  });
  const result = await apiRequest<{
    message: string;
    source?: "ai" | "template";
  }>("/local-leads/outreach-message", {
    method: "POST",
    json: { leadId: lead.id },
  });
  if (result.ok && result.data?.message) {
    setLeadOutreachState(lead.id, {
      status: "ready",
      message: result.data.message,
      source: result.data.source === "ai" ? "ai" : "template",
      error: null,
    });
    return;
  }
  setLeadOutreachState(lead.id, {
    status: "error",
    message: current?.message ?? null,
    source: current?.source ?? "template",
    error: result.ok
      ? "The response did not include a message."
      : result.error.message,
  });
}

function useLeadOutreachState(leadId: string): LeadOutreachState {
  const subscribe = useCallback(
    (listener: () => void) => subscribeToLeadOutreach(leadId, listener),
    [leadId],
  );
  const getSnapshot = useCallback(
    () => getLeadOutreachSnapshot(leadId),
    [leadId],
  );
  return useSyncExternalStore(
    subscribe,
    getSnapshot,
    getEmptyOutreachSnapshot,
  );
}

function useLeadOutreachMessage(lead: LocalBusinessLeadRecord) {
  const state = useLeadOutreachState(lead.id);
  // Before the AI message loads, use the deterministic neutral-greeting
  // template so SSR and hydration always match.
  const message =
    state.message ??
    buildLocalLeadOutreachMessage(lead, { greeting: null });
  return { message, state };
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
  const { message } = useLeadOutreachMessage(lead);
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
  const { message, state } = useLeadOutreachMessage(lead);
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
      onToggle={(event) => {
        if (event.currentTarget.open) {
          void loadLeadOutreachMessage(lead);
        }
      }}
    >
      <summary className="cursor-pointer select-none font-medium text-ink marker:text-muted">
        Rekomendasi pesan WhatsApp
      </summary>
      {state.status === "loading" ? (
        <p className="mt-2 text-[11px] leading-relaxed text-muted">
          Menyusun pesan AI dari data Google Maps…
        </p>
      ) : state.status === "error" ? (
        <p
          role="alert"
          className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-relaxed text-danger"
        >
          Gagal membuat pesan AI, menampilkan template.
          <button
            type="button"
            onClick={() => void loadLeadOutreachMessage(lead)}
            className="font-medium underline underline-offset-2"
          >
            Coba lagi
          </button>
        </p>
      ) : state.status === "ready" && state.source === "ai" ? (
        <p className="mt-2 text-[11px] leading-relaxed text-muted">
          Dibuat AI dari data Google Maps
        </p>
      ) : null}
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
