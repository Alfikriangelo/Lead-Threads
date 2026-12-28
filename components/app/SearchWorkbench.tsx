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
  SEARCH_POST_LANGUAGE_LABELS,
  SEARCH_POST_LANGUAGES,
  type AnalysisStatusFilter,
  type SearchHistoryRecord,
  type SearchPostLanguage,
  type SearchResultItem,
  type SearchSource,
  type SearchStatus,
  type ThreadsCommunity,
  type ThreadsCommunityId,
} from "@/lib/domain";
import {
  getQuickSearchDateRange,
  SEARCH_DATE_PRESET_OPTIONS,
  type SearchDatePreset,
} from "@/lib/search-date-range";
import SearchResultsSection from "./SearchResultsSection";
import HistoryAnalysisResumer from "./HistoryAnalysisResumer";
import {
  IconAlert,
  IconSearch,
  IconSparkles,
} from "./icons";
import {
  alertErrorClass,
  buttonPrimary,
  buttonSecondary,
  cardClass,
  cardPad,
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

type SearchResponse = {
  searchId: string;
  source: SearchSource;
  status: SearchStatus;
  items: SearchResultItem[];
  hasMore: boolean;
  nextCursor?: string | null;
  note: string | null;
  diagnostics?: ConnectorDiagnostic[];
  history: SearchHistoryRecord;
};

const datePresetChipBase =
  "inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium leading-none transition-colors focus:outline-none focus:ring-2 focus:ring-accent/20";
const datePresetChipActive = "border-accent bg-accent-soft text-accent-dark";
const datePresetChipInactive =
  "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft";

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
  if (item.source === "manual" || item.source === "demo") return false;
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
  return item.label;
}

