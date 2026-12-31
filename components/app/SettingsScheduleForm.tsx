"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  SEARCH_POST_LANGUAGE_LABELS,
  SEARCH_POST_LANGUAGES,
  normalizeSearchSource,
  type SearchPostLanguage,
  type SearchScheduleRunStatus,
  type SearchSource,
  type ThreadsCommunity,
  type ThreadsCommunityId,
} from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import { IconAlert, IconArrowRight, IconCheck, IconClock } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  alertWarningClass,
  buttonSmallPrimary,
  hintClass,
  inputClass,
  labelClass,
  selectClass,
  textareaClass,
} from "./ui";

export type ScheduleSourceOption = {
  source: SearchSource;
  label: string;
  state: string;
  available: boolean;
};

export type ScheduleFormValues = {
  enabled: boolean;
  goal: string;
  keywords: string[];
  source: SearchSource;
  language: SearchPostLanguage;
  limit: number;
  autoReply: boolean;
  maxRepliesPerRun: number;
  communityIds?: ThreadsCommunityId[];
};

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

function isSelectableSource(item: ScheduleSourceOption): boolean {
  if (item.source === "threads") return item.state === "connected";
  if (item.source === "ckelepel_threads") return item.available;
  return false;
}

function statusLabel(status: SearchScheduleRunStatus | null): string {
  if (status === "success") return "Last run succeeded";
  if (status === "partial") return "Last run finished with notes";
  if (status === "failed") return "Last run failed";
  return "Not run yet";
}

