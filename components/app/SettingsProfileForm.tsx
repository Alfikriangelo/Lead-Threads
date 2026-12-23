"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import { IconAlert, IconCheck } from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  buttonSmallPrimary,
  hintClass,
  inputClass,
  labelClass,
} from "./ui";

export default function SettingsProfileForm({
  initialFullName,
}: {
  initialFullName: string;
}) {
  const router = useRouter();
  const [fullName, setFullName] = useState(initialFullName);
  const [savedName, setSavedName] = useState(initialFullName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const dirty = fullName.trim() !== savedName.trim();

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const trimmed = fullName.trim();
    if (trimmed.length < 2) {
      setError("Enter your full name.");
      return;
    }
    if (trimmed.length > 80) {
      setError("Keep your name under 80 characters.");
      return;
    }
    setError(null);
    setSaving(true);
    const result = await apiRequest<{ user: { fullName: string } }>(
      "/api/profile",
      { method: "PATCH", json: { fullName: trimmed } },
    );
    setSaving(false);
    if (!result.ok) {
      setError(result.error.message);
      return;
    }
    setFullName(result.data.user.fullName);
    setSavedName(result.data.user.fullName);
    setSaved(true);
    router.refresh();
  }

  return (
    <form className="mt-4 space-y-3.5" onSubmit={save} noValidate>
      {error ? (
        <div className={alertErrorClass} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {saved && !dirty ? (
        <div className={alertSuccessClass} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>Profile updated.</span>
        </div>
      ) : null}

      <div>
        <label htmlFor="settings-full-name" className={labelClass}>
          Full name
        </label>
        <input
          id="settings-full-name"
          name="fullName"
          type="text"
          value={fullName}
          onChange={(event) => {
            setFullName(event.target.value);
            setSaved(false);
          }}
          autoComplete="name"
          required
          minLength={2}
          maxLength={80}
          className={inputClass}
        />
        <p className={hintClass}>
          Shown in the workspace sidebar and used to personalize your dashboard
          greeting.
        </p>
      </div>

      <button
        type="submit"
        className={buttonSmallPrimary}
        disabled={saving || !dirty}
      >
        {saving ? "Saving..." : "Save profile"}
      </button>
    </form>
  );
}
