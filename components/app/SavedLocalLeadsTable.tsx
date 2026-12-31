"use client";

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

const STATUS_FILTERS: { value: SavedListFilter; label: string }[] = [
  { value: "all", label: "All" },
  ...LOCAL_WEBSITE_STATUSES.map((status) => ({
    value: status as SavedListFilter,
    label: LOCAL_WEBSITE_STATUS_LABELS[status],
  })),
];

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

export default function SavedLocalLeadsTable({
  initialLeads,
}: {
  initialLeads: LocalBusinessLeadRecord[];
}) {
  const [leads, setLeads] = useState(initialLeads);
  const [statusFilter, setStatusFilter] = useState<SavedListFilter>("all");
  const [contactFilter, setContactFilter] =
    useState<SavedContactFilter>("all");
  const [listQuery, setListQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [contactPendingId, setContactPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const statusCounts = leads.reduce<Record<SavedListFilter, number>>(
    (counts, lead) => {
      counts.all += 1;
      counts[lead.websiteStatus] += 1;
      return counts;
    },
    { all: 0, NO_WEBSITE: 0, SOCIAL_ONLY: 0, HAS_WEBSITE: 0 },
  );
  const contactCounts = leads.reduce<Record<SavedContactFilter, number>>(
    (counts, lead) => {
      counts.all += 1;
      counts[lead.contacted ? "contacted" : "uncontacted"] += 1;
      return counts;
    },
    { all: 0, contacted: 0, uncontacted: 0 },
  );

  const normalizedListQuery = listQuery.trim().toLowerCase();
  const filteredLeads = leads.filter((lead) => {
    if (statusFilter !== "all" && lead.websiteStatus !== statusFilter) {
      return false;
    }
    if (contactFilter === "contacted" && !lead.contacted) return false;
    if (contactFilter === "uncontacted" && lead.contacted) return false;
    if (!normalizedListQuery) return true;
    return [lead.name, lead.category ?? "", lead.address ?? "", lead.phone ?? ""]
      .join(" ")
      .toLowerCase()
      .includes(normalizedListQuery);
  });
  const totalPages = Math.max(1, Math.ceil(filteredLeads.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStart = (safePage - 1) * PAGE_SIZE;
  const pagedLeads = filteredLeads.slice(pageStart, pageStart + PAGE_SIZE);
  const hasFilters =
    statusFilter !== "all" ||
    contactFilter !== "all" ||
    normalizedListQuery.length > 0;

  function clearFilters() {
    setStatusFilter("all");
    setContactFilter("all");
    setListQuery("");
    setCurrentPage(1);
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
    setLeads((current) =>
      current.map((item) => (item.id === updated.id ? updated : item)),
    );
    setNotice(
      nextContacted
        ? `${updated.name} marked as contacted. It now appears in the Local business leads group on the Leads page.`
        : `${updated.name} marked as not contacted and removed from the Leads local group.`,
    );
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
    setLeads((current) => current.filter((item) => item.id !== lead.id));
    setNotice(`Removed ${lead.name} from saved local leads.`);
  }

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
          {leads.length} {leads.length === 1 ? "lead" : "leads"}
        </span>
      </div>
      <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
        These leads stay saved across searches. New Google Maps searches no
        longer replace this table with their current results.
      </p>

      {leads.length > 0 ? (
        <div className="mt-4 space-y-3 rounded-card border border-line bg-paper/60 p-3">
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Filter saved leads by website status"
          >
            {STATUS_FILTERS.map((option) => {
              const active = statusFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => {
                    setStatusFilter(option.value);
                    setCurrentPage(1);
                  }}
                  aria-pressed={active}
                  className={`${buttonBase} h-8 border px-3 text-xs ${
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
                    {statusCounts[option.value]}
                  </span>
                </button>
              );
            })}
          </div>
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Filter saved leads by contact status"
          >
            {CONTACT_FILTERS.map((option) => {
              const active = contactFilter === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => {
                    setContactFilter(option.value);
                    setCurrentPage(1);
                  }}
                  aria-pressed={active}
                  className={`${buttonBase} h-8 border px-3 text-xs ${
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
                </button>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="saved-table-filter" className="sr-only">
              Filter saved local leads by name, category, address, or phone
            </label>
            <input
              id="saved-table-filter"
              type="search"
              value={listQuery}
              onChange={(event) => {
                setListQuery(event.target.value);
                setCurrentPage(1);
              }}
              placeholder="Filter by name, category, address, or phone..."
              autoComplete="off"
              className={`${inputClass} min-w-0 flex-1 basis-full sm:basis-56 sm:max-w-md`}
            />
            {hasFilters ? (
              <button
                type="button"
                onClick={clearFilters}
                className={buttonSmall}
              >
                Clear filters
              </button>
            ) : null}
            <span className="w-full text-xs text-muted sm:ml-auto sm:w-auto">
              {filteredLeads.length} of {leads.length} shown
            </span>
          </div>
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

      {leads.length === 0 ? (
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
      ) : filteredLeads.length === 0 ? (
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
              {leads.length} saved {leads.length === 1 ? "lead" : "leads"}.
            </p>
            <button
              type="button"
              onClick={clearFilters}
              className={`${buttonSmall} mt-3`}
            >
              Clear filters
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="mt-4 overflow-x-auto rounded-card border border-line bg-surface">
            <table className="w-full min-w-[980px] border-collapse text-left text-sm">
              <thead className="bg-paper/70 text-[0.6875rem] uppercase tracking-[0.1em] text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Business
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Website
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Phone
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Location
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Status
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-semibold">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {pagedLeads.map((lead) => {
                  const hasCoordinates =
                    lead.latitude !== null && lead.longitude !== null;
                  const closed =
                    lead.businessStatus !== null &&
                    lead.businessStatus !== "OPERATIONAL";
                  const phoneHref = lead.phone
                    ? `tel:${lead.phone.replace(/[^\d+]/g, "")}`
                    : null;
                  return (
                    <tr key={lead.id} className="bg-surface">
                      <td className="px-3 py-3 align-top">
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
                            <p className="font-medium leading-snug text-ink">
                              {lead.name}
                            </p>
                            <p className="mt-0.5 text-xs text-muted">
                              {lead.category ??
                                "Uncategorized local business"}
                            </p>
                            <p className="mt-1 text-xs text-muted">
                              <span aria-hidden="true" className="text-warning">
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
                      <td className="px-3 py-3 align-top">
                        <WebsiteStatusBadge status={lead.websiteStatus} />
                        {lead.websiteUrl ? (
                          <a
                            href={lead.websiteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1 block max-w-[180px] break-all text-xs text-accent underline-offset-2 hover:underline"
                          >
                            {websiteHost(lead.websiteUrl)}
                          </a>
                        ) : (
                          <p className="mt-1 text-xs text-muted">
                            None listed
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top">
                        {lead.phone && phoneHref ? (
                          <a
                            href={phoneHref}
                            className="text-xs text-accent underline-offset-2 hover:underline"
                          >
                            {lead.phone}
                          </a>
                        ) : (
                          <span className="text-xs text-muted">
                            No public phone
                          </span>
                        )}
                      </td>
                      <td className="max-w-[240px] px-3 py-3 align-top">
                        {lead.address ? (
                          <p className="text-xs leading-relaxed text-body">
                            {lead.address}
                          </p>
                        ) : (
                          <p className="text-xs text-muted">No address</p>
                        )}
                        <p className="mt-1 text-[0.6875rem] text-muted">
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
                      <td className="px-3 py-3 align-top">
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
                        <p className="mt-1.5 text-[0.6875rem] text-muted">
                          Source: {LOCAL_LEAD_SOURCE_LABELS[lead.source]}
                        </p>
                        <p className="mt-0.5 text-[0.6875rem] text-muted">
                          Updated {formatDateTime(lead.updatedAt)}
                        </p>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex flex-wrap gap-1.5">
                          {lead.googleMapsUrl ? (
                            <a
                              href={lead.googleMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={`${buttonSmall} h-8 px-2.5 text-xs`}
                            >
                              Maps
                              <IconExternal className="h-3 w-3" />
                            </a>
                          ) : null}
                          {phoneHref ? (
                            <a
                              href={phoneHref}
                              className={`${buttonSmall} h-8 px-2.5 text-xs`}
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
                            className={`${buttonSmall} h-8 px-2.5 text-xs ${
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
                            className={`${buttonSmall} h-8 px-2.5 text-xs text-danger hover:border-danger hover:bg-danger-soft`}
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
                {Math.min(pageStart + PAGE_SIZE, filteredLeads.length)}
              </span>{" "}
              of{" "}
              <span className="font-medium text-ink">
                {filteredLeads.length}
              </span>{" "}
              {hasFilters
                ? `matching (${leads.length} total)`
                : filteredLeads.length === 1
                  ? "saved lead"
                  : "saved leads"}
            </p>
            {totalPages > 1 ? (
              <nav
                className="flex flex-wrap items-center gap-1.5"
                aria-label="Saved local leads pagination"
              >
                <button
                  type="button"
                  onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
                  disabled={safePage <= 1}
                  className={buttonSmall}
                  aria-label="Previous page"
                >
                  <IconArrowLeft className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Previous</span>
                </button>
                {paginationItems(safePage, totalPages).map((item) =>
                  typeof item === "number" ? (
                    <button
                      key={item}
                      type="button"
                      onClick={() => setCurrentPage(item)}
                      aria-current={item === safePage ? "page" : undefined}
                      aria-label={`Page ${item}`}
                      className={`${buttonBase} h-9 min-w-9 border px-3 text-[0.8125rem] ${
                        item === safePage
                          ? "border-accent bg-accent text-white"
                          : "border-line-strong bg-surface text-ink hover:border-accent hover:bg-accent-soft"
                      }`}
                    >
                      {item}
                    </button>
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
                <button
                  type="button"
                  onClick={() =>
                    setCurrentPage(Math.min(totalPages, safePage + 1))
                  }
                  disabled={safePage >= totalPages}
                  className={buttonSmall}
                  aria-label="Next page"
                >
                  <span className="hidden sm:inline">Next</span>
                  <IconArrowRight className="h-3.5 w-3.5" />
                </button>
              </nav>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
