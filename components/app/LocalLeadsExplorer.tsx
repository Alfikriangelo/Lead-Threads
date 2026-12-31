"use client";

import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  LOCAL_LEAD_CONFIDENCE_LABELS,
  LOCAL_LEAD_SOURCE_LABELS,
  LOCAL_WEBSITE_FILTERS,
  LOCAL_WEBSITE_FILTER_LABELS,
  LOCAL_WEBSITE_STATUSES,
  LOCAL_WEBSITE_STATUS_LABELS,
  isLocalWebsiteFilter,
  type LocalBusinessLeadRecord,
  type LocalLeadConfidence,
  type LocalLeadViewport,
  type LocalWebsiteFilter,
  type LocalWebsiteStatus,
} from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import type { LocalLeadPageResult } from "@/lib/store/types";
import {
  IconAlert,
  IconArrowLeft,
  IconArrowRight,
  IconCheck,
  IconExternal,
  IconMap,
  IconPhone,
  IconSearch,
  IconTrash,
} from "./icons";
import DataTable from "./DataTable";
import LocalLeadsMap from "./LocalLeadsMap";
import {
  alertErrorClass,
  alertSuccessClass,
  alertWarningClass,
  badgeBase,
  buttonBase,
  buttonPrimary,
  buttonSmall,
  cardClass,
  cardPad,
  emptyStateClass,
  hintClass,
  inputClass,
  labelClass,
  sectionTitleClass,
  selectClass,
  tableCellClass,
  tableHeadCellClass,
  tableHeadClass,
  tableRowClass,
} from "./ui";

type LocalLeadSearchResponse = {
  leads: LocalBusinessLeadRecord[];
  matchedPlaceIds: string[];
  stats: {
    fetchedCount: number;
    matchedCount: number;
    skipped?: boolean;
    skipReason?: "already_fetched";
    savedInAreaCount?: number;
  };
};

const LOCAL_SEARCH_PREFS_KEY = "threads-local-leads:last-search:v1";
const CURRENT_RESULTS_LIMIT = 10;

type CurrentFilterState = {
  page: number;
  status?: LocalWebsiteStatus;
  contact?: "contacted" | "uncontacted";
  q: string;
};

const INITIAL_RESULT_FILTERS: CurrentFilterState = {
  page: 1,
  q: "",
};

type ContactFilter = "all" | "contacted" | "uncontacted";

const CONTACT_FILTERS: { value: ContactFilter; label: string }[] = [
  { value: "all", label: "All contacts" },
  { value: "contacted", label: "Contacted" },
  { value: "uncontacted", label: "Not contacted" },
];

type PaginationItem = number | "ellipsis-start" | "ellipsis-end";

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

type StoredLocalSearchPrefs = {
  query?: string;
  websiteFilter?: LocalWebsiteFilter;
  requirePhone?: boolean;
};

function readStoredLocalSearchPrefs(): StoredLocalSearchPrefs | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(LOCAL_SEARCH_PREFS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const record = parsed as Record<string, unknown>;
    return {
      query: typeof record.query === "string" ? record.query : undefined,
      websiteFilter: isLocalWebsiteFilter(record.websiteFilter)
        ? record.websiteFilter
        : undefined,
      requirePhone:
        typeof record.requirePhone === "boolean"
          ? record.requirePhone
          : undefined,
    };
  } catch {
    return null;
  }
}

function writeStoredLocalSearchPrefs(prefs: {
  query: string;
  websiteFilter: LocalWebsiteFilter;
  requirePhone: boolean;
}) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(LOCAL_SEARCH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be unavailable in private mode; map panning still works.
  }
}

type AreaStatusTone = "loading" | "info" | "success" | "error";

type AreaStatus = {
  tone: AreaStatusTone;
  message: string;
};

type LocalLeadsExplorerProps = {
  configured: boolean;
};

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

function ConfidenceBadge({ confidence }: { confidence: LocalLeadConfidence }) {
  return (
    <span
      className={`${badgeBase} border-line bg-surface text-muted`}
      title="Based on how many public details Google returned for this business."
    >
      {LOCAL_LEAD_CONFIDENCE_LABELS[confidence]}
    </span>
  );
}

