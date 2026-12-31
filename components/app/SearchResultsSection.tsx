"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  POST_INTENT_LABELS,
  SEARCH_POST_LANGUAGE_LABELS,
  getThreadsCommunity,
  type AnalysisStatus,
  type LeadCategory,
  type SearchHistoryRecord,
  type SearchPlan,
  type SearchResultItem,
  type SearchStatus,
} from "@/lib/domain";
import type { ConnectorDiagnostic } from "@/lib/connectors/types";
import type { SearchResultPageResult } from "@/lib/store/types";
import {
  SearchStatusBadge,
  SourceBadge,
  TestDataBadge,
} from "./Badges";
import SearchResultCard from "./SearchResultCard";
import {
  IconAlert,
  IconArrowLeft,
  IconArrowRight,
  IconRefresh,
  IconSearch,
} from "./icons";
import {
  alertErrorClass,
  alertWarningClass,
  buttonSmall,
  cardClass,
  cardPad,
  emptyStateClass,
  hintClass,
  sectionTitleClass,
} from "./ui";

const filterChipBase =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-medium leading-none transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20 sm:min-h-9 sm:py-1.5";
const filterChipActive = "border-accent bg-accent-soft text-accent-dark";
const filterChipInactive =
  "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft";

type RetryResponse = {
  history: SearchHistoryRecord;
  eligible: number;
  queued: boolean;
  alreadyRunning: boolean;
};

type ProcessResponse = {
  history: SearchHistoryRecord;
  items: SearchResultItem[];
  processed: number;
  remaining: number;
  done: boolean;
};

type SearchResponse = {
  searchId: string;
  source: SearchHistoryRecord["dataSource"];
  status: SearchStatus;
  items: SearchResultItem[];
  resultPage: SearchResultPageResult;
  hasMore: boolean;
  nextCursor?: string | null;
  note: string | null;
  diagnostics?: ConnectorDiagnostic[];
  history: SearchHistoryRecord;
};

type SearchHistoryPageResponse = SearchResultPageResult & {
  history: SearchHistoryRecord;
};

export function itemAnalysisStatus(item: SearchResultItem): AnalysisStatus {
  return (
    item.analysisStatus ??
    (item.analysis ? "completed" : item.analysisError ? "failed" : "pending")
  );
}

function planCriteriaLines(plan: SearchPlan): string[] {
  const lines: string[] = [];
  if (plan.criteria.intents.length > 0) {
    lines.push(
      `Author intent: ${plan.criteria.intents
        .map((intent) => POST_INTENT_LABELS[intent].toLowerCase())
        .join(", ")}`,
    );
  }
  if (plan.criteria.includeKeywords.length > 0) {
    const visible = plan.criteria.includeKeywords.slice(0, 16);
    const remaining = plan.criteria.includeKeywords.length - visible.length;
    lines.push(
      `Must mention: ${visible.join(", ")}${
        remaining > 0 ? ` (+${remaining} more)` : ""
      }`,
    );
  }
  if (plan.criteria.excludeKeywords.length > 0) {
    lines.push(`Excluded: ${plan.criteria.excludeKeywords.join(", ")}`);
  }
  if (plan.criteria.relevantOnly) lines.push("Website buying leads only");
  return lines;
}

function isAnalysisActive(
  history: SearchHistoryRecord,
  items: SearchResultItem[],
): boolean {
  if (history.status === "queued" || history.status === "running") return true;
  return items.some((item) => {
    const status = itemAnalysisStatus(item);
    return status === "pending" || status === "running";
  });
}

function isRetryableHistory(status: SearchStatus): boolean {
  return (
    status === "queued" ||
    status === "running" ||
    status === "partial" ||
    status === "failed" ||
    status === "rate_limited"
  );
}

function isLegacyCapSkipped(item: SearchResultItem): boolean {
  return (
    itemAnalysisStatus(item) === "skipped" &&
    item.analysisErrorCode === "ANALYSIS_LIMIT"
  );
}