export default function SettingsScheduleForm({
  initial,
  saved,
  sources,
  communities = [],
  maxKeywords,
  maxResults,
  autoReplyAvailable,
  autoReplyUnavailableReason,
}: {
  initial: ScheduleFormValues;
  saved: {
    lastRunAt: string | null;
    lastRunStatus: SearchScheduleRunStatus | null;
    lastRunError: string | null;
    lastFetchedCount: number;
    lastRepliedCount: number;
  };
  sources: ScheduleSourceOption[];
  communities?: readonly ThreadsCommunity[];
  maxKeywords: number;
  maxResults: number;
  autoReplyAvailable: boolean;
  autoReplyUnavailableReason: string | null;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [goal, setGoal] = useState(initial.goal);
  const [keywordInput, setKeywordInput] = useState(initial.keywords.join(", "));
  const initialSource = normalizeSearchSource(initial.source) ?? initial.source;
  const [source, setSource] = useState<SearchSource>(initialSource);
  const [communityIds, setCommunityIds] = useState<ThreadsCommunityId[]>(
    initialSource === "ckelepel_threads" ? initial.communityIds ?? [] : [],
  );
  const [language, setLanguage] = useState<SearchPostLanguage>(initial.language);
  const [limit, setLimit] = useState(String(initial.limit));
  const [autoReply, setAutoReply] = useState(initial.autoReply);
  const [maxRepliesPerRun, setMaxRepliesPerRun] = useState(
    String(initial.maxRepliesPerRun),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  const optionSources = sources.filter(
    (item) => isSelectableSource(item) || item.source === initialSource,
  );
  const showCommunityPicker =
    communities.length > 0 && source === "ckelepel_threads";

  function toggleCommunity(id: ThreadsCommunityId) {
    setCommunityIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
    setSavedMessage(null);
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const goalText = goal.trim();
    const keywords = parseKeywordInput(keywordInput);
    if (!goalText && keywords.length === 0) {
      setError("Describe your goal or enter at least one keyword.");
      return;
    }
    if (goalText.length > 0 && goalText.length < 3) {
      setError("Describe your goal in at least 3 characters.");
      return;
    }
    if (keywords.length > maxKeywords) {
      setError(`Use at most ${maxKeywords} keywords per schedule.`);
      return;
    }
    const parsedLimit = Number(limit);
    if (
      !Number.isInteger(parsedLimit) ||
      parsedLimit < 1 ||
      parsedLimit > maxResults
    ) {
      setError(`Limit must be between 1 and ${maxResults}.`);
      return;
    }
    const parsedMaxReplies = Number(maxRepliesPerRun);
    if (
      !Number.isInteger(parsedMaxReplies) ||
      parsedMaxReplies < 1 ||
      parsedMaxReplies > 20
    ) {
      setError("Auto-sent replies per run must be between 1 and 20.");
      return;
    }

    setError(null);
    setSavedMessage(null);
    setSaving(true);
    const result = await apiRequest("/api/schedule", {
      method: "PUT",
      json: {
        enabled,
        goal: goalText,
        keywords,
        source,
        language,
        limit: parsedLimit,
        autoReply,
        maxRepliesPerRun: parsedMaxReplies,
        communityIds: source === "ckelepel_threads" ? communityIds : [],
      },
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setKeywordInput(keywords.join(", "));
    setSavedMessage(
      enabled
        ? "Scheduled automation saved. It runs every 20 minutes."
        : "Scheduled automation saved and paused.",
    );
    router.refresh();
  }

  return (
    <form className="mt-4 space-y-4" onSubmit={save} noValidate>
      {error ? (
        <div className={alertErrorClass} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {savedMessage ? (
        <div className={alertSuccessClass} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{savedMessage}</span>
        </div>
      ) : null}

      <div className="rounded-[14px] border border-line bg-paper/60 p-3.5 text-xs leading-relaxed text-body">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
              saved.lastRunStatus === "failed"
                ? "text-danger"
                : saved.lastRunStatus === "partial"
                  ? "text-warning"
                  : saved.lastRunStatus === "success"
                    ? "text-positive"
                    : "text-muted"
            }`}
          >
            <IconClock className="h-3.5 w-3.5" />
            {statusLabel(saved.lastRunStatus)}
          </span>
          {saved.lastRunAt ? (
            <span className="text-muted">{formatDateTime(saved.lastRunAt)}</span>
          ) : null}
        </div>
        {saved.lastRunAt ? (
          <p className="mt-1.5 text-muted">
            Fetched {saved.lastFetchedCount} · Auto-sent{" "}
            {saved.lastRepliedCount}
          </p>
        ) : null}
        {saved.lastRunError ? (
          <p className="mt-1.5 text-warning">{saved.lastRunError}</p>
        ) : null}
        <Link
          href="/automation"
          className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-accent underline-offset-4 hover:underline"
        >
          Open automation status and run history
          <IconArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>

      <label className="flex items-start gap-2.5 rounded-[14px] border border-line bg-surface p-3.5 text-sm text-ink">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            setEnabled(event.target.checked);
            setSavedMessage(null);
          }}
          className="mt-0.5 h-4 w-4 rounded border-line-strong accent-accent"
        />
        <span>
          Run this search every 20 minutes
          <span className="mt-1 block text-xs leading-relaxed text-muted">
            When enabled, the scheduled job searches for fresh matching posts,
            analyzes them, and saves relevant leads automatically.
          </span>
        </span>
      </label>

      <div>
        <label htmlFor="schedule-goal" className={labelClass}>
          Goal
        </label>
        <textarea
          id="schedule-goal"
          name="goal"
          rows={3}
          value={goal}
          onChange={(event) => {
            setGoal(event.target.value);
            setSavedMessage(null);
          }}
          maxLength={300}
          placeholder="Saya ingin mencari customer yang butuh website"
          className={textareaClass}
        />
        <p className={hintClass}>
          Optional when keywords are filled. This saved goal is used for every
          scheduled search, and auto-send only replies to posts found by the
          same goal.
        </p>
      </div>

      <div>
        <label htmlFor="schedule-keywords" className={labelClass}>
          Keywords
        </label>
        <textarea
          id="schedule-keywords"
          name="keywords"
          rows={2}
          value={keywordInput}
          onChange={(event) => {
            setKeywordInput(event.target.value);
            setSavedMessage(null);
          }}
          placeholder="website, web developer"
          className={textareaClass}
        />
        <p className={hintClass}>
          Separate keywords with a comma or new line, up to {maxKeywords}{" "}
          keywords.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="schedule-source" className={labelClass}>
            Source
          </label>
          <select
            id="schedule-source"
            name="source"
            value={source}
            onChange={(event) => {
              const nextSource = event.target.value as SearchSource;
              setSource(nextSource);
              if (nextSource !== "ckelepel_threads") setCommunityIds([]);
              setSavedMessage(null);
            }}
            className={selectClass}
          >
            {optionSources.map((item) => (
              <option
                key={item.source}
                value={item.source}
                disabled={!isSelectableSource(item) && item.source !== initialSource}
              >
                {item.label}
                {isSelectableSource(item) ? "" : " (unavailable)"}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="schedule-language" className={labelClass}>
            Post language
          </label>
          <select
            id="schedule-language"
            name="language"
            value={language}
            onChange={(event) => {
              setLanguage(event.target.value as SearchPostLanguage);
              setSavedMessage(null);
            }}
            className={selectClass}
          >
            {SEARCH_POST_LANGUAGES.map((value) => (
              <option key={value} value={value}>
                {SEARCH_POST_LANGUAGE_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
      </div>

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
            Matching posts from all joined communities are included by default.
            Uncheck any community to exclude it from scheduled searches; if all
            are unchecked, every joined community is still used by default.
          </p>
        </fieldset>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="schedule-limit" className={labelClass}>
            Results per run
          </label>
          <input
            id="schedule-limit"
            name="limit"
            type="number"
            min={1}
            max={maxResults}
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
            className={inputClass}
          />
          <p className={hintClass}>Up to {maxResults} fresh posts per run.</p>
        </div>
        <div>
          <label htmlFor="schedule-max-replies" className={labelClass}>
            Max auto-sent replies per run
          </label>
          <input
            id="schedule-max-replies"
            name="maxRepliesPerRun"
            type="number"
            min={1}
            max={20}
            value={maxRepliesPerRun}
            onChange={(event) => setMaxRepliesPerRun(event.target.value)}
            disabled={!autoReply}
            className={inputClass}
          />
        </div>
      </div>

      <label className="flex items-start gap-2.5 rounded-[14px] border border-line bg-surface p-3.5 text-sm text-ink">
        <input
          type="checkbox"
          checked={autoReply}
          onChange={(event) => {
            setAutoReply(event.target.checked);
            setSavedMessage(null);
          }}
          className="mt-0.5 h-4 w-4 rounded border-line-strong accent-accent"
        />
        <span>
          Auto-send replies to post owners found by this goal
          <span className="mt-1 block text-xs leading-relaxed text-muted">
            Only High priority leads (lead score 75 or higher) are auto-replied.
            It generates a reply draft in the post&apos;s language with the free
            demo offer and portfolio link, then publishes it from your connected
            Threads account. Lower-scoring posts are saved as leads for manual
            review, and posts that cannot be sent are skipped.
          </span>
        </span>
      </label>

      {autoReply && !autoReplyAvailable ? (
        <div className={`${alertWarningClass} text-xs`} role="status">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {autoReplyUnavailableReason ??
              "Auto-send is unavailable until a Threads account is connected."}
          </span>
        </div>
      ) : null}

      <button
        type="submit"
        className={`${buttonSmallPrimary} w-full sm:w-auto`}
        disabled={saving}
      >
        {saving ? "Saving..." : "Save 20-minute automation"}
      </button>
    </form>
  );
}
