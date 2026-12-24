/**
 * Date-range helpers for the search form. Quick presets resolve to inclusive
 * YYYY-MM-DD dates in WIB (Asia/Jakarta) so they match the date fields and the
 * WIB timestamps shown elsewhere in the app.
 */

export type SearchDatePreset =
  | "any"
  | "24h"
  | "1w"
  | "1m"
  | "custom";

export type QuickSearchDatePreset = Exclude<
  SearchDatePreset,
  "any" | "custom"
>;

export const SEARCH_DATE_PRESET_OPTIONS: ReadonlyArray<{
  id: SearchDatePreset;
  label: string;
  title: string;
}> = [
  { id: "any", label: "Any time", title: "Any publish date" },
  {
    id: "24h",
    label: "24h",
    title: "Published in the last 24 hours",
  },
  { id: "1w", label: "1 week", title: "Published in the last week" },
  { id: "1m", label: "1 month", title: "Published in the last month" },
  {
    id: "custom",
    label: "Custom",
    title: "Set a custom range with the calendars",
  },
];

const wibDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Jakarta",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** Today's calendar date in Asia/Jakarta as YYYY-MM-DD. */
export function getWibDateString(now: Date = new Date()): string {
  const parts = wibDateFormatter.formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${year}-${month}-${day}`;
}

function parseIsoDate(date: string): [number, number, number] {
  const [year, month, day] = date.split("-").map(Number);
  return [year, month, day];
}

function formatUtcDate(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(
    date.getUTCDate(),
  )}`;
}

function shiftIsoDays(date: string, days: number): string {
  const [year, month, day] = parseIsoDate(date);
  return formatUtcDate(new Date(Date.UTC(year, month - 1, day + days)));
}

function shiftIsoMonths(date: string, months: number): string {
  const [year, month, day] = parseIsoDate(date);
  const targetIndex = month - 1 + months;
  const targetYear = year + Math.floor(targetIndex / 12);
  const targetMonth = ((targetIndex % 12) + 12) % 12;
  const lastDay = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  return formatUtcDate(
    new Date(Date.UTC(targetYear, targetMonth, Math.min(day, lastDay))),
  );
}

/** Resolves a quick date preset to inclusive WIB calendar dates. */
export function getQuickSearchDateRange(
  preset: QuickSearchDatePreset,
  now: Date = new Date(),
): { dateFrom: string; dateTo: string } {
  const today = getWibDateString(now);
  if (preset === "24h") {
    return { dateFrom: shiftIsoDays(today, -1), dateTo: today };
  }
  if (preset === "1w") {
    return { dateFrom: shiftIsoDays(today, -6), dateTo: today };
  }
  return { dateFrom: shiftIsoMonths(today, -1), dateTo: today };
}

/**
 * Checks whether a timestamp falls on an inclusive WIB calendar date range.
 * Timestamps without a valid date never match an active date filter.
 */
export function isWithinWibDateRange(
  publishedAt: string | null | undefined,
  dateFrom?: string,
  dateTo?: string,
): boolean {
  if (!dateFrom && !dateTo) return true;
  if (!publishedAt) return false;
  const date = new Date(publishedAt);
  if (Number.isNaN(date.getTime())) return false;
  const day = getWibDateString(date);
  if (dateFrom && day < dateFrom) return false;
  if (dateTo && day > dateTo) return false;
  return true;
}