export default function SearchResultsSection({
  initialHistory,
  initialPage,
  hasMore: initialHasMore = false,
  nextCursor: initialNextCursor = null,
  note: initialNote = null,
  diagnostics: initialDiagnostics = [],
  analyze = true,
  aiAnalysisCap = 25,
  title = "Results",
  description = null,
  card = false,
}: {
  initialHistory: SearchHistoryRecord;
  initialPage: SearchResultPageResult;
  hasMore?: boolean;
  nextCursor?: string | null;
  note?: string | null;
  diagnostics?: ConnectorDiagnostic[];
  analyze?: boolean;
  aiAnalysisCap?: number;
  title?: string;
  description?: string | null;
  card?: boolean;
}) {
  const router = useRouter();
  const titleId = useId();
  const categoryFilterId = useId();
  const [history, setHistory] = useState(initialHistory);
  const [pageResult, setPageResult] = useState<SearchResultPageResult>(initialPage);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialNextCursor ?? initialHistory.parameters.nextCursor ?? null,
  );
  const [note, setNote] = useState<string | null>(initialNote);
  const [diagnostics, setDiagnostics] = useState<ConnectorDiagnostic[]>(
    initialDiagnostics,
  );
  const [selectedCategories, setSelectedCategories] = useState<LeadCategory[]>(
    [],
  );
  const [loadingResults, setLoadingResults] = useState(false);
  const [resultsError, setResultsError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [pollKey, setPollKey] = useState(0);

  const mountedRef = useRef(true);
  const pageRequestSeqRef = useRef(0);
  const viewStateRef = useRef<{
    page: number;
    categories: LeadCategory[];
  }>({ page: initialPage.page, categories: [] });
  const fetchPageRef = useRef<
    (
      page: number,
      categories: LeadCategory[],
      options?: { silent?: boolean },
    ) => Promise<void>
  >(async () => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pageLimit = initialPage.limit > 0 ? initialPage.limit : 10;

  useEffect(() => {
    viewStateRef.current = {
      page: pageResult.page,
      categories: selectedCategories,
    };
  }, [pageResult.page, selectedCategories]);

  const loadResultsPage = useCallback(async (
    page: number,
    categories: LeadCategory[],
    options: { silent?: boolean } = {},
  ) => {
    const requestSeq = ++pageRequestSeqRef.current;
    if (!options.silent) setLoadingResults(true);
    setResultsError(null);
    let targetPage = page;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const params = new URLSearchParams();
      params.set("page", String(targetPage));
      params.set("limit", String(pageLimit));
      if (categories.length > 0) params.set("categories", categories.join(","));
      const result = await apiRequest<SearchHistoryPageResponse>(
        `/api/search-history/${encodeURIComponent(history.id)}?${params.toString()}`,
      );
      if (!mountedRef.current || requestSeq !== pageRequestSeqRef.current) return;
      if (!result.ok) {
        if (!options.silent) setLoadingResults(false);
        setResultsError(result.error.message);
        return;
      }
      const data = result.data;
      const lastPage = Math.max(1, Math.ceil(data.total / data.limit));
      if (
        attempt === 0 &&
        data.items.length === 0 &&
        data.total > 0 &&
        data.page > lastPage
      ) {
        targetPage = lastPage;
        continue;
      }
      if (!options.silent) setLoadingResults(false);
      setHistory(data.history);
      setPageResult({
        items: data.items,
        page: data.page,
        limit: data.limit,
        total: data.total,
        unfilteredTotal: data.unfilteredTotal,
        hasMore: data.hasMore,
        categoryCounts: data.categoryCounts,
        metrics: data.metrics,
      });
      return;
    }
    if (!options.silent) setLoadingResults(false);
  }, [history.id, pageLimit]);

  useEffect(() => {
    fetchPageRef.current = loadResultsPage;
  }, [loadResultsPage]);

  const items = pageResult.items;
  const categoryCounts = pageResult.categoryCounts;
  const categoryFilterActive = selectedCategories.length > 0;
  const totalPages = Math.max(1, Math.ceil(pageResult.total / pageLimit));
  const safePage = Math.min(pageResult.page, totalPages);
  const pageStart =
    pageResult.total === 0 ? 0 : (safePage - 1) * pageLimit + 1;
  const pageEnd = Math.min(
    safePage * pageLimit,
    pageResult.total,
  );
  const legacySkippedCount = items.filter(isLegacyCapSkipped).length;
  const unfinishedCount =
    pageResult.metrics.failed +
    pageResult.metrics.pending +
    pageResult.metrics.running +
    legacySkippedCount;
  const active =
    history.status === "queued" ||
    history.status === "running" ||
    pageResult.metrics.pending > 0 ||
    pageResult.metrics.running > 0;
  const retryable =
    isRetryableHistory(history.status) ||
    pageResult.metrics.failed > 0 ||
    pageResult.metrics.pending > 0 ||
    pageResult.metrics.running > 0 ||
    legacySkippedCount > 0;

  function toggleCategory(category: LeadCategory) {
    const next = selectedCategories.includes(category)
      ? selectedCategories.filter((item) => item !== category)
      : [...selectedCategories, category];
    setSelectedCategories(next);
    void loadResultsPage(1, next);
  }

  function clearCategories() {
    setSelectedCategories([]);
    void loadResultsPage(1, []);
  }

  function goToPage(page: number) {
    const nextPage = Math.min(Math.max(1, page), totalPages);
    if (nextPage === pageResult.page) return;
    void loadResultsPage(nextPage, selectedCategories);
  }

  useEffect(() => {
    if (!active) return;
    const MAX_AUTO_POLL_FAILURES = 5;
    let cancelled = false;
    let failures = 0;
    let idleRounds = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    let controller: AbortController | null = null;

    const clearScheduled = () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const isHidden = () => document.visibilityState === "hidden";

    const schedule = (delay: number) => {
      clearScheduled();
      // Only drain the search currently visible on screen. Abandoned
      // searches are finished by the backend queue worker, so a hidden tab
      // must not keep making background requests.
      if (cancelled || isHidden()) return;
      timer = setTimeout(() => {
        void tick();
      }, delay);
    };

    // Each call processes one bounded batch on the server (claimed with a DB
    // lease) and returns the latest state, then the next call resumes. There is
    // no server-side after() work that can be killed mid-analysis.
    async function tick() {
      if (cancelled || inFlight || isHidden()) return;
      inFlight = true;
      const activeController = new AbortController();
      controller = activeController;
      const result = await apiRequest<ProcessResponse>(
        `/api/search-history/${encodeURIComponent(history.id)}/process`,
        { method: "POST", signal: activeController.signal },
      );
      const aborted = activeController.signal.aborted;
      if (controller === activeController) controller = null;
      inFlight = false;
      if (cancelled || aborted) return;
      if (!result.ok) {
        failures += 1;
        setRetryError(result.error.message);
        if (failures >= MAX_AUTO_POLL_FAILURES) return;
        schedule(Math.min(60_000, 2_000 * 2 ** Math.min(failures - 1, 5)));
        return;
      }
      failures = 0;
      setRetryError(null);
      setHistory(result.data.history);
      await fetchPageRef.current(
        viewStateRef.current.page,
        viewStateRef.current.categories,
        { silent: true },
      );
      if (cancelled) return;
      if (
        result.data.done ||
        !isAnalysisActive(result.data.history, result.data.items)
      ) {
        router.refresh();
        return;
      }
      // Continue immediately after real progress. If another invocation holds
      // the current item leases, back off progressively instead of hammering
      // the endpoint.
      if (result.data.processed > 0) {
        idleRounds = 0;
        schedule(250);
      } else {
        idleRounds += 1;
        schedule(Math.min(10_000, 1_500 * 2 ** Math.min(idleRounds, 3)));
      }
    }

    function onVisibilityChange() {
      if (isHidden()) {
        clearScheduled();
        controller?.abort();
        return;
      }
      failures = 0;
      clearScheduled();
      void tick();
    }

    document.addEventListener("visibilitychange", onVisibilityChange);
    if (!isHidden()) schedule(400);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      clearScheduled();
      controller?.abort();
    };
  }, [active, history.id, pollKey, router]);

  async function retryAnalyses() {
    if (retrying) return;
    setRetrying(true);
    setRetryError(null);
    setRetryNotice(null);
    const result = await apiRequest<RetryResponse>(
      `/api/search-history/${encodeURIComponent(history.id)}/analyze`,
      { method: "POST" },
    );
    setRetrying(false);
    if (!result.ok) {
      setRetryError(result.error.message);
      return;
    }
    setHistory(result.data.history);
    if (result.data.alreadyRunning) {
      setRetryNotice("AI analysis is already running. This page updates automatically.");
      setPollKey((value) => value + 1);
      void loadResultsPage(viewStateRef.current.page, viewStateRef.current.categories, { silent: true });
      return;
    }
    if (result.data.eligible === 0) {
      setRetryNotice("No failed or pending analyses need a retry.");
      return;
    }
    setPollKey((value) => value + 1);
    void loadResultsPage(viewStateRef.current.page, viewStateRef.current.categories, { silent: true });
  }

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    const params = history.parameters;
    const payload: Record<string, unknown> = {
      source: history.dataSource,
      limit: params.limit ?? 20,
      analyze: params.analyze !== false,
      language: params.language ?? "all",
      cursor: nextCursor,
    };
    if (params.goal) payload.goal = params.goal;
    if (params.keywords && params.keywords.length > 0) {
      payload.keywords = params.keywords;
    }
    if (
      params.communityIds &&
      params.communityIds.length > 0 &&
      (history.dataSource === "ckelepel_threads" ||
        history.dataSource === "threads_home_feed")
    ) {
      payload.communityIds = params.communityIds;
    }
    if (params.dateFrom) payload.dateFrom = params.dateFrom;
    if (params.dateTo) payload.dateTo = params.dateTo;
    if (params.category) payload.category = params.category;
    if (params.analysisStatus && params.analysisStatus !== "all") {
      payload.analysisStatus = params.analysisStatus;
    }
    const result = await apiRequest<SearchResponse>("/api/search", {
      method: "POST",
      json: payload,
    });
    setLoadingMore(false);
    if (!result.ok) {
      setLoadMoreError(result.error.message);
      return;
    }
    setHistory(result.data.history);
    setPageResult(result.data.resultPage);
    setSelectedCategories([]);
    setHasMore(Boolean(result.data.hasMore));
    setNextCursor(
      result.data.nextCursor ??
        result.data.history.parameters.nextCursor ??
        null,
    );
    setNote(result.data.note ?? null);
    setDiagnostics(result.data.diagnostics ?? []);
    setPollKey((value) => value + 1);
    router.refresh();
  }

  const limit = history.parameters.limit;

  return (
    <section
      aria-labelledby={titleId}
      className={card ? `${cardClass} ${cardPad}` : "space-y-4"}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={titleId} className={sectionTitleClass}>
              {title}
            </h2>
            <SearchStatusBadge status={history.status} />
            <SourceBadge source={history.dataSource} />
            {history.dataSource === "demo" ? <TestDataBadge /> : null}
          </div>
          <p className="mt-1 text-sm text-muted">
            {categoryFilterActive
              ? `${pageResult.total} of ${pageResult.unfilteredTotal}`
              : pageResult.unfilteredTotal}{" "}
            {pageResult.unfilteredTotal === 1 ? "post" : "posts"}
            {history.keyword ? (
              <>
                {" "}
                for &ldquo;{history.keyword}&rdquo;
              </>
            ) : null}
            {active ? " · AI analysis in progress..." : ""}
            {loadingResults ? " · Updating..." : ""}
          </p>
        </div>
        {analyze && retryable ? (
          <button
            type="button"
            className={`${buttonSmall} min-h-11 sm:min-h-9`}
            onClick={() => void retryAnalyses()}
            disabled={retrying}
          >
            <IconRefresh
              className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`}
            />
            {retrying
              ? "Retrying..."
              : unfinishedCount > 0
                ? `Retry failed (${unfinishedCount})`
                : "Retry failed"}
          </button>
        ) : null}
      </div>

      {description ? (
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          {description}
        </p>
      ) : null}

      {note || hasMore ? (
        <p className="mt-1 text-xs leading-relaxed text-muted">
          {note}
          {hasMore
            ? nextCursor
              ? `${note ? " " : ""}More matching posts are available. Use Load more to fetch the next page.`
              : `${note ? " " : ""}More matching posts are available than the ${limit ?? "requested"} requested. Increase the result limit to see more.`
            : ""}
        </p>
      ) : null}

      {history.errorMessage ? (
        <div
          className={`${
            history.status === "failed" ? alertErrorClass : alertWarningClass
          } mt-4`}
          role="alert"
        >
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="break-words">{history.errorMessage}</span>
        </div>
      ) : null}

      {retryError ? (
        <div className={`${alertErrorClass} mt-4`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="break-words">{retryError}</span>
        </div>
      ) : null}

      {resultsError ? (
        <div className={`${alertErrorClass} mt-4`} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="break-words">{resultsError}</span>
        </div>
      ) : null}

      {retryNotice ? (
        <p className={`${hintClass} mt-3`} role="status">
          {retryNotice}
        </p>
      ) : null}

      {history.parameters.plan || history.parameters.goal ? (
        <div className="mt-4 rounded-[14px] border border-line bg-paper/60 p-4">
          <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
            Search plan
          </p>
          {history.parameters.goal ? (
            <p className="mt-1.5 break-words text-sm leading-relaxed text-ink">
              Goal: &ldquo;{history.parameters.goal}&rdquo;
            </p>
          ) : null}
          {history.parameters.language &&
          history.parameters.language !== "all" ? (
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Post language:{" "}
              {SEARCH_POST_LANGUAGE_LABELS[history.parameters.language] ??
                history.parameters.language}
            </p>
          ) : null}
          {history.parameters.communityIds &&
          history.parameters.communityIds.length > 0 ? (
            <p className="mt-1 text-xs leading-relaxed text-muted">
              Threads Communities:{" "}
              {history.parameters.communityIds
                .map((id) => getThreadsCommunity(id)?.name ?? id)
                .join(", ")}
            </p>
          ) : null}
          {history.parameters.plan ? (
            <>
              <p className="mt-1.5 text-sm leading-relaxed text-body">
                {history.parameters.plan.summary}
              </p>
              <p className="mt-2 break-words text-xs leading-relaxed text-muted">
                <span className="font-medium text-body">Search phrases:</span>{" "}
                {history.parameters.plan.queries.join(" · ")}
              </p>
              {planCriteriaLines(history.parameters.plan).length > 0 ? (
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-muted">
                  {planCriteriaLines(history.parameters.plan).map((line) => (
                    <li key={line} className="break-words">
                      {line}
                    </li>
                  ))}
                </ul>
              ) : null}
              {history.parameters.plan.source === "rules" ? (
                <p className="mt-1.5 text-xs leading-relaxed text-muted">
                  Generated with the built-in planner.
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {diagnostics.length > 0 ? (
        <div className={`${alertWarningClass} mt-4`} role="status">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-semibold">
              Source diagnostics ({diagnostics.length})
            </p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
              {diagnostics.slice(0, 5).map((diagnostic, index) => (
                <li key={`${diagnostic.code}-${diagnostic.index ?? index}`}>
                  {diagnostic.message}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {categoryCounts.length > 0 ? (
        <div
          className="mt-4 rounded-[14px] border border-line bg-paper/60 p-4"
          role="group"
          aria-labelledby={categoryFilterId}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p
              id={categoryFilterId}
              className="text-xs font-semibold uppercase tracking-[0.12em] text-muted"
            >
              Filter results by AI category
            </p>
            <p className="text-xs text-muted" aria-live="polite">
              {categoryFilterActive
                ? `Showing ${pageResult.total} of ${pageResult.unfilteredTotal} ${pageResult.unfilteredTotal === 1 ? "post" : "posts"}`
                : "Any category"}
            </p>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={!categoryFilterActive}
              onClick={clearCategories}
              disabled={loadingResults}
              className={`${filterChipBase} ${
                categoryFilterActive ? filterChipInactive : filterChipActive
              }`}
            >
              Any category
            </button>
            {categoryCounts.map(({ category, count }) => {
              const selected = selectedCategories.includes(category);
              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggleCategory(category)}
                  disabled={loadingResults}
                  className={`${filterChipBase} ${
                    selected ? filterChipActive : filterChipInactive
                  }`}
                >
                  {category}
                  <span className="font-mono text-[0.625rem] opacity-70">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
          <p className={hintClass}>
            Select one or more categories to show only matching results. Posts
            without AI analysis stay hidden while a category filter is active.
          </p>
        </div>
      ) : null}

      {pageResult.unfilteredTotal === 0 ? (
        <div className={`${emptyStateClass} mt-4`}>
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <IconSearch className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-medium text-ink">
              {history.status === "failed"
                ? "No matching posts found"
                : history.status === "empty"
                  ? "The search finished without matching any posts"
                  : "No stored results for this search"}
            </p>
            <p className="mx-auto mt-1 max-w-md text-[0.8125rem] leading-relaxed text-muted">
              {history.status === "failed"
                ? "The search failed before returning posts."
                : history.status === "empty"
                  ? "Try rephrasing your goal, adding a topic keyword, widening the date range, or clearing the category and relevance filters."
                  : "This history entry was recorded before result lists were stored, or its posts are no longer available."}
            </p>
          </div>
        </div>
      ) : pageResult.total === 0 ? (
        <div className={`${emptyStateClass} mt-4`}>
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <IconSearch className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm font-medium text-ink">
              No results match the selected AI categories
            </p>
            <p className="mx-auto mt-1 max-w-md text-[0.8125rem] leading-relaxed text-muted">
              Choose another category, select more categories, or show results
              from any category.
            </p>
            <button
              type="button"
              className={`${buttonSmall} mt-3 min-h-11 px-4`}
              onClick={clearCategories}
            >
              Show any category
            </button>
          </div>
        </div>
      ) : (
        <>
          <ul
            className="mt-4 grid gap-3 lg:hidden"
            aria-label="Search results"
            aria-busy={loadingResults}
          >
            {items.map((item) => (
              <SearchResultCard
                key={`${history.id}-${item.post.id}`}
                item={item}
                analyze={analyze}
                aiAnalysisCap={aiAnalysisCap}
                variant="card"
              />
            ))}
          </ul>
          <div
            className="mt-4 hidden overflow-x-auto rounded-card border border-line bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 lg:block"
            tabIndex={0}
            role="region"
            aria-label="Search results table, scroll horizontally if needed"
            aria-busy={loadingResults}
          >
            <table className="w-full min-w-[960px] border-collapse text-left text-sm">
              <thead className="bg-paper/70 text-[0.6875rem] uppercase tracking-[0.1em] text-muted">
                <tr>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Post
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    AI analysis
                  </th>
                  <th scope="col" className="px-4 py-3 font-semibold">
                    Lead
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.map((item) => (
                  <SearchResultCard
                    key={`${history.id}-${item.post.id}`}
                    item={item}
                    analyze={analyze}
                    aiAnalysisCap={aiAnalysisCap}
                    variant="row"
                  />
                ))}
              </tbody>
            </table>
          </div>

          {totalPages > 1 ? (
            <nav
              aria-label="Search result pagination"
              className="mt-4 flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <p className="text-xs text-muted" role="status">
                Showing{" "}
                <span className="font-medium text-ink">
                  {pageStart}–{pageEnd}
                </span>{" "}
                of <span className="font-medium text-ink">{pageResult.total}</span>{" "}
                {categoryFilterActive ? "matching" : ""}{" "}
                {pageResult.total === 1 ? "post" : "posts"}
                {categoryFilterActive
                  ? ` (from ${pageResult.unfilteredTotal} stored)`
                  : ""}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => goToPage(safePage - 1)}
                  disabled={safePage <= 1 || loadingResults}
                  className={`${buttonSmall} min-h-11 sm:min-h-9`}
                >
                  <IconArrowLeft className="h-3.5 w-3.5" />
                  Previous
                </button>
                <span className="px-1 text-xs text-muted">
                  Page {safePage} of {totalPages}
                </span>
                <button
                  type="button"
                  onClick={() => goToPage(safePage + 1)}
                  disabled={safePage >= totalPages || loadingResults}
                  className={`${buttonSmall} min-h-11 sm:min-h-9`}
                >
                  Next
                  <IconArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </nav>
          ) : null}
        </>
      )}

      {nextCursor && history.dataSource !== "manual" ? (
        <div className="mt-4">
          <button
            type="button"
            className={`${buttonSmall} min-h-11 sm:min-h-9`}
            onClick={() => void loadMore()}
            disabled={loadingMore}
          >
            {loadingMore ? "Loading more..." : "Load more results"}
          </button>
          {loadMoreError ? (
            <p role="alert" className="mt-2 text-xs text-danger">
              {loadMoreError}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
