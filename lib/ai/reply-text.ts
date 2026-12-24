import { PORTFOLIO_URL, THREADS_REPLY_MAX_CHARS } from "@/lib/site";

const PORTFOLIO_LINK_PATTERN =
  /https?:\/\/(?:www\.)?alfikriportfolio\.vercel\.app\/?/i;

function normalizeText(value: string): string {
  return value
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function appendWithinLimit(body: string, maxLength: number): string {
  const link = PORTFOLIO_URL;
  const suffix = `\n${link}`;
  if (body.length + suffix.length <= maxLength) {
    return body ? `${body}${suffix}` : link;
  }
  const available = maxLength - link.length - 2;
  if (available <= 0) return link.slice(0, maxLength);
  const trimmed = body
    .slice(0, available)
    .trimEnd()
    .replace(/[\s.,;:!?-]+$/, "");
  if (!trimmed) return link;
  return `${trimmed}…\n${link}`;
}

/**
 * Ensures a reply draft always contains the portfolio link exactly once,
 * normalized to its canonical URL, and stays within the Threads reply limit.
 * When the model omits the link, it is appended on a new line; when text and
 * link exceed the limit, body text is shortened first so the link survives.
 */
export function ensurePortfolioLink(
  content: string,
  maxLength: number = THREADS_REPLY_MAX_CHARS,
): string {
  const limit = Math.max(1, Math.floor(maxLength));
  const normalized = normalizeText(content);
  if (!PORTFOLIO_LINK_PATTERN.test(normalized)) {
    return appendWithinLimit(normalized, limit);
  }

  const globalPattern = new RegExp(PORTFOLIO_LINK_PATTERN.source, "gi");
  let canonical = normalized.replace(globalPattern, PORTFOLIO_URL);
  const firstIndex = canonical.indexOf(PORTFOLIO_URL);
  if (firstIndex !== -1) {
    const afterFirst = canonical
      .slice(firstIndex + PORTFOLIO_URL.length)
      .split(PORTFOLIO_URL)
      .join("");
    canonical = `${canonical.slice(0, firstIndex + PORTFOLIO_URL.length)}${afterFirst}`;
  }
  canonical = normalizeText(canonical);
  if (canonical.length <= limit) return canonical;

  const withoutLink = normalizeText(
    canonical.split(PORTFOLIO_URL).join(" "),
  ).replace(/\s+/g, " ");
  return appendWithinLimit(withoutLink, limit);
}

export function hasPortfolioLink(content: string): boolean {
  return PORTFOLIO_LINK_PATTERN.test(content);
}