export default function SearchWorkbench({
  initialKeyword,
  initialGoal,
  initialLanguage = "all",
  autoRun,
  sources,
  canUseCommunities = false,
  communities = [],
  maxKeywords,
  maxResults,
  aiAnalysisCap = 25,
}: {
  initialKeyword: string;
  initialGoal: string;
  initialLanguage?: SearchPostLanguage;
  autoRun: boolean;
  sources: SearchSourceOption[];
  canUseCommunities?: boolean;
  communities?: readonly ThreadsCommunity[];
  maxKeywords: number;
  maxResults: number;
  aiAnalysisCap?: number;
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

  const [goalInput, setGoalInput] = useState(initialGoal);
  const [keywordInput, setKeywordInput] = useState(initialKeyword);
  const [source, setSource] = useState<SearchSource>(
    selectableSources[0]?.source ?? "ckelepel_threads",
  );
  const [communityIds, setCommunityIds] = useState<ThreadsCommunityId[]>([]);
  const [limit, setLimit] = useState(String(defaultLimit));
  const [language, setLanguage] =
    useState<SearchPostLanguage>(initialLanguage);
  const [analyze, setAnalyze] = useState(true);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [datePreset, setDatePreset] = useState<SearchDatePreset>("any");
  const [category, setCategory] = useState("");
  const [analysisStatus, setAnalysisStatus] =
    useState<AnalysisStatusFilter>("all");

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<SearchResponse | null>(null);
  const autoRan = useRef(false);

  const selectedSource =
    selectableSources.find((item) => item.source === source) ??
    selectableSources[0];
  const parsedKeywords = parseKeywordInput(keywordInput);
  const goalText = goalInput.trim();
  const goalActive = goalText.length > 0;
  const effectiveAnalyze = analyze || goalActive;

  function clearDateFilters() {
    setDateFrom("");
    setDateTo("");
    setDatePreset("any");
  }

  function resetFilters() {
    clearDateFilters();
    setCategory("");
    setAnalysisStatus("all");
  }

  function selectDatePreset(next: SearchDatePreset) {
    setDatePreset(next);
    if (next === "any") {
      setDateFrom("");
      setDateTo("");
      return;
    }
    if (next === "custom") return;
    const range = getQuickSearchDateRange(next);
    setDateFrom(range.dateFrom);
    setDateTo(range.dateTo);
  }

  function changeDateFrom(value: string) {
    setDateFrom(value);
    setDatePreset(value || dateTo ? "custom" : "any");
  }

  function changeDateTo(value: string) {
    setDateTo(value);
    setDatePreset(value || dateFrom ? "custom" : "any");
  }

  function changeSource(nextValue: string) {
    const next = selectableSources.find((item) => item.source === nextValue);
    if (!next) return;
    setSource(next.source);
    if (next.source !== "ckelepel_threads") {
      setCommunityIds([]);
    }
    if (!next.capabilities.dateFilters) {
      clearDateFilters();
    }
  }

  function toggleCommunity(id: ThreadsCommunityId) {
    setCommunityIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  async function runSearch() {
    if (running) return;
    if (!selectedSource) {
      setError(
        "No live search source is available right now. Connect Threads in Settings or paste a post manually.",
      );
      return;
    }

    const goal = goalInput.trim();
    const keywords = parseKeywordInput(keywordInput);
    if (!goal && keywords.length === 0) {
      setError("Describe your goal or enter at least one keyword.");
      return;
    }
    if (goal.length > 0 && goal.length < 3) {
      setError("Describe your goal in at least 3 characters.");
      return;
    }
    if (goal.length > 300) {
      setError("Keep your goal under 300 characters.");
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
    if (
      !goal &&
      keywords.length > 1 &&
      !selectedSource.capabilities.multiKeyword
    ) {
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

    const analyzeRequested = analyze || goal.length > 0;
    const payload: Record<string, unknown> = {
      source: selectedSource.source,
      limit: numericLimit,
      analyze: analyzeRequested,
      language,
    };
    if (goal) payload.goal = goal;
    if (keywords.length > 0) payload.keywords = keywords;
    if (
      selectedSource.source === "ckelepel_threads" &&
      communityIds.length > 0
    ) {
      payload.communityIds = communityIds;
    }
    if (selectedSource.capabilities.dateFilters) {
      if (dateFrom) payload.dateFrom = dateFrom;
      if (dateTo) payload.dateTo = dateTo;
    }
    if (analyzeRequested) {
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

    setOutcome(result.data);
    router.refresh();
  }

  useEffect(() => {
    if (!autoRun || autoRan.current) return;
    const trimmedGoal = initialGoal.trim();
    const trimmedKeyword = initialKeyword.trim();
    const validGoal = trimmedGoal.length >= 3 && trimmedGoal.length <= 300;
    const validKeyword =
      trimmedKeyword.length >= 2 && trimmedKeyword.length <= 100;
    if (!validGoal && !validKeyword) return;
    const timer = setTimeout(() => {
      if (autoRan.current) return;
      autoRan.current = true;
      void runSearch();
    }, 0);
    return () => clearTimeout(timer);
    // Only run once for the query string the page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRun, initialGoal, initialKeyword]);

  const showDateFilters = Boolean(selectedSource?.capabilities.dateFilters);
  const showAnalysisFilters = effectiveAnalyze;
  const showFilters = showDateFilters || showAnalysisFilters;

  const showCommunityPicker =
    canUseCommunities &&
    communities.length > 0 &&
    selectedSource?.source === "ckelepel_threads";

  return (
    <div className="space-y-6">
      <HistoryAnalysisResumer excludeHistoryId={outcome?.history.id} />
      <section className={`${cardClass} ${cardPad}`} aria-labelledby="search-form-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.16em] text-accent">
              Goal search
            </p>
            <h2 id="search-form-title" className={`mt-1.5 ${sectionTitleClass}`}>
              Describe who or what you want to find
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
              <label htmlFor="search-goal" className={labelClass}>
                Your goal
              </label>
              <textarea
                id="search-goal"
                name="goal"
                rows={2}
                value={goalInput}
                onChange={(event) => setGoalInput(event.target.value)}
                placeholder="e.g. Saya ingin mencari customer yang butuh website, or cari info loker web developer"
                maxLength={300}
                autoComplete="off"
                className={textareaClass}
              />
              <p className={hintClass}>
                Write what you want to find in natural language. The planner
                turns it into effective search phrases and filters results to
                match your goal.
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
                disabled={selectableSources.length === 0}
                className={selectClass}
              >
                {selectableSources.length === 0 ? (
                  <option value={source}>No live source available</option>
                ) : (
                  selectableSources.map((item) => (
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
                  ))
                )}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="search-keyword" className={labelClass}>
              Topic keywords (optional)
            </label>
            <input
              id="search-keyword"
              name="keywords"
              type="text"
              value={keywordInput}
              onChange={(event) => setKeywordInput(event.target.value)}
              placeholder="e.g. website, web developer"
              maxLength={600}
              autoComplete="off"
              className={inputClass}
            />
            <p className={hintClass}>
              Optional topic hints. Separate up to {maxKeywords} keywords with
              commas. Without a goal, keywords are searched directly.
              {parsedKeywords.length > 0
                ? ` ${parsedKeywords.length} of ${maxKeywords} used.`
                : ""}
            </p>
          </div>

          {selectedSource ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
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
              {!selectedSource.capabilities.dateFilters ? (
                <p className="text-xs leading-relaxed text-muted">
                  This source does not support date filters, so they are hidden
                  for this search.
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-xs leading-relaxed text-muted">
              No live search source is available right now. Connect Threads in{" "}
              <Link
                href="/settings"
                className="font-medium text-accent underline-offset-4 hover:underline"
              >
                Settings
              </Link>{" "}
              or paste a post manually below.
            </p>
          )}

          {showCommunityPicker ? (
            <fieldset className="rounded-[14px] border border-line bg-paper/60 p-4">
              <legend className="px-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                Joined Threads Communities
              </legend>
              <div className="grid gap-2 sm:grid-cols-3">
                {communities.map((community) => {
                  const checked = communityIds.includes(community.id);
                  return (
                    <label
                      key={community.id}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-[10px] border px-3 py-2.5 text-sm transition-colors ${
                        checked
                          ? "border-accent bg-accent-soft text-accent-dark"
                          : "border-line-strong bg-surface text-body hover:border-accent"
                      }`}
                    >
                      <input
                        type="checkbox"
                        name="communityIds"
                        value={community.id}
                        checked={checked}
                        onChange={() => toggleCommunity(community.id)}
                        className="h-4 w-4 rounded border-line-strong accent-[#4a3bd0]"
                      />
                      <span className="font-medium">{community.name}</span>
                    </label>
                  );
                })}
              </div>
              <p className={hintClass}>
                Optional. Add matching posts from the communities you joined to
                this live Threads search. Leave all unchecked to search public
                Threads and your home feed only. A saved Threads session cookie
                is required.
              </p>
            </fieldset>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="search-language" className={labelClass}>
                Post language
              </label>
              <select
                id="search-language"
                name="language"
                value={language}
                onChange={(event) =>
                  setLanguage(event.target.value as SearchPostLanguage)
                }
                className={selectClass}
              >
                {SEARCH_POST_LANGUAGES.map((item) => (
                  <option key={item} value={item}>
                    {SEARCH_POST_LANGUAGE_LABELS[item]}
                  </option>
                ))}
              </select>
              <p className={hintClass}>
                All languages plans and searches in Indonesian and English. Pick
                one language to keep only posts written in it.
              </p>
            </div>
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
                checked={effectiveAnalyze}
                disabled={goalActive}
                onChange={(event) => setAnalyze(event.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-line-strong accent-[#4a3bd0]"
              />
              <span>
                <span className="block text-sm font-medium text-ink">
                  Analyze results with AI
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted">
                  {goalActive
                    ? "Required for goal search: AI analysis matches each post to your goal. Up to "
                    : "Classifies, scores, and extracts requirements. Up to "}
                  {aiAnalysisCap} posts per search are analyzed; extra posts
                  are returned without analysis. Posts that already appeared
                  in earlier searches are skipped to save AI quota.
                </span>
              </span>
            </label>
          </div>

          {showFilters ? (
            <fieldset className="rounded-[14px] border border-line bg-paper/60 p-4">
              <legend className="px-1 text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                Filters
              </legend>
              <div className="grid gap-4 sm:grid-cols-2">
                {showDateFilters ? (
                  <div className="sm:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[0.8125rem] font-medium text-ink">
                        Published date
                      </span>
                      <div
                        className="flex flex-wrap gap-1.5"
                        role="group"
                        aria-label="Quick published date range"
                      >
                        {SEARCH_DATE_PRESET_OPTIONS.map((option) => {
                          const selected = datePreset === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              title={option.title}
                              aria-pressed={selected}
                              onClick={() => selectDatePreset(option.id)}
                              className={`${datePresetChipBase} ${
                                selected
                                  ? datePresetChipActive
                                  : datePresetChipInactive
                              }`}
                            >
                              {option.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="mt-3 grid gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="search-from" className={labelClass}>
                          Published from
                        </label>
                        <input
                          id="search-from"
                          name="dateFrom"
                          type="date"
                          value={dateFrom}
                          max={dateTo || undefined}
                          onChange={(event) =>
                            changeDateFrom(event.target.value)
                          }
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
                          min={dateFrom || undefined}
                          onChange={(event) =>
                            changeDateTo(event.target.value)
                          }
                          className={inputClass}
                        />
                      </div>
                    </div>
                    <p className={hintClass}>
                      Quick ranges use WIB (Asia/Jakarta) dates. Choose a preset
                      or edit the calendar fields for a custom range.
                    </p>
                  </div>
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

          <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center">
            <button
              type="submit"
              className={buttonPrimary}
              disabled={running || !selectedSource}
            >
              {running ? (
                "Searching..."
              ) : (
                <>
                  <IconSearch className="h-4 w-4" />
                  {effectiveAnalyze ? "Search and analyze" : "Search"}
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
              Up to {aiAnalysisCap} posts are analyzed per search.
            </p>
          </div>
        </form>
      </section>

      {outcome ? (
        <SearchResultsSection
          key={outcome.history.id}
          initialHistory={outcome.history}
          initialItems={outcome.items}
          hasMore={outcome.hasMore}
          nextCursor={outcome.nextCursor ?? outcome.history.parameters.nextCursor ?? null}
          note={outcome.note}
          diagnostics={outcome.diagnostics ?? []}
          analyze={outcome.history.parameters.analyze !== false}
          aiAnalysisCap={aiAnalysisCap}
        />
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
