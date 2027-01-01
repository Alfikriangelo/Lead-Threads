"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  CONTENT_DEPTH_OPTIONS,
  CONTENT_REGION_OPTIONS,
  CONTENT_STYLE_OPTIONS,
  CONTENT_TONE_OPTIONS,
  type ContentSchedule,
  type ContentSettingsInput,
  type SlotSelection,
} from "@/lib/content";
import { formatDateTime } from "@/lib/format";
import { IconAlert, IconCheck, IconClock } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  alertWarningClass,
  badgeBase,
  buttonPrimary,
  hintClass,
  labelClass,
  selectClass,
  textareaClass,
} from "./ui";

const inputClass =
  "w-full rounded-[10px] border border-line bg-surface px-3 py-2 text-sm text-ink outline-none transition focus:border-accent focus:ring-2 focus:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-60";

export default function ContentSettingsForm({
  initial,
  slotSelection,
  connectionStatus,
  available,
  unavailableReason,
}: {
  initial: ContentSchedule;
  slotSelection: SlotSelection | null;
  connectionStatus: string;
  available: boolean;
  unavailableReason?: string;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [autoPublish, setAutoPublish] = useState(initial.autoPublish);
  const [region, setRegion] = useState(initial.region || "US");
  const [language, setLanguage] = useState(
    initial.language === "id" ? "id" : "en",
  );
  const [topicFocus, setTopicFocus] = useState(initial.topicFocus || "");
  const [tone, setTone] = useState(initial.tone || "casual");
  const [writingStyle, setWritingStyle] = useState(
    initial.writingStyle || "conversational",
  );
  const [technicalDepth, setTechnicalDepth] = useState(
    initial.technicalDepth || "intermediate",
  );
  const [maxCharacters, setMaxCharacters] = useState(
    String(initial.maxCharacters || 500),
  );
  const [autoRevision, setAutoRevision] = useState(initial.autoRevision);
  const [maxRevision, setMaxRevision] = useState(
    String(initial.maxRevision ?? 2),
  );
  const [duplicateDetection, setDuplicateDetection] = useState(
    initial.duplicateDetection,
  );
  const [humanApproval, setHumanApproval] = useState(initial.humanApproval);
  const [primaryAudience, setPrimaryAudience] = useState(
    initial.primaryAudience || "Software developers",
  );
  const [secondaryAudience, setSecondaryAudience] = useState(
    initial.secondaryAudience ||
      "Tech enthusiasts, freelancers, startup founders, business owners, digital product builders",
  );
  const [writingPersonality, setWritingPersonality] = useState(
    initial.writingPersonality ||
      "Hands-on builder sharing practical observations",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !available) return;
    setError(null);
    setSaved(null);
    if (topicFocus.trim().length > 200) {
      setError("Keep topic focus under 200 characters.");
      return;
    }
    const parsedMaxCharacters = Number(maxCharacters);
    if (
      !Number.isInteger(parsedMaxCharacters) ||
      parsedMaxCharacters < 120 ||
      parsedMaxCharacters > 500
    ) {
      setError("Max characters must be a whole number between 120 and 500.");
      return;
    }
    const parsedMaxRevision = Number(maxRevision);
    if (!Number.isInteger(parsedMaxRevision) || parsedMaxRevision < 0 || parsedMaxRevision > 2) {
      setError("Max automatic revisions must be between 0 and 2.");
      return;
    }
    if (!primaryAudience.trim()) {
      setError("Primary audience cannot be empty.");
      return;
    }
    const payload: ContentSettingsInput = {
      enabled,
      autoPublish,
      region,
      language: language === "id" ? "id" : "en",
      topicFocus: topicFocus.trim(),
      tone,
      writingStyle,
      technicalDepth,
      maxCharacters: parsedMaxCharacters,
      autoRevision,
      maxRevision: parsedMaxRevision,
      duplicateDetection,
      humanApproval,
      primaryAudience: primaryAudience.trim(),
      secondaryAudience: secondaryAudience.trim(),
      writingPersonality: writingPersonality.trim(),
    };
    setSaving(true);
    const result = await apiRequest<{
      settings: ContentSchedule;
      slotSelection: SlotSelection;
    }>("/api/content/settings", {
      method: "PUT",
      json: payload,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setSaved(
      payload.enabled
        ? payload.humanApproval
          ? "Saved. AI drafts will be generated before each slot and wait for your approval."
          : payload.autoPublish
            ? "Saved. Publishable AI drafts will be generated and auto-published at the selected hours."
            : "Saved. Publishable AI drafts will be generated automatically at the selected hours."
        : "Saved and paused.",
    );
    router.refresh();
  }

  const connected = connectionStatus === "connected";
  const regions = CONTENT_REGION_OPTIONS.some(
    (option) => option.value === region,
  )
    ? CONTENT_REGION_OPTIONS
    : [...CONTENT_REGION_OPTIONS, { value: region, label: region }];

  return (
    <form className="mt-4 space-y-4" onSubmit={save} noValidate>
      {!available ? (
        <div className={alertWarningClass} role="status">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{unavailableReason}</span>
        </div>
      ) : null}
      {!connected && available ? (
        <div className={alertWarningClass} role="status">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Connect or reconnect Threads in Settings with publishing, insights,
            and delete permissions before publishing content.
          </span>
        </div>
      ) : null}
      {error ? (
        <div className={alertErrorClass} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {saved ? (
        <div className={alertSuccessClass} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{saved}</span>
        </div>
      ) : null}

      {/* Automation and approval */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex items-start gap-3 rounded-[14px] border border-line bg-paper/60 p-3.5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-accent"
            checked={enabled}
            disabled={!available}
            onChange={(event) => {
              setEnabled(event.target.checked);
              setSaved(null);
            }}
          />
          <span>
            <span className="block text-sm font-medium text-ink">
              Enable tech content automation
            </span>
            <span className={`${hintClass} mt-0.5 block`}>
              Plans two standalone tech posts per WIB day (Asia/Jakarta).
            </span>
          </span>
        </label>

        <label className="flex items-start gap-3 rounded-[14px] border border-line bg-paper/60 p-3.5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-accent"
            checked={humanApproval}
            disabled={!available}
            onChange={(event) => {
              setHumanApproval(event.target.checked);
              setSaved(null);
            }}
          />
          <span>
            <span className="block text-sm font-medium text-ink">
              Require human approval
            </span>
            <span className={`${hintClass} mt-0.5 block`}>
              Drafts that pass quality review still wait for your approval
              before publishing.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-3 rounded-[14px] border border-line bg-paper/60 p-3.5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-accent"
            checked={autoPublish}
            disabled={!available || !enabled || humanApproval}
            onChange={(event) => {
              setAutoPublish(event.target.checked);
              setSaved(null);
            }}
          />
          <span>
            <span className="block text-sm font-medium text-ink">
              Auto-publish at the slot time
            </span>
            <span className={`${hintClass} mt-0.5 block`}>
              Only applies when human approval is off. Publishing stays
              idempotent per slot and never fires late after the catch-up
              window.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-3 rounded-[14px] border border-line bg-paper/60 p-3.5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-accent"
            checked={autoRevision}
            disabled={!available}
            onChange={(event) => {
              setAutoRevision(event.target.checked);
              setSaved(null);
            }}
          />
          <span>
            <span className="block text-sm font-medium text-ink">
              Automatic revision
            </span>
            <span className={`${hintClass} mt-0.5 block`}>
              The AI reviewer can request bounded rewrites before showing a
              draft.
            </span>
          </span>
        </label>

        <label className="flex items-start gap-3 rounded-[14px] border border-line bg-paper/60 p-3.5">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-accent"
            checked={duplicateDetection}
            disabled={!available}
            onChange={(event) => {
              setDuplicateDetection(event.target.checked);
              setSaved(null);
            }}
          />
          <span>
            <span className="block text-sm font-medium text-ink">
              Duplicate detection
            </span>
            <span className={`${hintClass} mt-0.5 block`}>
              Flags drafts similar to recent posts. It never auto-deletes.
            </span>
          </span>
        </label>
      </div>

      {/* Language, region, audience */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="content-region" className={labelClass}>
            Trend region
          </label>
          <select
            id="content-region"
            className={selectClass}
            value={region}
            disabled={!available}
            onChange={(event) => {
              setRegion(event.target.value);
              setSaved(null);
            }}
          >
            {regions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className={hintClass}>
            Meta Trending Topics covers BR, JP, TW, US, and VN. Other regions
            use curated tech topics as AI reference material automatically.
          </p>
        </div>
        <div>
          <label htmlFor="content-language" className={labelClass}>
            Post language
          </label>
          <select
            id="content-language"
            className={selectClass}
            value={language}
            disabled={!available}
            onChange={(event) => {
              setLanguage(event.target.value);
              setSaved(null);
            }}
          >
            <option value="id">Bahasa Indonesia</option>
            <option value="en">English</option>
          </select>
          <p className={hintClass}>
            Every post is written fully in the selected language.
          </p>
        </div>
        <div>
          <label htmlFor="content-tone" className={labelClass}>
            Tone
          </label>
          <select
            id="content-tone"
            className={selectClass}
            value={tone}
            disabled={!available}
            onChange={(event) => {
              setTone(event.target.value);
              setSaved(null);
            }}
          >
            {CONTENT_TONE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="content-writing-style" className={labelClass}>
            Writing style
          </label>
          <select
            id="content-writing-style"
            className={selectClass}
            value={writingStyle}
            disabled={!available}
            onChange={(event) => {
              setWritingStyle(event.target.value);
              setSaved(null);
            }}
          >
            {CONTENT_STYLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="content-technical-depth" className={labelClass}>
            Technical depth
          </label>
          <select
            id="content-technical-depth"
            className={selectClass}
            value={technicalDepth}
            disabled={!available}
            onChange={(event) => {
              setTechnicalDepth(event.target.value);
              setSaved(null);
            }}
          >
            {CONTENT_DEPTH_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="content-max-characters" className={labelClass}>
            Max characters
          </label>
          <input
            id="content-max-characters"
            type="number"
            min={120}
            max={500}
            step={10}
            className={inputClass}
            value={maxCharacters}
            disabled={!available}
            onChange={(event) => {
              setMaxCharacters(event.target.value);
              setSaved(null);
            }}
          />
          <p className={hintClass}>Between 120 and 500 characters.</p>
        </div>
        <div>
          <label htmlFor="content-max-revision" className={labelClass}>
            Max automatic revisions
          </label>
          <select
            id="content-max-revision"
            className={selectClass}
            value={maxRevision}
            disabled={!available || !autoRevision}
            onChange={(event) => {
              setMaxRevision(event.target.value);
              setSaved(null);
            }}
          >
            <option value="0">0 revisions</option>
            <option value="1">1 revision</option>
            <option value="2">2 revisions</option>
          </select>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="content-primary-audience" className={labelClass}>
            Primary audience
          </label>
          <input
            id="content-primary-audience"
            className={inputClass}
            maxLength={200}
            value={primaryAudience}
            disabled={!available}
            onChange={(event) => {
              setPrimaryAudience(event.target.value);
              setSaved(null);
            }}
          />
        </div>
        <div>
          <label htmlFor="content-secondary-audience" className={labelClass}>
            Secondary audience
          </label>
          <input
            id="content-secondary-audience"
            className={inputClass}
            maxLength={300}
            value={secondaryAudience}
            disabled={!available}
            onChange={(event) => {
              setSecondaryAudience(event.target.value);
              setSaved(null);
            }}
          />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="content-writing-personality" className={labelClass}>
            Writing personality
          </label>
          <textarea
            id="content-writing-personality"
            className={`${textareaClass} min-h-20`}
            maxLength={300}
            value={writingPersonality}
            disabled={!available}
            onChange={(event) => {
              setWritingPersonality(event.target.value);
              setSaved(null);
            }}
          />
          <p className={hintClass}>
            Short description of the voice and perspective the AI writer should
            use.
          </p>
        </div>
        <div>
          <label htmlFor="content-topic-focus" className={labelClass}>
            Topic focus (optional)
          </label>
          <textarea
            id="content-topic-focus"
            className={`${textareaClass} min-h-20`}
            maxLength={200}
            value={topicFocus}
            disabled={!available}
            placeholder="Example: practical web development, AI tools for small teams, developer productivity"
            onChange={(event) => {
              setTopicFocus(event.target.value);
              setSaved(null);
            }}
          />
          <p className={hintClass}>
            Nudges topic selection toward your niche while keeping topics
            varied.
          </p>
        </div>
      </div>

      <div className="rounded-[14px] border border-line bg-paper/60 p-3.5 text-xs leading-relaxed text-body">
        <div className="flex flex-wrap items-center gap-2">
          <IconClock className="h-4 w-4 text-accent" />
          <span className="font-medium text-ink">
            Current posting hours:{" "}
            {slotSelection
              ? slotSelection.hours
                  .map((hour) => `${String(hour).padStart(2, "0")}:00`)
                  .join(" and ") + " WIB"
              : "09:00 and 19:00 WIB"}
          </span>
          <span
            className={`${badgeBase} ${
              slotSelection?.source === "learned"
                ? "border-[#bfe3d2] bg-positive-soft text-positive"
                : "border-line bg-surface text-muted"
            }`}
          >
            {slotSelection?.confidence === "learned"
              ? "Learned"
              : slotSelection?.confidence === "learning"
                ? "Learning"
                : "Default"}
          </span>
        </div>
        <p className="mt-1.5">
          {slotSelection?.explanation ??
            "Uses 09:00 and 19:00 WIB until enough published posts have insight data."}
        </p>
        {initial.lastRunAt ? (
          <p className="mt-1.5 text-muted">
            Last content tick: {formatDateTime(initial.lastRunAt)}
            {initial.lastRunError ? ` — ${initial.lastRunError}` : ""}
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="submit"
          className={buttonPrimary}
          disabled={saving || !available}
        >
          {saving ? "Saving..." : "Save content automation"}
        </button>
        <span className={hintClass}>Two posts per WIB day maximum.</span>
      </div>
    </form>
  );
}
