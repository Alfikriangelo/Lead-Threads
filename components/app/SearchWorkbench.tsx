"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/client";
import type {
  ConnectorCapabilities,
  ConnectorDiagnostic,
  ConnectorStatus,
} from "@/lib/connectors/types";
import {
  LEAD_CATEGORIES,
  type AnalysisStatusFilter,
  type LeadAnalysisRecord,
  type PostRecord,
  type SearchHistoryRecord,
  type SearchSource,
  type SearchStatus,
} from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import AnalysisFeedback from "./AnalysisFeedback";
import {
  CategoryBadge,
  PriorityBadge,
  SearchStatusBadge,
  SourceBadge,
  TestDataBadge,
} from "./Badges";
import ScoreBars from "./ScoreBars";
import {
  IconAlert,
  IconArrowRight,
  IconCheck,
  IconExternal,
  IconSearch,
  IconSparkles,
} from "./icons";
import {
  alertErrorClass,
  alertWarningClass,
  buttonPrimary,
  buttonSecondary,
  buttonSmall,
  buttonSmallPrimary,
  cardClass,
  cardPad,
  emptyStateClass,
  hintClass,
  inputClass,
  labelClass,
  sectionTitleClass,
  selectClass,
  textareaClass,
} from "./ui";

export type SearchSourceOption = ConnectorStatus & {
  capabilities: ConnectorCapabilities;
};

type SearchResultItem = {
  post: PostRecord;
  analysis: LeadAnalysisRecord | null;
  analysisError?: string | null;
  leadId: string | null;
};

type SearchResponse = {
  searchId: string;
  source: SearchSource;
  status: SearchStatus;
  items: SearchResultItem[];
  hasMore: boolean;
  note: string | null;
  diagnostics?: ConnectorDiagnostic[];
  history: SearchHistoryRecord;
};

const AI_ANALYSIS_CAP = 25;

function parseKeywordInput(value: string): string[] {
  const seen = new Set<string>();
  const keywords: string[] = [];
  for (const part of value.split(/[,\n]+/)) {
    const trimmed = part.trim().replace(/\s+/g, " ");
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    keywords.push(trimmed);
  }
  return keywords;
}

function isSelectableSource(
  item: SearchSourceOption,
): item is SearchSourceOption & { source: SearchSource } {
  if (item.source === "manual") return false;
  if (item.source === "demo") return true;
  if (item.source === "threads") return item.state !== "not_configured";
  if (item.source === "ckelepel_threads") return item.available;
  return false;
}

function sourceOptionLabel(item: ConnectorStatus): string {
  if (item.source === "threads") {
    if (item.state === "not_connected") return `${item.label} account (not connected)`;
    if (item.state === "expired") return `${item.label} account (expired)`;
    return `${item.label} account`;
  }
  if (item.source === "demo") return "Sample data";
  return item.label;
}