function buildResultsUrl(
  placeIds: string[],
  filters: CurrentFilterState,
): string {
  const params = new URLSearchParams();
  params.set("placeIds", placeIds.join(","));
  params.set("page", String(filters.page));
  params.set("limit", String(CURRENT_RESULTS_LIMIT));
  if (filters.status) params.set("status", filters.status);
  if (filters.contact) params.set("contact", filters.contact);
  const query = filters.q.trim();
  if (query) params.set("q", query);
  return `/api/local-leads/results?${params.toString()}`;
}

export default function LocalLeadsExplorer({
  configured,
}: LocalLeadsExplorerProps) {
  const initialActiveQuery = "";

  const [mapLeads, setMapLeads] = useState<LocalBusinessLeadRecord[]>([]);
  const [matchedPlaceIds, setMatchedPlaceIds] = useState<string[] | null>(null);
  const [pageResult, setPageResult] = useState<LocalLeadPageResult | null>(
    null,
  );
  const [resultsPending, setResultsPending] = useState(false);
  const [resultsError, setResultsError] = useState<string | null>(null);
  const [resultFilters, setResultFilters] =
    useState<CurrentFilterState>(INITIAL_RESULT_FILTERS);
  const [reloadToken, setReloadToken] = useState(0);
  const [query, setQuery] = useState(initialActiveQuery);
  const [location, setLocation] = useState("");
  const [websiteFilter, setWebsiteFilter] =
    useState<LocalWebsiteFilter>("no_real_website");
  const [requirePhone, setRequirePhone] = useState(false);
  const [pending, setPending] = useState(false);
  const [areaPending, setAreaPending] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [contactPendingId, setContactPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeQuery, setActiveQuery] = useState(initialActiveQuery);
  const [focusKey, setFocusKey] = useState(0);
  const [areaStatus, setAreaStatus] = useState<AreaStatus | null>(null);
  const listSectionRef = useRef<HTMLElement | null>(null);

  const pendingRef = useRef(false);
  const areaPendingRef = useRef(false);
  const activeQueryRef = useRef(initialActiveQuery);
  const queryRef = useRef("");
  const configuredRef = useRef(configured);
  const websiteFilterRef = useRef(websiteFilter);
  const requirePhoneRef = useRef(requirePhone);
  const areaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queuedBoundsRef = useRef<LocalLeadViewport | null>(null);
  const aliveRef = useRef(true);
  const resultRequestSeqRef = useRef(0);

  useEffect(() => {
    const stored = readStoredLocalSearchPrefs();
    if (!stored) return;
    // Defer to a task so hydration paints the server defaults first.
    const timer = window.setTimeout(() => {
      const storedQuery = stored.query?.trim() ?? "";
      if (storedQuery.length >= 2) {
        activeQueryRef.current = storedQuery;
        setActiveQuery(storedQuery);
        setQuery(storedQuery);
      }
      if (stored.websiteFilter) setWebsiteFilter(stored.websiteFilter);
      if (typeof stored.requirePhone === "boolean") {
        setRequirePhone(stored.requirePhone);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    queryRef.current = query;
  }, [query]);

  useEffect(() => {
    configuredRef.current = configured;
  }, [configured]);

  useEffect(() => {
    websiteFilterRef.current = websiteFilter;
  }, [websiteFilter]);

  useEffect(() => {
    requirePhoneRef.current = requirePhone;
  }, [requirePhone]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (areaTimerRef.current) {
        clearTimeout(areaTimerRef.current);
        areaTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!matchedPlaceIds) return;
    const requestSeq = ++resultRequestSeqRef.current;
    const delay = resultFilters.q.trim() ? 250 : 0;
    const timer = setTimeout(() => {
      setResultsPending(true);
      setResultsError(null);
      void (async () => {
        const result = await apiRequest<LocalLeadPageResult>(
          buildResultsUrl(matchedPlaceIds, resultFilters),
        );
        if (!aliveRef.current || requestSeq !== resultRequestSeqRef.current) {
          return;
        }
        setResultsPending(false);
        if (!result.ok) {
          setResultsError(result.error.message);
          return;
        }
        const data = result.data;
        if (
          data.items.length === 0 &&
          data.total > 0 &&
          data.page > 1
        ) {
          const lastPage = Math.max(1, Math.ceil(data.total / data.limit));
          setResultFilters((current) => ({
            ...current,
            page: Math.min(current.page, lastPage),
          }));
          return;
        }
        setPageResult(data);
      })();
    }, delay);
    return () => clearTimeout(timer);
  }, [matchedPlaceIds, resultFilters, reloadToken]);

  function clearAreaTimer() {
    if (areaTimerRef.current) {
      clearTimeout(areaTimerRef.current);
      areaTimerRef.current = null;
    }
  }

  function scheduleAreaFetch(bounds: LocalLeadViewport, delay: number) {
    queuedBoundsRef.current = bounds;
    clearAreaTimer();
    areaTimerRef.current = setTimeout(() => {
      areaTimerRef.current = null;
      void runAreaFetch();
    }, delay);
  }

  async function runAreaFetch() {
    if (areaPendingRef.current) return;
    const bounds = queuedBoundsRef.current;
    const queryText = (activeQueryRef.current || queryRef.current).trim();
    if (
      !bounds ||
      queryText.length < 2 ||
      !configuredRef.current ||
      pendingRef.current
    ) {
      return;
    }

    queuedBoundsRef.current = null;
    areaPendingRef.current = true;
    setAreaPending(true);
    setAreaStatus({
      tone: "loading",
      message: "Loading businesses around this map view...",
    });

    const result = await apiRequest<LocalLeadSearchResponse>(
      "/api/local-leads/search",
      {
        method: "POST",
        json: {
          query: queryText,
          websiteFilter: websiteFilterRef.current,
          requirePhone: requirePhoneRef.current,
          bounds,
        },
      },
    );

    if (!aliveRef.current) return;
    areaPendingRef.current = false;
    setAreaPending(false);

    if (!result.ok) {
      setAreaStatus({ tone: "error", message: result.error.message });
    } else {
      activeQueryRef.current = queryText;
      setActiveQuery(queryText);
      writeStoredLocalSearchPrefs({
        query: queryText,
        websiteFilter: websiteFilterRef.current,
        requirePhone: requirePhoneRef.current,
      });
      const {
        leads: nextLeads,
        matchedPlaceIds: nextMatched,
        stats,
      } = result.data;
      setMapLeads((current) => {
        const byId = new Map(current.map((lead) => [lead.id, lead]));
        for (const lead of nextLeads) byId.set(lead.id, lead);
        return Array.from(byId.values());
      });
      setMatchedPlaceIds((current) =>
        Array.from(new Set([...(current ?? []), ...nextMatched])),
      );
      setSelectedId((current) =>
        current && nextLeads.some((lead) => lead.id === current)
          ? current
          : null,
      );
      if (stats.skipped) {
        const count = stats.savedInAreaCount ?? 0;
        setAreaStatus({
          tone: "info",
          message:
            count > 0
              ? `This map view was already fetched earlier (${count} matching ${
                  count === 1 ? "result" : "results"
                } in this area), so Google Maps was not called again.`
              : "This map view was already fetched earlier and had no matching results, so Google Maps was not called again.",
        });
      } else {
        setAreaStatus({
          tone: "success",
          message: `Fetched ${stats.fetchedCount} places around this map view. ${stats.matchedCount} matched your filters and were added to this search.`,
        });
      }
    }

    if (aliveRef.current && queuedBoundsRef.current) {
      scheduleAreaFetch(queuedBoundsRef.current, 250);
    }
  }

  function onMapAreaChange(bounds: LocalLeadViewport) {
    const queryText = (activeQueryRef.current || queryRef.current).trim();
    if (
      !configuredRef.current ||
      pendingRef.current ||
      queryText.length < 2
    ) {
      return;
    }
    scheduleAreaFetch(bounds, 550);
  }

  async function onSearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || areaPending || !configured) return;
    clearAreaTimer();
    queuedBoundsRef.current = null;
    setNotice(null);
    setAreaStatus(null);
    const trimmedQuery = query.trim();
    if (trimmedQuery.length < 2) {
      setError("Enter a business category or keyword (at least 2 characters).");
      return;
    }
    setError(null);
    pendingRef.current = true;
    setPending(true);
    const result = await apiRequest<LocalLeadSearchResponse>(
      "/api/local-leads/search",
      {
        method: "POST",
        json: {
          query: trimmedQuery,
          location: location.trim(),
          websiteFilter,
          requirePhone,
        },
      },
    );
    pendingRef.current = false;
    setPending(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    const {
      leads: nextLeads,
      matchedPlaceIds: nextMatched,
      stats,
    } = result.data;
    setMapLeads(nextLeads);
    setResultFilters(INITIAL_RESULT_FILTERS);
    setMatchedPlaceIds(Array.from(new Set(nextMatched)));
    setSelectedId(null);
    activeQueryRef.current = trimmedQuery;
    setActiveQuery(trimmedQuery);
    writeStoredLocalSearchPrefs({
      query: trimmedQuery,
      websiteFilter,
      requirePhone,
    });
    setFocusKey((value) => value + 1);
    const firstMatched = nextMatched[0]
      ? nextLeads.find((lead) => lead.placeId === nextMatched[0])
      : undefined;
    if (firstMatched) setSelectedId(firstMatched.id);
    setNotice(
      `Fetched ${stats.fetchedCount} places from Google Maps. ${stats.matchedCount} matched your filters and are shown in this search. Saved local leads are available on the Saved Local Leads page.`,
    );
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
    setMapLeads((current) =>
      current.map((item) => (item.id === updated.id ? updated : item)),
    );
    setReloadToken((value) => value + 1);
    setNotice(
      nextContacted
        ? `${updated.name} marked as contacted. It now appears in the Local business leads group on the Leads page.`
        : `${updated.name} marked as not contacted and removed from the Leads local group.`,
    );
  }

  async function onDelete(lead: LocalBusinessLeadRecord) {
    if (deletingId || areaPending) return;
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
    const nextMapLeads = mapLeads.filter((item) => item.id !== lead.id);
    setMapLeads(nextMapLeads);
    setMatchedPlaceIds((current) =>
      (current ?? []).filter((placeId) => placeId !== lead.placeId),
    );
    if (selectedId === lead.id) {
      setSelectedId(nextMapLeads[0]?.id ?? null);
    }
    setNotice(`Removed ${lead.name} from saved local leads.`);
  }

  const statusCounts = pageResult?.statusCounts ?? {
    all: 0,
    NO_WEBSITE: 0,
    SOCIAL_ONLY: 0,
    HAS_WEBSITE: 0,
  };
  const contactCounts = pageResult?.contactCounts ?? {
    all: 0,
    contacted: 0,
    uncontacted: 0,
  };
  const total = pageResult?.total ?? 0;
  const scopeTotal = pageResult?.scopeTotal ?? 0;
  const resultItems = pageResult?.items ?? [];
  const limit = pageResult?.limit ?? CURRENT_RESULTS_LIMIT;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(resultFilters.page, totalPages);
  const pageStart = total === 0 ? 0 : (safePage - 1) * limit;
  const hasListFilters =
    Boolean(resultFilters.status) ||
    Boolean(resultFilters.contact) ||
    resultFilters.q.trim().length > 0;
  const hasActiveSearch = matchedPlaceIds !== null;

  function updateFilters(patch: Partial<CurrentFilterState>) {
    setResultFilters((current) => ({ ...current, ...patch }));
  }

  function goToPage(page: number) {
    const nextPage = Math.min(Math.max(1, page), totalPages);
    updateFilters({ page: nextPage });
    listSectionRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "start",
    });
  }

  function clearListFilters() {
    setResultFilters({ ...INITIAL_RESULT_FILTERS });
  }

  const iconActionClass =
    "inline-flex h-10 w-10 items-center justify-center rounded-full border border-line-strong bg-surface text-body transition-colors hover:border-accent hover:bg-accent-soft hover:text-ink disabled:cursor-not-allowed disabled:opacity-60";

  function renderResultActions(
    lead: LocalBusinessLeadRecord,
    dense = false,
  ) {
    const phoneHref = lead.phone
      ? `tel:${lead.phone.replace(/[^\d+]/g, "")}`
      : null;
    if (dense) {
      return (
        <div className="flex flex-col gap-1.5">
          <button
            type="button"
            onClick={() => void onToggleContacted(lead)}
            disabled={contactPendingId === lead.id || deletingId === lead.id}
            aria-pressed={lead.contacted}
            className={`${buttonSmall} h-10 w-full px-2 text-[11px] ${
              lead.contacted
                ? "border-positive bg-positive-soft text-positive hover:border-positive hover:bg-positive-soft"
                : ""
            }`}
          >
            <IconCheck className="h-3.5 w-3.5" />
            {contactPendingId === lead.id
              ? "Saving..."
              : lead.contacted
                ? "Contacted"
                : "Not contacted"}
          </button>
          <div className="flex items-center gap-1.5">
            {lead.googleMapsUrl ? (
              <a
                href={lead.googleMapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={iconActionClass}
                aria-label={`Open ${lead.name} in Google Maps`}
                title="Open in Google Maps"
              >
                <IconMap className="h-4 w-4" />
              </a>
            ) : null}
            {phoneHref ? (
              <a
                href={phoneHref}
                className={iconActionClass}
                aria-label={`Call ${lead.name}`}
                title={lead.phone ?? "Call"}
              >
                <IconPhone className="h-4 w-4" />
              </a>
            ) : null}
            <button
              type="button"
              onClick={() => void onDelete(lead)}
              disabled={deletingId === lead.id}
              className={`${iconActionClass} text-danger hover:border-danger hover:bg-danger-soft hover:text-danger`}
              aria-label={`Remove ${lead.name} from saved local leads`}
              title="Remove from saved local leads"
            >
              <IconTrash className="h-4 w-4" />
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="grid grid-cols-2 gap-2">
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
          disabled={contactPendingId === lead.id || deletingId === lead.id}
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
    );
  }

  return (
    <>
      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="local-search-title"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="local-search-title" className={sectionTitleClass}>
              Find local businesses
            </h2>
            <p className="mt-1.5 max-w-2xl text-[0.8125rem] leading-relaxed text-body">
              Search Google Maps for a business category and area, then keep
              places that do not have a real website yet. Matching results are
              saved automatically and this page only shows results from your
              current search. Open Saved Local Leads to browse every lead you
              saved earlier.
            </p>
          </div>
          <span
            className={`${badgeBase} ${
              configured
                ? "border-[#bfe3d2] bg-positive-soft text-positive"
                : "border-[#f0d49b] bg-warning-soft text-warning"
            }`}
          >
            {configured ? (
              <IconCheck className="h-3.5 w-3.5" />
            ) : (
              <IconAlert className="h-3.5 w-3.5" />
            )}
            {configured ? "Google Places connected" : "Setup needed"}
          </span>
        </div>

        {!configured ? (
          <div className={`${alertWarningClass} mt-4`} role="alert">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Add <code className="font-mono">GOOGLE_MAPS_API</code> on the
              server with Places API (New) and billing enabled to search Google
              Maps. You can still browse saved local leads on the Saved Local
              Leads page.
            </span>
          </div>
        ) : null}

        <form onSubmit={onSearch} className="mt-4 space-y-4">
          <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div className="min-w-0">
              <label htmlFor="local-query" className={labelClass}>
                Business category or keyword
              </label>
              <input
                id="local-query"
                name="query"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="coffee shop, salon, dental clinic..."
                maxLength={120}
                autoComplete="off"
                required
                disabled={!configured || pending}
                className={inputClass}
              />
            </div>
            <div className="min-w-0">
              <label htmlFor="local-location" className={labelClass}>
                City or area (optional)
              </label>
              <input
                id="local-location"
                name="location"
                type="text"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                placeholder="Bandung, Jakarta Selatan..."
                maxLength={120}
                autoComplete="off"
                disabled={!configured || pending}
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-end">
            <div className="min-w-0">
              <label htmlFor="local-website-filter" className={labelClass}>
                Website status
              </label>
              <select
                id="local-website-filter"
                name="websiteFilter"
                value={websiteFilter}
                onChange={(event) => {
                  const nextFilter = event.target.value as LocalWebsiteFilter;
                  setWebsiteFilter(nextFilter);
                  const queryText = (
                    activeQueryRef.current || queryRef.current
                  ).trim();
                  if (queryText.length >= 2) {
                    writeStoredLocalSearchPrefs({
                      query: queryText,
                      websiteFilter: nextFilter,
                      requirePhone: requirePhoneRef.current,
                    });
                  }
                }}
                disabled={!configured || pending}
                className={selectClass}
              >
                {LOCAL_WEBSITE_FILTERS.map((filter) => (
                  <option key={filter} value={filter}>
                    {LOCAL_WEBSITE_FILTER_LABELS[filter]}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex min-w-0 flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
              <label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 rounded-control border border-line-strong bg-surface px-3.5 text-sm text-body">
                <input
                  type="checkbox"
                  checked={requirePhone}
                  onChange={(event) => {
                    const nextRequirePhone = event.target.checked;
                    setRequirePhone(nextRequirePhone);
                    const queryText = (
                      activeQueryRef.current || queryRef.current
                    ).trim();
                    if (queryText.length >= 2) {
                      writeStoredLocalSearchPrefs({
                        query: queryText,
                        websiteFilter: websiteFilterRef.current,
                        requirePhone: nextRequirePhone,
                      });
                    }
                  }}
                  disabled={!configured || pending}
                  className="h-4 w-4 shrink-0 rounded border-line-strong accent-[#4a3bd0]"
                />
                Require a public phone number
              </label>
              <button
                type="submit"
                className={`${buttonPrimary} w-full justify-center sm:w-auto`}
                disabled={!configured || pending}
              >
                <IconSearch className="h-4 w-4" />
                {pending ? "Searching Google Maps..." : "Search Google Maps"}
              </button>
            </div>
          </div>
          <p className={hintClass}>
            One Google Places Text Search request is made per search and returns
            up to 20 places. After searching, you can pan the map to fetch
            businesses around that area; previously fetched areas are skipped.
            Website filtering happens after Google responds, so a search can
            return fewer matches than places fetched.
          </p>
        </form>
      </section>

      <div className="mt-6 space-y-6">
        <section className="min-w-0" aria-labelledby="local-map-title">
          <div className={`${cardClass} ${cardPad}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="local-map-title" className={sectionTitleClass}>
                Map
              </h2>
              <span className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.12em] text-muted">
                {mapLeads.length} {mapLeads.length === 1 ? "result" : "results"}
              </span>
            </div>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Click a marker or a result row to focus it on the map. After a
              search, pan or zoom the map to fetch more businesses for that
              search. Markers are colored by website status.
            </p>
            {activeQuery ? (
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Map panning searches for{" "}
                <span className="font-medium text-ink">
                  &ldquo;{activeQuery}&rdquo;
                </span>
                . Revisiting a map area already fetched with these filters is
                skipped.
              </p>
            ) : null}
            <div className="mt-4">
              <LocalLeadsMap
                leads={mapLeads}
                selectedId={selectedId}
                focusKey={focusKey}
                onSelect={setSelectedId}
                onAreaChange={onMapAreaChange}
              />
            </div>
            {areaStatus ? (
              <div
                className={`mt-3 ${
                  areaStatus.tone === "error"
                    ? alertErrorClass
                    : areaStatus.tone === "success"
                      ? alertSuccessClass
                      : alertWarningClass
                }`}
                role={areaStatus.tone === "error" ? "alert" : "status"}
              >
                {areaStatus.tone === "success" ? (
                  <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
                ) : (
                  <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
                )}
                <span>{areaStatus.message}</span>
              </div>
            ) : null}
            <ul className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
              <li className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#4a3bd0]" />
                No website
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#8a5209]" />
                Social media only
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#5d6379]" />
                Has website
              </li>
            </ul>
          </div>
        </section>

        <section
          ref={listSectionRef}
          className="min-w-0 scroll-mt-6"
          aria-labelledby="local-search-results-title"
        >
          <div className={`${cardClass} ${cardPad}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="local-search-results-title" className={sectionTitleClass}>
                Search results
              </h2>
              <span className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.12em] text-muted">
                {scopeTotal} {scopeTotal === 1 ? "result" : "results"}
              </span>
            </div>

            {hasActiveSearch && scopeTotal > 0 ? (
              <div className="mt-4 space-y-3 rounded-card border border-line bg-paper/60 p-3 sm:p-4">
                <div
                  className="flex flex-wrap items-center gap-2"
                  role="group"
                  aria-label="Filter search results by website status"
                >
                  {(
                    ["all", ...LOCAL_WEBSITE_STATUSES] as Array<
                      "all" | LocalWebsiteStatus
                    >
                  ).map((value) => {
                    const active = (resultFilters.status ?? "all") === value;
                    const label =
                      value === "all"
                        ? "All"
                        : LOCAL_WEBSITE_STATUS_LABELS[value];
                    return (
                      <button
                        key={value}
                        type="button"
                        onClick={() =>
                          updateFilters({
                            page: 1,
                            status: value === "all" ? undefined : value,
                          })
                        }
                        aria-pressed={active}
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
                      </button>
                    );
                  })}
                </div>
                <div
                  className="flex flex-wrap items-center gap-2"
                  role="group"
                  aria-label="Filter search results by contact status"
                >
                  {CONTACT_FILTERS.map((option) => {
                    const active =
                      (resultFilters.contact ?? "all") === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() =>
                          updateFilters({
                            page: 1,
                            contact:
                              option.value === "all"
                                ? undefined
                                : option.value,
                          })
                        }
                        aria-pressed={active}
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
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="current-results-filter" className="sr-only">
                    Filter search results by name, category, address, or phone
                  </label>
                  <input
                    id="current-results-filter"
                    type="search"
                    value={resultFilters.q}
                    onChange={(event) =>
                      updateFilters({ q: event.target.value, page: 1 })
                    }
                    placeholder="Filter by name, category, address, or phone..."
                    autoComplete="off"
                    maxLength={100}
                    className={`${inputClass} min-w-0 flex-1 basis-full sm:basis-56`}
                  />
                  {hasListFilters ? (
                    <button
                      type="button"
                      onClick={clearListFilters}
                      className={`${buttonSmall} min-h-11 px-4 text-xs sm:min-h-9`}
                    >
                      Clear filters
                    </button>
                  ) : null}
                  <span className="w-full text-xs text-muted sm:ml-auto sm:w-auto">
                    {total} of {scopeTotal} shown
                    {resultsPending ? " · updating..." : ""}
                  </span>
                </div>
              </div>
            ) : null}

            {error || resultsError ? (
              <div className={`${alertErrorClass} mt-3`} role="alert">
                <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error ?? resultsError}</span>
              </div>
            ) : null}
            {notice ? (
              <div className={`${alertSuccessClass} mt-3`} role="status">
                <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{notice}</span>
              </div>
            ) : null}

            {!hasActiveSearch ? (
              <div className={`${emptyStateClass} mt-4`}>
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
                  <IconMap className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="font-display text-lg font-medium tracking-[-0.02em] text-ink">
                    No search results yet
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-body">
                    Run a category and location search above. Only the results
                    from your current search appear here and on the map.
                    Previously saved leads are on the Saved Local Leads page.
                  </p>
                </div>
              </div>
            ) : pageResult === null && resultsPending ? (
              <p className="mt-4 rounded-card border border-dashed border-line-strong bg-paper/50 p-6 text-center text-sm text-muted" role="status">
                Loading results...
              </p>
            ) : scopeTotal === 0 ? (
              <div className={`${emptyStateClass} mt-4`}>
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
                  <IconMap className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="font-display text-lg font-medium tracking-[-0.02em] text-ink">
                    No matching businesses in this search
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-body">
                    No places matched your filters. Try a different category,
                    location, or website status.
                  </p>
                </div>
              </div>
            ) : total === 0 ? (
              <div className={`${emptyStateClass} mt-4`}>
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
                  <IconSearch className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="font-display text-lg font-medium tracking-[-0.02em] text-ink">
                    No search results match this filter
                  </h3>
                  <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-body">
                    Try a different keyword or clear the filters to see all{" "}
                    {scopeTotal} current{" "}
                    {scopeTotal === 1 ? "result" : "results"}.
                  </p>
                  <button
                    type="button"
                    onClick={clearListFilters}
                    className={`${buttonSmall} mt-3 min-h-11 px-4`}
                  >
                    Clear filters
                  </button>
                </div>
              </div>
            ) : (
              <>
                <ul
                  className="mt-4 grid gap-3 xl:hidden"
                  aria-label="Current search results"
                  aria-busy={resultsPending}
                >
                  {resultItems.map((lead) => {
                    const selected = lead.id === selectedId;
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
                        className={`min-w-0 rounded-card border p-3.5 shadow-card sm:p-4 ${
                          selected
                            ? "border-accent bg-accent-soft/40"
                            : "border-line bg-surface"
                        }`}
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
                            <button
                              type="button"
                              onClick={() => setSelectedId(lead.id)}
                              aria-pressed={selected}
                              aria-label={`Show ${lead.name} on the map`}
                              className="break-words text-left text-sm font-semibold leading-snug text-ink hover:text-accent"
                            >
                              {lead.name}
                            </button>
                            <p className="mt-0.5 break-words text-xs text-muted">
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
                              <span>Updated {formatDateTime(lead.updatedAt)}</span>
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
                          <ConfidenceBadge confidence={lead.confidence} />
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

                        <div className="mt-3.5">
                          {renderResultActions(lead)}
                        </div>
                      </li>
                    );
                  })}
                </ul>

                <DataTable
                  label="Current search results table"
                  busy={resultsPending}
                >
                  <colgroup>
                    <col className="w-[25%]" />
                    <col className="w-[15%]" />
                    <col className="w-[18%]" />
                    <col className="w-[22%]" />
                    <col className="w-[20%]" />
                  </colgroup>
                  <thead className={tableHeadClass}>
                    <tr>
                      <th scope="col" className={tableHeadCellClass}>
                        Business
                      </th>
                      <th scope="col" className={tableHeadCellClass}>
                        Website
                      </th>
                      <th scope="col" className={tableHeadCellClass}>
                        Contact
                      </th>
                      <th scope="col" className={tableHeadCellClass}>
                        Location
                      </th>
                      <th scope="col" className={tableHeadCellClass}>
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                      {resultItems.map((lead) => {
                        const selected = lead.id === selectedId;
                        const hasCoordinates =
                          lead.latitude !== null && lead.longitude !== null;
                        const closed =
                          lead.businessStatus !== null &&
                          lead.businessStatus !== "OPERATIONAL";
                        const phoneHref = lead.phone
                          ? `tel:${lead.phone.replace(/[^\d+]/g, "")}`
                          : null;
                        return (
                          <tr
                            key={lead.id}
                            className={`${tableRowClass} ${
                              selected ? "bg-accent-soft/50" : "bg-surface"
                            }`}
                          >
                            <td className={tableCellClass}>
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
                                  <button
                                    type="button"
                                    onClick={() => setSelectedId(lead.id)}
                                    aria-pressed={selected}
                                    aria-label={`Show ${lead.name} on the map`}
                                    className="break-words text-left font-medium leading-snug text-ink hover:text-accent"
                                  >
                                    {lead.name}
                                  </button>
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
                            <td className={tableCellClass}>
                              <WebsiteStatusBadge status={lead.websiteStatus} />
                              {lead.websiteUrl ? (
                                <a
                                  href={lead.websiteUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="mt-1 block max-w-[190px] break-words text-xs text-accent underline-offset-2 hover:underline"
                                >
                                  {websiteHost(lead.websiteUrl)}
                                </a>
                              ) : (
                                <p className="mt-1 text-xs text-muted">
                                  None listed
                                </p>
                              )}
                            </td>
                            <td className={tableCellClass}>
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
                                  {lead.contacted
                                    ? "Contacted"
                                    : "Not contacted"}
                                </span>
                                <ConfidenceBadge confidence={lead.confidence} />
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
                              <p className="mt-2 break-words text-xs">
                                {lead.phone && phoneHref ? (
                                  <a
                                    href={phoneHref}
                                    className="text-accent underline-offset-2 hover:underline"
                                  >
                                    {lead.phone}
                                  </a>
                                ) : (
                                  <span className="text-muted">
                                    No public phone
                                  </span>
                                )}
                              </p>
                              <p className="mt-1 text-[0.6875rem] text-muted">
                                Source:{" "}
                                {LOCAL_LEAD_SOURCE_LABELS[lead.source]}
                              </p>
                            </td>
                            <td className={tableCellClass}>
                              {lead.address ? (
                                <p className="break-words text-xs leading-relaxed text-body">
                                  {lead.address}
                                </p>
                              ) : (
                                <p className="text-xs text-muted">
                                  No address
                                </p>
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
                            <td className={tableCellClass}>
                              {renderResultActions(lead, true)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                </DataTable>

                <div className="mt-4 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-xs text-muted">
                    Showing{" "}
                    <span className="font-medium text-ink">
                      {pageStart + 1}–
                      {Math.min(pageStart + limit, total)}
                    </span>{" "}
                    of <span className="font-medium text-ink">{total}</span>{" "}
                    {hasListFilters
                      ? `matching (${scopeTotal} current results)`
                      : total === 1
                        ? "current result"
                        : "current results"}
                  </p>
                  {totalPages > 1 ? (
                    <nav
                      className="flex flex-wrap items-center gap-1.5"
                      aria-label="Local search results pagination"
                    >
                      <button
                        type="button"
                        onClick={() => goToPage(safePage - 1)}
                        disabled={safePage <= 1}
                        className={`${buttonSmall} min-h-11 sm:min-h-9`}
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
                            onClick={() => goToPage(item)}
                            aria-current={
                              item === safePage ? "page" : undefined
                            }
                            aria-label={`Page ${item}`}
                            className={`${buttonBase} min-h-11 min-w-11 border px-3 text-[0.8125rem] sm:min-h-9 sm:min-w-9 ${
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
                        onClick={() => goToPage(safePage + 1)}
                        disabled={safePage >= totalPages}
                        className={`${buttonSmall} min-h-11 sm:min-h-9`}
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
          </div>
        </section>
      </div>
    </>
  );
}
