"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  LOCAL_LEAD_CONFIDENCE_LABELS,
  LOCAL_LEAD_SOURCE_LABELS,
  LOCAL_WEBSITE_STATUSES,
  LOCAL_WEBSITE_STATUS_LABELS,
  type LocalBusinessLeadRecord,
  type LocalWebsiteStatus,
} from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import type { LocalLeadPageResult } from "@/lib/store/types";
import type { LocalLeadListQueryInput } from "@/lib/validation";
import {
  IconAlert,
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconExternal,
  IconMap,
  IconSearch,
  IconTrash,
} from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  badgeBase,
  buttonBase,
  buttonSmall,
  cardClass,
  cardPad,
  emptyStateClass,
  inputClass,
  sectionTitleClass,
} from "./ui";

type SavedListFilter = "all" | LocalWebsiteStatus;
type SavedContactFilter = "all" | "contacted" | "uncontacted";
type PaginationItem = number | "ellipsis-start" | "ellipsis-end";

const PAGE_SIZE = 15;

const CONTACT_FILTERS: { value: SavedContactFilter; label: string }[] = [
  { value: "all", label: "All contacts" },
  { value: "contacted", label: "Contacted" },
  { value: "uncontacted", label: "Not contacted" },
];

const STATUS_AVATAR_CLASSES: Record<LocalWebsiteStatus, string> = {
  NO_WEBSITE: "bg-accent-soft text-accent-dark",
  SOCIAL_ONLY: "bg-warning-soft text-warning",
  HAS_WEBSITE: "border border-line bg-paper text-muted",
};

function leadInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function websiteHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function businessStatusLabel(status: string): string {
  if (status === "OPERATIONAL") return "Operational";
  if (status === "CLOSED_PERMANENTLY") return "Permanently closed";
  if (status === "CLOSED_TEMPORARILY") return "Temporarily closed";
  const label = status.replace(/_/g, " ").toLowerCase();
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function paginationItems(
  currentPage: number,
  totalPages: number,
): PaginationItem[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  const start = Math.max(2, Math.min(currentPage - 1, totalPages - 4));
  const end = Math.min(totalPages - 1, Math.max(currentPage + 1, 5));
  const items: PaginationItem[] = [1];
  if (start > 2) items.push("ellipsis-start");
  for (let page = start; page <= end; page += 1) items.push(page);
  if (end < totalPages - 1) items.push("ellipsis-end");
  items.push(totalPages);
  return items;
}

function WebsiteStatusBadge({ status }: { status: LocalWebsiteStatus }) {
  const tone =
    status === "NO_WEBSITE"
      ? "border-accent-line bg-accent-soft text-accent-dark"
      : status === "SOCIAL_ONLY"
        ? "border-[#f0d49b] bg-warning-soft text-warning"
        : "border-line bg-paper text-muted";
  return (
    <span className={`${badgeBase} ${tone}`}>
      {LOCAL_WEBSITE_STATUS_LABELS[status]}
    </span>
  );
}

type SavedQuery = Pick<
  LocalLeadListQueryInput,
  "page" | "limit" | "status" | "contact" | "q" | "sort"
>;

function savedHref(query: SavedQuery, overrides: Partial<SavedQuery> = {}) {
  const next = { ...query, ...overrides };
  const params = new URLSearchParams();
  if (next.page > 1) params.set("page", String(next.page));
  if (next.limit !== PAGE_SIZE) params.set("limit", String(next.limit));
  if (next.status) params.set("status", next.status);
  if (next.contact) params.set("contact", next.contact);
  if (next.q) params.set("q", next.q);
  const search = params.toString();
  return search ? `/local-leads/saved?${search}` : "/local-leads/saved";
}

export default function SavedLocalLeadsTable({
  initialPage,
  query,
}: {
  initialPage: LocalLeadPageResult;
  query: SavedQuery;
}) {
  const router = useRouter();
  const pageResult = initialPage;
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [contactPendingId, setContactPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const statusFilter: SavedListFilter = query.status ?? "all";
  const contactFilter: SavedContactFilter = query.contact ?? "all";
  const normalizedListQuery = query.q?.trim() ?? "";
  const hasFilters =
    statusFilter !== "all" ||
    contactFilter !== "all" ||
    normalizedListQuery.length > 0;
  const leads = pageResult.items;
  const total = pageResult.total;
  const scopeTotal = pageResult.scopeTotal;
  const totalPages = Math.max(1, Math.ceil(total / pageResult.limit));
  const safePage = Math.min(pageResult.page, totalPages);
  const pageStart = total === 0 ? 0 : (safePage - 1) * pageResult.limit;

  function refreshAfterMutation(removesRow: boolean) {
    if (removesRow && leads.length === 1 && safePage > 1) {
      router.push(savedHref(query, { page: safePage - 1 }));
      return;
    }
    router.refresh();
  }

  async function onToggleContacted(lead: LocalBusinessLeadRecord) {
    if (contactPendingId || deletingId) return;
    setError(null);
    setNotice(null);
    const nextContacted = !lead.contacted;
    setContactPendingId(lead.id);
    const result = await apiRequest<{ lead: LocalBusinessLeadRecord }>(
      `/api/local-leads/${lead.id}`,
      {
        method: "PATCH",
        json: { contacted: nextContacted },
      },
    );
    setContactPendingId(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    const updated = result.data.lead;
    setNotice(
      nextContacted
        ? `${updated.name} marked as contacted. It now appears in the Local business leads group on the Leads page.`
        : `${updated.name} marked as not contacted and removed from the Leads local group.`,
    );
    const removesRow =
      (contactFilter === "contacted" && !nextContacted) ||
      (contactFilter === "uncontacted" && nextContacted);
    refreshAfterMutation(removesRow);
  }

  async function onDelete(lead: LocalBusinessLeadRecord) {
    if (deletingId) return;
    const confirmed = window.confirm(
      `Remove "${lead.name}" from your saved local leads?`,
    );
    if (!confirmed) return;
    setError(null);
    setNotice(null);
    setDeletingId(lead.id);
    const result = await apiRequest(`/api/local-leads/${lead.id}`, {
      method: "DELETE",
    });
    setDeletingId(null);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setNotice(`Removed ${lead.name} from saved local leads.`);
    refreshAfterMutation(true);
  }

  const statusCounts = pageResult.statusCounts;
  const contactCounts = pageResult.contactCounts;

  return (
    <section
      className={`${cardClass} ${cardPad} mt-6`}
      aria-labelledby="saved-local-leads-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="saved-local-leads-title" className={sectionTitleClass}>
          Saved local leads
        </h2>
        <span className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.12em] text-muted">
          {scopeTotal} {scopeTotal === 1 ? "lead" : "leads"}
        </span>
      </div>
      <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
        These leads stay saved across searches. New Google Maps searches do not
        replace this table with their current results.
      </p>

      {scopeTotal > 0 ? (
        <div className="mt-4 space-y-3 rounded-card border border-line bg-paper/60 p-3 sm:p-4">
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Filter saved leads by website status"
          >
            {(["all", ...LOCAL_WEBSITE_STATUSES] as SavedListFilter[]).map(
              (value) => {
                const active = statusFilter === value;
                const label =
                  value === "all"
                    ? "All"
                    : LOCAL_WEBSITE_STATUS_LABELS[value];
                return (
                  <Link
                    key={value}
                    href={savedHref(query, {
                      page: 1,
                      status: value === "all" ? undefined : value,
                    })}
                    aria-current={active ? "page" : undefined}
                    className={`${buttonBase} min-h-11 border px-3 text-xs sm:min-h-9 ${
                      active
                        ? "border-accent bg-accent text-white"
                        : "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft"
                    }`}
                  >
                    {label}
                    <span
                      className={`font-mono text-[0.6875rem] ${
                        active ? "text-white/80" : "text-muted"
                      }`}
                    >
                      {statusCounts[value]}
                    </span>
                  </Link>
                );
              },
            )}
          </div>
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Filter saved leads by contact status"
          >
            {CONTACT_FILTERS.map((option) => {
              const active = contactFilter === option.value;
              return (
                <Link
                  key={option.value}
                  href={savedHref(query, {
                    page: 1,
                    contact:
                      option.value === "all" ? undefined : option.value,
                  })}
                  aria-current={active ? "page" : undefined}
                  className={`${buttonBase} min-h-11 border px-3 text-xs sm:min-h-9 ${
                    active
                      ? "border-accent bg-accent text-white"
                      : "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft"
                  }`}
                >
                  {option.label}
                  <span
                    className={`font-mono text-[0.6875rem] ${
                      active ? "text-white/80" : "text-muted"
                    }`}
                  >
                    {contactCounts[option.value]}
                  </span>
                </Link>
              );
            })}
          </div>
          <form
            action="/local-leads/saved"
            method="get"
            className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
          >
            {statusFilter !== "all" ? (
              <input type="hidden" name="status" value={statusFilter} />
            ) : null}
            {contactFilter !== "all" ? (
              <input type="hidden" name="contact" value={contactFilter} />
            ) : null}
            <label htmlFor="saved-table-filter" className="sr-only">
              Filter saved local leads by name, category, address, or phone
            </label>
            <input
              id="saved-table-filter"
              name="q"
              type="search"
              defaultValue={normalizedListQuery}
              placeholder="Filter by name, category, address, or phone..."
              autoComplete="off"
              className={`${inputClass} min-w-0 flex-1 basis-full sm:basis-56`}
            />
            <button
              type="submit"
              className={`${buttonBase} h-11 border border-line-strong bg-surface px-4 text-xs text-ink hover:border-accent hover:bg-accent-soft sm:h-10`}
            >
              <IconSearch className="h-3.5 w-3.5" />
              Filter
            </button>
            {hasFilters ? (
              <Link
                href="/local-leads/saved"
                className={`${buttonSmall} min-h-11 sm:min-h-9`}
              >
                Clear filters
              </Link>
            ) : null}
            <span className="text-xs text-muted sm:ml-auto">
              {total} of {scopeTotal} shown
            </span>
          </form>
        </div>
      ) : null}

      {error ? (
        <div className={`${alertErrorClass} mt-3`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {notice ? (
        <div className={`${alertSuccessClass} mt-3`} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}

      {scopeTotal === 0 ? (
        <div className={`${emptyStateClass} mt-4`}>
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <IconMap className="h-5 w-5" />
          </span>
          <div>
            <h3 className="font-display text-lg font-medium tracking-[-0.02em] text-ink">
              No saved local leads yet
            </h3>
            <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-body">
              Run a search on the Local Leads page and matching businesses will
              be saved here for later review.
            </p>
          </div>
        </div>
      ) : leads.length === 0 ? (
        <div className={`${emptyStateClass} mt-4`}>
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <IconSearch className="h-5 w-5" />
          </span>
          <div>
            <h3 className="font-display text-lg font-medium tracking-[-0.02em] text-ink">
              No saved leads match this filter
            </h3>
            <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-body">
              Try a different keyword or clear the filters to see all{" "}
              {scopeTotal} saved {scopeTotal === 1 ? "lead" : "leads"}.
            </p>
            <Link
              href="/local-leads/saved"
              className={`${buttonSmall} mt-3`}
            >
              Clear filters
            </Link>
          </div>
        </div>
      ) : (
        <>
          <ul className="mt-4 grid gap-3 xl:hidden" aria-label="Saved local leads">
            {leads.map((lead) => {
              const hasCoordinates =
                lead.latitude !== null && lead.longitude !== null;
              const closed =
                lead.businessStatus !== null &&
                lead.businessStatus !== "OPERATIONAL";
              const phoneHref = lead.phone
                ? `tel:${lead.phone.replace(/[^\d+]/g, "")}`
                : null;
              return (
                <li
                  key={lead.id}
                  className="min-w-0 rounded-card border border-line bg-surface p-3.5 shadow-card sm:p-4"
                >
                  <div className="flex items-start gap-3">
                    <span
                      aria-hidden="true"
                      className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                        STATUS_AVATAR_CLASSES[lead.websiteStatus]
                      }`}
                    >
                      {leadInitials(lead.name)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words text-sm font-semibold leading-snug text-ink">
                        {lead.name}
                      </h3>
                      <p className="mt-0.5 text-xs text-muted">
                        {lead.category ?? "Uncategorized local business"}
                      </p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                        <span>
                          <span aria-hidden="true" className="text-warning">
                            ★
                          </span>{" "}
                          {lead.rating !== null
                            ? lead.rating.toFixed(1)
                            : "No rating"}
                          {lead.reviewCount !== null
                            ? ` (${lead.reviewCount})`
                            : ""}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Updated {formatDateTime(lead.updatedAt)}
                        </span>
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <WebsiteStatusBadge status={lead.websiteStatus} />
                    <span
                      className={`${badgeBase} ${
                        lead.contacted
                          ? "border-[#bfe3d2] bg-positive-soft text-positive"
                          : "border-line bg-paper text-muted"
                      }`}
                    >
                      {lead.contacted ? (
                        <IconCheck className="h-3.5 w-3.5" />
                      ) : null}
                      {lead.contacted ? "Contacted" : "Not contacted"}
                    </span>
                    <span
                      className={`${badgeBase} border-line bg-surface text-muted`}
                      title="Based on how many public details Google returned for this business."
                    >
                      {LOCAL_LEAD_CONFIDENCE_LABELS[lead.confidence]}
                    </span>
                    {closed ? (
                      <span
                        className={`${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`}
                      >
                        {businessStatusLabel(lead.businessStatus ?? "")}
                      </span>
                    ) : null}
                  </div>

                  <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                    <div className="min-w-0">
                      <dt className="font-medium text-muted">Website</dt>
                      <dd className="mt-0.5 break-words text-body">
                        {lead.websiteUrl ? (
                          <a
                            href={lead.websiteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-accent underline-offset-2 hover:underline"
                          >
                            {websiteHost(lead.websiteUrl)}
                          </a>
                        ) : (
                          "None listed"
                        )}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="font-medium text-muted">Phone</dt>
                      <dd className="mt-0.5 break-words text-body">
                        {lead.phone && phoneHref ? (
                          <a
                            href={phoneHref}
                            className="text-accent underline-offset-2 hover:underline"
                          >
                            {lead.phone}
                          </a>
                        ) : (
                          "No public phone"
                        )}
                      </dd>
                    </div>
                    <div className="min-w-0 sm:col-span-2">
                      <dt className="font-medium text-muted">Location</dt>
                      <dd className="mt-0.5 break-words leading-relaxed text-body">
                        {lead.address ?? "No address"}
                        <span className="mt-1 block text-[0.6875rem] text-muted">
                          <span className="font-mono">
                            {hasCoordinates
                              ? `${lead.latitude?.toFixed(5)}, ${lead.longitude?.toFixed(5)}`
                              : "No coordinates"}
                          </span>
                          {" · "}
                          {lead.businessStatus
                            ? businessStatusLabel(lead.businessStatus)
                            : "Unknown status"}
                          {" · "}Source:{" "}
                          {LOCAL_LEAD_SOURCE_LABELS[lead.source]}
                        </span>
                      </dd>
                    </div>
                  </dl>

                  <div className="mt-3.5 grid grid-cols-2 gap-2">
                    {lead.googleMapsUrl ? (
                      <a
                        href={lead.googleMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={`${buttonSmall} min-h-11 px-3 text-xs`}
                      >
                        Maps
                        <IconExternal className="h-3.5 w-3.5" />
                      </a>
                    ) : null}
                    {phoneHref ? (
                      <a
                        href={phoneHref}
                        className={`${buttonSmall} min-h-11 px-3 text-xs`}
                      >
                        Call
                      </a>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void onToggleContacted(lead)}
                      disabled={
                        contactPendingId === lead.id ||
                        deletingId === lead.id
                      }
                      aria-pressed={lead.contacted}
                      className={`${buttonSmall} min-h-11 px-3 text-xs ${
                        lead.contacted
                          ? "border-positive bg-positive-soft text-positive hover:border-positive hover:bg-positive-soft"
                          : ""
                      }`}
                    >
                      <IconCheck className="h-3.5 w-3.5" />
                      {contactPendingId === lead.id
                        ? "Saving..."
                        : lead.contacted
                          ? "Not contacted"
                          : "Contacted"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDelete(lead)}
                      disabled={deletingId === lead.id}
                      className={`${buttonSmall} min-h-11 px-3 text-xs text-danger hover:border-danger hover:bg-danger-soft`}
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                      {deletingId === lead.id ? "Removing..." : "Remove"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>

          <div
            className="mt-4 hidden overflow-x-auto rounded-card border border-line bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 xl:block"
            tabIndex={0}
            role="region"
            aria-label="Saved local leads table, scroll horizontally if needed"
          >
            <table className="w-full min-w-[920px] border-collapse text-left text-sm">
              <thead className="bg-paper/70 text-[0.6875rem] uppercase tracking-[0.1em] text-muted">
                <tr>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Business
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Website
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Contact
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Location
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {leads.map((lead) => {
                  const hasCoordinates =
                    lead.latitude !== null && lead.longitude !== null;
                  const closed =
                    lead.businessStatus !== null &&
                    lead.businessStatus !== "OPERATIONAL";
                  const phoneHref = lead.phone
                    ? `tel:${lead.phone.replace(/[^\d+]/g, "")}`
                    : null;
                  return (
                    <tr key={lead.id} className="bg-surface align-top">
                      <td className="px-4 py-4 align-top">
                        <div className="flex items-start gap-2.5">
                          <span
                            aria-hidden="true"
                            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                              STATUS_AVATAR_CLASSES[lead.websiteStatus]
                            }`}
                          >
                            {leadInitials(lead.name)}
                          </span>
                          <div className="min-w-0">
                            <p className="break-words font-medium leading-snug text-ink">
                              {lead.name}
                            </p>
                            <p className="mt-0.5 break-words text-xs text-muted">
                              {lead.category ??
                                "Uncategorized local business"}
                            </p>
                            <p className="mt-1 text-xs text-muted">
                              <span
                                aria-hidden="true"
                                className="text-warning"
                              >
                                ★
                              </span>{" "}
                              {lead.rating !== null
                                ? lead.rating.toFixed(1)
                                : "No rating"}
                              {lead.reviewCount !== null
                                ? ` (${lead.reviewCount})`
                                : ""}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-4 align-top">
                        <WebsiteStatusBadge status={lead.websiteStatus} />
                        {lead.websiteUrl ? (
                          <a
                            href={lead.websiteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1 block max-w-[190px] break-all text-xs text-accent underline-offset-2 hover:underline"
                          >
                            {websiteHost(lead.websiteUrl)}
                          </a>
                        ) : (
                          <p className="mt-1 text-xs text-muted">
                            None listed
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-4 align-top">
                        <div className="flex flex-wrap gap-1.5">
                          <span
                            className={`${badgeBase} ${
                              lead.contacted
                                ? "border-[#bfe3d2] bg-positive-soft text-positive"
                                : "border-line bg-paper text-muted"
                            }`}
                          >
                            {lead.contacted ? (
                              <IconCheck className="h-3.5 w-3.5" />
                            ) : null}
                            {lead.contacted ? "Contacted" : "Not contacted"}
                          </span>
                          <span
                            className={`${badgeBase} border-line bg-surface text-muted`}
                            title="Based on how many public details Google returned for this business."
                          >
                            {LOCAL_LEAD_CONFIDENCE_LABELS[lead.confidence]}
                          </span>
                          {closed ? (
                            <span
                              className={`${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`}
                            >
                              {businessStatusLabel(
                                lead.businessStatus ?? "",
                              )}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-2 text-xs">
                          {lead.phone && phoneHref ? (
                            <a
                              href={phoneHref}
                              className="break-all text-accent underline-offset-2 hover:underline"
                            >
                              {lead.phone}
                            </a>
                          ) : (
                            <span className="text-muted">No public phone</span>
                          )}
                        </p>
                        <p className="mt-1 text-[0.6875rem] text-muted">
                          Source: {LOCAL_LEAD_SOURCE_LABELS[lead.source]}
                          {" · "}Updated {formatDateTime(lead.updatedAt)}
                        </p>
                      </td>
                      <td className="max-w-[280px] px-4 py-4 align-top">
                        {lead.address ? (
                          <p className="break-words text-xs leading-relaxed text-body">
                            {lead.address}
                          </p>
                        ) : (
                          <p className="text-xs text-muted">No address</p>
                        )}
                        <p className="mt-1 break-words text-[0.6875rem] text-muted">
                          <span className="font-mono">
                            {hasCoordinates
                              ? `${lead.latitude?.toFixed(5)}, ${lead.longitude?.toFixed(5)}`
                              : "No coordinates"}
                          </span>
                          {" · "}
                          {lead.businessStatus
                            ? businessStatusLabel(lead.businessStatus)
                            : "Unknown status"}
                        </p>
                      </td>
                      <td className="px-4 py-4 align-top">
                        <div className="flex flex-wrap gap-1.5">
                          {lead.googleMapsUrl ? (
                            <a
                              href={lead.googleMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={`${buttonSmall} h-10 px-2.5 text-xs`}
                            >
                              Maps
                              <IconExternal className="h-3 w-3" />
                            </a>
                          ) : null}
                          {phoneHref ? (
                            <a
                              href={phoneHref}
                              className={`${buttonSmall} h-10 px-2.5 text-xs`}
                            >
                              Call
                            </a>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void onToggleContacted(lead)}
                            disabled={
                              contactPendingId === lead.id ||
                              deletingId === lead.id
                            }
                            aria-pressed={lead.contacted}
                            className={`${buttonSmall} h-10 px-2.5 text-xs ${
                              lead.contacted
                                ? "border-positive bg-positive-soft text-positive hover:border-positive hover:bg-positive-soft"
                                : ""
                            }`}
                          >
                            <IconCheck className="h-3 w-3" />
                            {contactPendingId === lead.id
                              ? "Saving..."
                              : lead.contacted
                                ? "Not contacted"
                                : "Contacted"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDelete(lead)}
                            disabled={deletingId === lead.id}
                            className={`${buttonSmall} h-10 px-2.5 text-xs text-danger hover:border-danger hover:bg-danger-soft`}
                          >
                            <IconTrash className="h-3 w-3" />
                            {deletingId === lead.id ? "Removing..." : "Remove"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-muted">
              Showing{" "}
              <span className="font-medium text-ink">
                {pageStart + 1}–
                {Math.min(pageStart + pageResult.limit, total)}
              </span>{" "}
              of <span className="font-medium text-ink">{total}</span>{" "}
              {hasFilters
                ? `matching (${scopeTotal} total)`
                : total === 1
                  ? "saved lead"
                  : "saved leads"}
            </p>
            {totalPages > 1 ? (
              <nav
                className="flex flex-wrap items-center gap-1.5"
                aria-label="Saved local leads pagination"
              >
                {safePage > 1 ? (
                  <Link
                    href={savedHref(query, { page: safePage - 1 })}
                    className={`${buttonSmall} min-h-11 sm:min-h-9`}
                    aria-label="Previous page"
                  >
                    <IconArrowLeft className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Previous</span>
                  </Link>
                ) : (
                  <span
                    className={`${buttonSmall} pointer-events-none min-h-11 opacity-50 sm:min-h-9`}
                    aria-hidden="true"
                  >
                    <IconArrowLeft className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Previous</span>
                  </span>
                )}
                {paginationItems(safePage, totalPages).map((item) =>
                  typeof item === "number" ? (
                    <Link
                      key={item}
                      href={savedHref(query, { page: item })}
                      aria-current={item === safePage ? "page" : undefined}
                      aria-label={`Page ${item}`}
                      className={`${buttonBase} min-h-11 min-w-11 border px-3 text-[0.8125rem] sm:min-h-9 sm:min-w-9 ${
                        item === safePage
                          ? "border-accent bg-accent text-white"
                          : "border-line-strong bg-surface text-ink hover:border-accent hover:bg-accent-soft"
                      }`}
                    >
                      {item}
                    </Link>
                  ) : (
                    <span
                      key={item}
                      aria-hidden="true"
                      className="px-1 text-sm text-muted"
                    >
                      …
                    </span>
                  ),
                )}
                {safePage < totalPages ? (
                  <Link
                    href={savedHref(query, { page: safePage + 1 })}
                    className={`${buttonSmall} min-h-11 sm:min-h-9`}
                    aria-label="Next page"
                  >
                    <span className="hidden sm:inline">Next</span>
                    <IconArrowRight className="h-3.5 w-3.5" />
                  </Link>
                ) : (
                  <span
                    className={`${buttonSmall} pointer-events-none min-h-11 opacity-50 sm:min-h-9`}
                    aria-hidden="true"
                  >
                    <span className="hidden sm:inline">Next</span>
                    <IconArrowRight className="h-3.5 w-3.5" />
                  </span>
                )}
              </nav>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