export default function SearchWorkbench({
  initialKeyword,
  autoRun,
  sources,
  maxKeywords,
  maxResults,
}: {
  initialKeyword: string;
  autoRun: boolean;
  sources: SearchSourceOption[];
  maxKeywords: number;
  maxResults: number;
}) {
  const router = useRouter();
  const selectableSources = sources
    .filter(isSelectableSource)
    .sort(
      (a, b) =>
        Number(b.source === "ckelepel_threads") -
        Number(a.source === "ckelepel_threads"),
    );
  const defaultLimit = Math.min(20, maxResults);

  const [keywordInput, setKeywordInput] = useState(initialKeyword);
  const [source, setSource] = useState<SearchSource>(
    selectableSources[0]?.source ?? "demo",
  );
  const [limit, setLimit] = useState(String(defaultLimit));
  const [analyze, setAnalyze] = useState(true);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [category, setCategory] = useState("");
  const [analysisStatus, setAnalysisStatus] =
    useState<AnalysisStatusFilter>("all");

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<SearchResponse | null>(null);
  const [savedLeads, setSavedLeads] = useState<Record<string, string>>({});
  const [savingPostId, setSavingPostId] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const autoRan = useRef(false);

  const selectedSource =
    selectableSources.find((item) => item.source === source) ??
    selectableSources[0];
  const parsedKeywords = parseKeywordInput(keywordInput);

  function resetFilters() {
    setDateFrom("");
    setDateTo("");
    setCategory("");
    setAnalysisStatus("all");
  }

  function changeSource(nextValue: string) {
    const next = selectableSources.find((item) => item.source === nextValue);
    if (!next) return;
    setSource(next.source);
    if (!next.capabilities.dateFilters) {
      setDateFrom("");
      setDateTo("");
    }
  }

  async function runSearch() {
    if (running) return;
    if (!selectedSource) {
      setError("No data source is available on this deployment.");
      return;
    }

    const keywords = parseKeywordInput(keywordInput);
    if (keywords.length === 0) {
      setError("Enter at least one keyword.");
      return;
    }
    if (keywords.length > maxKeywords) {
      setError(`Use at most ${maxKeywords} keywords per search.`);
      return;
    }
    if (keywords.some((keyword) => keyword.length < 2)) {
      setError("Each keyword must be at least 2 characters.");
      return;
    }
    if (keywords.some((keyword) => keyword.length > 100)) {
      setError("Keep each keyword under 100 characters.");
      return;
    }
    if (keywords.length > 1 && !selectedSource.capabilities.multiKeyword) {
      setError("This source does not support multiple keywords in one search.");
      return;
    }
    const numericLimit = Number(limit);
    if (
      !Number.isInteger(numericLimit) ||
      numericLimit < 1 ||
      numericLimit > maxResults
    ) {
      setError(`Limit must be a whole number from 1 to ${maxResults}.`);
      return;
    }
    if (
      selectedSource.capabilities.dateFilters &&
      dateFrom &&
      dateTo &&
      dateFrom > dateTo
    ) {
      setError("End date must be on or after the start date.");
      return;
    }
    if (!selectedSource.available) {
      setError(selectedSource.message);
      return;
    }

    setRunning(true);
    setError(null);
    setSaveError(null);

    const payload: Record<string, unknown> = {
      source: selectedSource.source,
      keywords,
      limit: numericLimit,
      analyze,
    };
    if (selectedSource.capabilities.dateFilters) {
      if (dateFrom) payload.dateFrom = dateFrom;
      if (dateTo) payload.dateTo = dateTo;
    }
    if (analyze) {
      if (category) payload.category = category;
      if (analysisStatus !== "all") payload.analysisStatus = analysisStatus;
    }

    const result = await apiRequest<SearchResponse>("/api/search", {
      method: "POST",
      json: payload,
    });

    setRunning(false);

    if (!result.ok) {
      setError(result.error.message);
      router.refresh();
      return;
    }

    const saved: Record<string, string> = {};
    for (const item of result.data.items) {
      if (item.leadId) saved[item.post.id] = item.leadId;
    }
    setSavedLeads(saved);
    setOutcome(result.data);
    router.refresh();
  }

  useEffect(() => {
    if (!autoRun || autoRan.current) return;
    const trimmed = initialKeyword.trim();
    if (trimmed.length < 2 || trimmed.length > 100) return;
    const timer = setTimeout(() => {
      if (autoRan.current) return;
      autoRan.current = true;
      void runSearch();
    }, 0);
    return () => clearTimeout(timer);
    // Only run once for the query string the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, initialKeyword]);

  async function saveLead(item: SearchResultItem) {
    if (savingPostId || !item.analysis) return;
    setSaveError(null);
    setSavingPostId(item.post.id);
    const result = await apiRequest<{ lead: { id: string } }>("/api/leads", {
      method: "POST",
      json: { postId: item.post.id, analysisId: item.analysis.id },
    });
    setSavingPostId(null);
    if (!result.ok) {
      setSaveError(result.error.message);
      return;
    }
    setSavedLeads((previous) => ({
      ...previous,
      [item.post.id]: result.data.lead.id,
    }));
    router.refresh();
  }

  const showDateFilters = Boolean(selectedSource?.capabilities.dateFilters);
  const showAnalysisFilters = analyze;
  const showFilters = showDateFilters || showAnalysisFilters;

  return (
    <div className="space-y-6">
      <section className={`${cardClass} ${cardPad}`} aria-labelledby="search-form-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.16em] text-accent">
              Keyword search
            </p>
            <h2 id="search-form-title" className={`mt-1.5 ${sectionTitleClass}`}>
              Find posts that sound like buyers
            </h2>
          </div>
        </div>

        <form
          className="mt-5 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch();
          }}
          noValidate
        >
          {error ? (
            <div className={alertErrorClass} role="alert">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_240px]">
            <div>
              <label htmlFor="search-keyword" className={labelClass}>
                Keywords or phrases
              </label>
              <textarea
                id="search-keyword"
                name="keywords"
                rows={2}
                value={keywordInput}
                onChange={(event) => setKeywordInput(event.target.value)}
                placeholder="e.g. need a website, online store, web app"
                maxLength={600}
                autoComplete="off"
                className={textareaClass}
              />
              <p className={hintClass}>
                Separate up to {maxKeywords} keywords with commas or new lines.
                {parsedKeywords.length > 0
                  ? ` ${parsedKeywords.length} of ${maxKeywords} used.`
                  : ""}
              </p>
            </div>
            <div>
              <label htmlFor="search-source" className={labelClass}>
                Data source
              </label>
              <select
                id="search-source"
                name="source"
                value={selectedSource?.source ?? source}
                onChange={(event) => changeSource(event.target.value)}
                className={selectClass}
              >
                {selectableSources.map((item) => (
                  <option
                    key={item.source}
                    value={item.source}
                    disabled={
                      item.source === "threads" &&
                      item.state !== "connected"
                    }
                  >
                    {sourceOptionLabel(item)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedSource ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {selectedSource.testData ? <TestDataBadge /> : null}
                <p className={hintClass}>
                  {selectedSource.source === "threads" &&
                  selectedSource.state !== "connected" ? (
                    <>
                      {selectedSource.message}{" "}
                      <Link
                        href="/settings"
                        className="font-medium text-accent underline-offset-4 hover:underline"
                      >
                        Open Settings
                      </Link>
                    </>
                  ) : (
                    selectedSource.message
                  )}
                </p>
              </div>
              {selectedSource.testData ? (
                <p className="text-xs leading-relaxed text-muted">
                  Sample data returns built-in synthetic posts for evaluation.
                  No live Threads data is used.
                </p>
              ) : null}
              {!selectedSource.capabilities.dateFilters ? (
                <p className="text-xs leading-relaxed text-muted">
                  This source does not support date filters, so they are hidden
                  for this search.
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="search-limit" className={labelClass}>
                Result limit
              </label>
              <input
                id="search-limit"
                name="limit"
                type="number"
                min={1}
                max={maxResults}
                step={1}
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
                className={inputClass}
              />
              <p className={hintClass}>Between 1 and {maxResults} results.</p>
            </div>
            <div className="flex flex-col justify-center">
              <label
                htmlFor="search-analyze"
                className="flex items-start gap-2.5 rounded-[14px] border border-line bg-paper/60 px-3.5 py-3"
              >
                <input
                  id="search-analyze"
                  name="analyze"
                  type="checkbox"
                  checked={analyze}
                  onChange={(event) => setAnalyze(event.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-line-strong accent-[#4a3bd0]"
                />
                <span>
                  <span className="block text-sm font-medium text-ink">
                    Analyze results with AI
                  </span>
                  <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                    Classifies, scores, and extracts requirements. Up to{" "}
                    {AI_ANALYSIS_CAP} posts per search are analyzed; extra
                    posts are returned without analysis.
                  </span>
                </span>
              </label>
            </div>
          </div>

          {showFilters ? (
            <fieldset className="rounded-[14px] border border-line bg-paper/60 p-4">
              <legend className="px-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                Filters
              </legend>
              <div
                className={`grid gap-4 ${
                  showDateFilters && showAnalysisFilters
                    ? "sm:grid-cols-2 xl:grid-cols-4"
                    : "sm:grid-cols-2"
                }`}
              >
                {showDateFilters ? (
                  <>
                    <div>
                      <label htmlFor="search-from" className={labelClass}>
                        Published from
                      </label>
                      <input
                        id="search-from"
                        name="dateFrom"
                        type="date"
                        value={dateFrom}
                        onChange={(event) => setDateFrom(event.target.value)}
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label htmlFor="search-to" className={labelClass}>
                        Published to
                      </label>
                      <input
                        id="search-to"
                        name="dateTo"
                        type="date"
                        value={dateTo}
                        onChange={(event) => setDateTo(event.target.value)}
                        className={inputClass}
                      />
                    </div>
                  </>
                ) : null}
                {showAnalysisFilters ? (
                  <>
                    <div>
                      <label htmlFor="search-category" className={labelClass}>
                        AI category
                      </label>
                      <select
                        id="search-category"
                        name="category"
                        value={category}
                        onChange={(event) => setCategory(event.target.value)}
                        className={selectClass}
                      >
                        <option value="">Any category</option>
                        {LEAD_CATEGORIES.map((item) => (
                          <option key={item} value={item}>
                            {item}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="search-analysis" className={labelClass}>
                        Relevance
                      </label>
                      <select
                        id="search-analysis"
                        name="analysisStatus"
                        value={analysisStatus}
                        onChange={(event) =>
                          setAnalysisStatus(
                            event.target.value as AnalysisStatusFilter,
                          )
                        }
                        className={selectClass}
                      >
                        <option value="all">All results</option>
                        <option value="relevant">Relevant only</option>
                        <option value="not_relevant">Not relevant only</option>
                      </select>
                    </div>
                  </>
                ) : null}
              </div>
            </fieldset>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              className={buttonPrimary}
              disabled={running || !selectedSource}
            >
              {running ? (
                analyze ? (
                  "Searching and analyzing..."
                ) : (
                  "Searching..."
                )
              ) : (
                <>
                  <IconSearch className="h-4 w-4" />
                  {analyze ? "Search and analyze" : "Search"}
                </>
              )}
            </button>
            <button
              type="button"
              className={buttonSecondary}
              onClick={resetFilters}
              disabled={running}
            >
              Clear filters
            </button>
            <p className="text-xs leading-relaxed text-muted">
              Up to {AI_ANALYSIS_CAP} posts are analyzed per search.
            </p>
          </div>
        </form>
      </section>

      {outcome ? (
        <section aria-labelledby="search-results-title" className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="search-results-title" className={sectionTitleClass}>
                  Results
                </h2>
                <SearchStatusBadge status={outcome.status} />
                <SourceBadge source={outcome.source} />
                {outcome.source === "demo" ? <TestDataBadge /> : null}
              </div>
              <p className="mt-1 text-sm text-muted">
                {outcome.items.length}{" "}
                {outcome.items.length === 1 ? "post" : "posts"} for{" "}
                &ldquo;{outcome.history.keyword}&rdquo;
              </p>
            </div>
            {outcome.note || outcome.hasMore ? (
              <p className="max-w-md text-xs leading-relaxed text-muted">
                {outcome.note}
                {outcome.hasMore
                  ? `${outcome.note ? " " : ""}More matching posts are available than the ${limit} requested. Increase the result limit to see more.`
                  : ""}
              </p>
            ) : null}
          </div>

          {outcome.diagnostics && outcome.diagnostics.length > 0 ? (
            <div className={alertWarningClass} role="status">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold">
                  Source diagnostics ({outcome.diagnostics.length})
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
                  {outcome.diagnostics.slice(0, 5).map((diagnostic, index) => (
                    <li key={`${diagnostic.code}-${diagnostic.index ?? index}`}>
                      {diagnostic.message}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}

          {saveError ? (
            <div className={alertErrorClass} role="alert">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{saveError}</span>
            </div>
          ) : null}

          {outcome.items.length === 0 ? (
            <div className={emptyStateClass}>
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
                <IconSearch className="h-5 w-5" />
              </span>
              <div>
                <p className="text-sm font-medium text-ink">
                  No matching posts found
                </p>
                <p className="mx-auto mt-1 max-w-md text-[0.8125rem] leading-relaxed text-muted">
                  Try a broader phrase such as &ldquo;need a website&rdquo; or
                  &ldquo;web app&rdquo;, widen the date range, or clear the
                  category and relevance filters.
                </p>
              </div>
            </div>
          ) : (
            <ul className="space-y-4">
              {outcome.items.map((item) => {
                const { post, analysis } = item;
                const savedLeadId = savedLeads[post.id] ?? item.leadId;
                return (
                  <li key={post.id}>
                    <article className={`${cardClass} ${cardPad}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <SourceBadge source={post.source} />
                        {post.source === "demo" ? <TestDataBadge /> : null}
                        {analysis ? (
                          <>
                            <CategoryBadge category={analysis.classification} />
                            <PriorityBadge priority={analysis.priority} />
                            <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-accent-line bg-accent-soft px-2.5 py-1 font-mono text-[0.6875rem] font-semibold leading-none text-accent-dark">
                              Score {analysis.score}/100
                            </span>
                          </>
                        ) : (
                          <span className="ml-auto inline-flex items-center rounded-full border border-line bg-paper px-2.5 py-1 font-mono text-[0.6875rem] font-semibold leading-none text-muted">
                            Not analyzed
                          </span>
                        )}
                      </div>

                      <div className="mt-3.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                        <span className="text-sm font-semibold text-ink">
                          {post.authorIdentifier
                            ? `@${post.authorIdentifier}`
                            : "Unknown author"}
                        </span>
                        <span aria-hidden="true" className="text-muted">
                          ·
                        </span>
                        {post.publishedAt ? (
                          <time
                            dateTime={post.publishedAt}
                            className="text-xs text-muted"
                          >
                            {formatDateTime(post.publishedAt)}
                          </time>
                        ) : (
                          <span className="text-xs text-muted">
                            Date not provided
                          </span>
                        )}
                      </div>

                      <p className="mt-2 whitespace-pre-line break-words text-[0.9375rem] leading-relaxed text-body">
                        {post.content}
                      </p>

                      {analysis ? (
                        <div className="mt-4 rounded-xl border border-line bg-paper/70 p-4">
                          <div className="flex items-start gap-2.5">
                            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                              <IconSparkles className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-ink">
                                {analysis.intent}
                              </p>
                              <p className="mt-1 break-words text-[0.8125rem] leading-relaxed text-body">
                                {analysis.explanation}
                              </p>
                              {analysis.businessContext ? (
                                <p className="mt-2 break-words text-xs leading-relaxed text-muted">
                                  Business context: {analysis.businessContext}
                                </p>
                              ) : null}
                              {analysis.requirements.length > 0 ? (
                                <p className="mt-1 break-words text-xs leading-relaxed text-muted">
                                  Requirements:{" "}
                                  {analysis.requirements.join(", ")}
                                </p>
                              ) : null}
                            </div>
                          </div>
                          <div className="mt-4 border-t border-line pt-3.5">
                            <ScoreBars analysis={analysis} compact />
                          </div>
                        </div>
                      ) : (
                        <div className="mt-4 rounded-xl border border-dashed border-line-strong bg-paper/70 p-4 text-[0.8125rem] leading-relaxed text-muted">
                          {item.analysisError ? (
                            <span>
                              <span className="font-medium text-ink">
                                AI analysis unavailable.{" "}
                              </span>
                              {item.analysisError}
                            </span>
                          ) : analyze ? (
                            <span>
                              This post was not analyzed. AI analysis covers up
                              to {AI_ANALYSIS_CAP} posts per search, so posts
                              beyond that limit are shown without analysis.
                            </span>
                          ) : (
                            <span>
                              AI analysis was turned off for this search. Run
                              the search again with analysis enabled to score
                              this post and save it as a lead.
                            </span>
                          )}
                        </div>
                      )}

                      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                        {analysis ? (
                          <AnalysisFeedback
                            analysisId={analysis.id}
                            initialFeedback={analysis.feedback}
                          />
                        ) : (
                          <span />
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          {post.permalink ? (
                            <a
                              href={post.permalink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className={buttonSmall}
                            >
                              Open post
                              <IconExternal className="h-3.5 w-3.5" />
                            </a>
                          ) : null}
                          {analysis && savedLeadId ? (
                            <Link
                              href={`/leads/${savedLeadId}`}
                              className={buttonSmall}
                            >
                              <IconCheck className="h-3.5 w-3.5 text-positive" />
                              Saved to leads
                              <IconArrowRight className="h-3.5 w-3.5" />
                            </Link>
                          ) : analysis ? (
                            <button
                              type="button"
                              className={buttonSmallPrimary}
                              onClick={() => void saveLead(item)}
                              disabled={savingPostId !== null}
                            >
                              {savingPostId === post.id
                                ? "Saving..."
                                : "Save as lead"}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <section className={`${cardClass} ${cardPad}`}>
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconSparkles className="h-5 w-5" />
            </span>
            <div>
              <h2 className={sectionTitleClass}>How results are scored</h2>
              <p className="mt-1 text-[0.8125rem] leading-relaxed text-body">
                Each post is classified into one of seven categories and scored
                from 0 to 100 using intent (35%), relevance (30%),
                specificity (20%), and opportunity (15%). Scores of 75 or more
                become High priority, 50 and above Medium, and the rest Low.
                Save the posts worth pursuing to your lead pipeline.
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
