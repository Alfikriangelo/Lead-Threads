"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  CONTENT_REGION_OPTIONS,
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
  buttonPrimary,
  hintClass,
  labelClass,
  selectClass,
  textareaClass,
  badgeBase,
} from "./ui";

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
    const payload: ContentSettingsInput = {
      enabled,
      autoPublish,
      region,
      language: language === "id" ? "id" : "en",
      topicFocus: topicFocus.trim(),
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
        ? payload.autoPublish
          ? "Saved. Two tech posts per WIB day will be generated and auto-published at the selected hours."
          : "Saved. Drafts will be generated before each slot so you can review and approve them."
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

      <div className="grid gap-4 sm:grid-cols-2">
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
            checked={autoPublish}
            disabled={!available || !enabled}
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
              Off: drafts wait for approval. Publishing stays idempotent per
              slot and never fires late after the catch-up window.
            </span>
          </span>
        </label>
      </div>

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
            use curated tech topics automatically.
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
            <option value="en">English</option>
            <option value="id">Bahasa Indonesia</option>
          </select>
          <p className={hintClass}>
            Posts rotate tech pillars and formats such as tips, explainers, and
            tools/workflows without hard-selling.
          </p>
        </div>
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
          Nudges the AI writer toward your niche while keeping topics varied.
        </p>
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
