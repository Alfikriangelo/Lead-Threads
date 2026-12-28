import {
  countPostLanguageMarkers,
  detectPostLanguage,
} from "@/lib/post-language";
import { PORTFOLIO_URL, THREADS_REPLY_MAX_CHARS } from "@/lib/site";

export type ReplyLanguage = "id" | "en";

const PORTFOLIO_LINK_PATTERN =
  /https?:\/\/(?:www\.)?alfikriportfolio\.vercel\.app\/?/i;

// Broader Indonesian cues used only when the marker detector cannot decide
// (short or neutral posts). Kept conservative so neutral tech posts default to
// English rather than an Indonesian reply.
const INDONESIAN_FALLBACK_CUE =
  /\b(yang|dan|untuk|dengan|saya|aku|kami|kita|butuh|membutuhkan|ingin|mau|pengen|tidak|gak|nggak|enggak|belum|bisa|ada|di|ke|dari|ini|itu|jasa|bisnis|usaha|toko|harga|biaya|pembuatan|bikin|buat|rekomendasi|cari|mencari|lowongan|loker|kirim|dong|kak|min|nya)\b/i;

const INDONESIAN_REPLY_CUE =
  /\b(?:halo|hai|kak|kakak|kebetulan|saya|aku|kami|bisa|bantu|bikinin|bikinkan|buatkan|buatin|sesuai|kebutuhan|tertarik|boleh|ngobrol|santai|untuk|dengan|yang|dan|atau|cuma|saja|dulu)\b/i;

const ENGLISH_REPLY_CUE =
  /\b(?:hi|hello|hey|i can help|i'd be happy|i would be happy|happy to help|feel free to dm|let me know|reach out|your business|sounds good|glad to help)\b/i;

/**
 * Resolves the language a reply must be written in, mirroring the post.
 * English and Indonesian posts map directly; short neutral posts fall back to
 * English unless they contain clear Indonesian cues.
 */
export function replyLanguageForPost(content: string): ReplyLanguage {
  const detected = detectPostLanguage(content);
  if (detected === "id") return "id";
  if (detected === "en") return "en";
  return INDONESIAN_FALLBACK_CUE.test(content) ? "id" : "en";
}

function stripReplyBoilerplate(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/@[a-z0-9._]+/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Checks that a generated reply is written in the post's language. Posts in
 * English must never receive an Indonesian draft (and vice versa), even if the
 * model copied the wrong reference example.
 */
export function replyMatchesPostLanguage(
  content: string,
  reply: string,
): boolean {
  const target = replyLanguageForPost(content);
  const cleanReply = stripReplyBoilerplate(reply);
  const { indonesian, english } = countPostLanguageMarkers(cleanReply);
  if (target === "en") {
    if (INDONESIAN_REPLY_CUE.test(cleanReply)) return false;
    if (indonesian > 0 && indonesian >= english) return false;
    return true;
  }
  if (ENGLISH_REPLY_CUE.test(cleanReply)) return false;
  if (english > 0 && english >= indonesian) return false;
  return true;
}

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
