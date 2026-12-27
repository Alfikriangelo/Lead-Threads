import "server-only";
import { MAX_SEARCH_CANDIDATE_LIMIT, getSearchLimits } from "@/lib/env";
import { isSearchPostLanguage } from "@/lib/domain";
import { matchesPostLanguage } from "@/lib/post-language";
import { isWithinWibDateRange } from "@/lib/search-date-range";
import { collectQueryTerms, matchesQueryTerms } from "./query-terms";
import {
  AuthorizedDataConnector,
  ConnectorError,
  dedupeConnectorPosts,
  emptyConnectorStatus,
  type ConnectorCapabilities,
  type ConnectorDiagnostic,
  type ConnectorPost,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "./types";

const HOME_URL = "https://www.threads.com/";
const DEFAULT_TIMEOUT_MS = 30_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_HTML_SCAN_CHARS = 3_000_000;
const MAX_SCRIPT_JSON_ATTEMPTS = 250;

export const HOME_FEED_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
  "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
  "X-ASBD-ID": "129477",
  "X-IG-App-ID": "238260118697367",
};

type UnknownRecord = Record<string, unknown>;

export type HomeFeedBootstrap = {
  lsd?: string;
  fbDtsg?: string;
  jazoest?: string;
};

export type HomeFeedNormalizeResult = {
  posts: ConnectorPost[];
  diagnostics: ConnectorDiagnostic[];
  bootstrap: HomeFeedBootstrap;
};

export type ThreadsHomeFeedConnectorOptions = {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
  homeUrl?: string;
};

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function optionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function idString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Math.trunc(value));
  }
  return null;
}

function safeCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

function extractPublishedAt(row: UnknownRecord): string | null {
  const raw =
    row.taken_at ??
    row.taken_at_ms ??
    row.published_at ??
    row.timestamp ??
    row.created_at;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 10_000_000_000 ? raw : raw * 1000;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

function extractContent(row: UnknownRecord): string | null {
  const caption = row.caption;
  if (typeof caption === "string" && caption.trim()) return caption.trim();
  if (isRecord(caption)) {
    const text = optionalString(caption.text);
    if (text) return text;
  }
  return (
    optionalString(row.text) ??
    optionalString(row.caption_text) ??
    optionalString(row.message) ??
    null
  );
}

function extractAuthor(row: UnknownRecord): string | null {
  const user = isRecord(row.user)
    ? row.user
    : isRecord(row.author)
      ? row.author
      : isRecord(row.owner)
        ? row.owner
        : null;
  return (
    optionalString(user?.username) ??
    optionalString(row.username) ??
    optionalString(row.author_username) ??
    null
  );
}

function extractExternalId(row: UnknownRecord): string | null {
  return (
    idString(row.pk) ??
    idString(row.id) ??
    optionalString(row.code) ??
    idString(row.post_id)
  );
}

function extractPermalink(
  row: UnknownRecord,
  authorIdentifier: string | null,
): string | null {
  for (const candidate of [row.url, row.permalink, row.post_url]) {
    const value = optionalString(candidate);
    if (!value) continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" || url.protocol === "http:") {
        return url.toString();
      }
    } catch {
      // Ignore malformed candidate and try the next one.
    }
  }
  const code = optionalString(row.code);
  if (code && authorIdentifier) {
    return `https://www.threads.com/@${encodeURIComponent(authorIdentifier)}/post/${encodeURIComponent(code)}`;
  }
  return null;
}

function extractEngagement(
  row: UnknownRecord,
): ConnectorPost["engagement"] | undefined {
  const metrics = isRecord(row.metrics) ? row.metrics : {};
  const likes = safeCount(metrics.like_count ?? row.like_count);
  const replies = safeCount(metrics.reply_count ?? row.reply_count);
  const reposts = safeCount(metrics.repost_count ?? row.repost_count);
  const quotes = safeCount(metrics.quote_count ?? row.quote_count);
  const engagement = { likes, replies, reposts, quotes };
  const hasValue = Object.values(engagement).some(
    (value) => value !== undefined,
  );
  return hasValue ? engagement : undefined;
}

/** Normalizes one Threads web post row into the connector post contract. */
export function normalizeThreadsWebPost(
  row: UnknownRecord,
  retrievedAt: string,
): ConnectorPost | null {
  const externalPostId = extractExternalId(row);
  const content = extractContent(row);
  if (!externalPostId || !content) return null;
  const authorIdentifier = extractAuthor(row);
  const permalink = extractPermalink(row, authorIdentifier);
  const publishedAt = extractPublishedAt(row);
  const engagement = extractEngagement(row);
  const post: ConnectorPost = {
    externalPostId,
    authorIdentifier,
    content,
    permalink,
    publishedAt,
    retrievedAt,
  };
  if (engagement) post.engagement = engagement;
  return post;
}

function walkJson(value: unknown, visit: (row: UnknownRecord) => void): void {
  const stack: unknown[] = [value];
  const seen = new Set<unknown>();
  let guard = 0;
  while (stack.length > 0 && guard < 200_000) {
    guard += 1;
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (seen.has(current)) continue;
    seen.add(current);
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) {
        stack.push(current[index]);
      }
      continue;
    }
    const row = current as UnknownRecord;
    visit(row);
    const values = Object.values(row);
    for (let index = values.length - 1; index >= 0; index -= 1) {
      stack.push(values[index]);
    }
  }
}

/** Extracts JSON blobs embedded in HTML script tags without executing JS. */
export function extractJsonBlobsFromHtml(html: string): unknown[] {
  const blobs: unknown[] = [];
  if (!html) return blobs;
  const limited = html.slice(0, MAX_HTML_SCAN_CHARS);
  const scriptPattern = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  let attempts = 0;
  while ((match = scriptPattern.exec(limited))) {
    const content = match[1].trim();
    if (!content) continue;
    if (content.startsWith("{") || content.startsWith("[")) {
      try {
        blobs.push(JSON.parse(content));
        continue;
      } catch {
        // Fall through to balanced JSON extraction.
      }
    }
    attempts += 1;
    if (attempts > MAX_SCRIPT_JSON_ATTEMPTS) continue;
    // Embedded bootstrap scripts are JS with JSON objects inside. Scan for
    // balanced object/array literals and keep the ones JSON.parse accepts.
    let index = 0;
    let parsedInScript = 0;
    while (index < content.length && parsedInScript < 40) {
      const relativeStart = content.slice(index).search(/[\[{]/);
      if (relativeStart < 0) break;
      const start = index + relativeStart;
      const shifted = content.slice(start);
      const open = shifted[0];
      const close = open === "{" ? "}" : "]";
      let depth = 0;
      let inString = false;
      let escaped = false;
      let end = -1;
      for (let cursor = 0; cursor < shifted.length; cursor += 1) {
        const char = shifted[cursor];
        if (inString) {
          if (escaped) escaped = false;
          else if (char === "\\") escaped = true;
          else if (char === '"') inString = false;
          continue;
        }
        if (char === '"') {
          inString = true;
          continue;
        }
        if (char === open) depth += 1;
        else if (char === close) {
          depth -= 1;
          if (depth === 0) {
            end = cursor;
            break;
          }
        }
      }
      if (end > 0) {
        const candidate = shifted.slice(0, end + 1);
        try {
          blobs.push(JSON.parse(candidate));
          parsedInScript += 1;
        } catch {
          // Ignore non-JSON JS object literal.
        }
        index = start + end + 1;
      } else {
        index = start + 1;
      }
    }
  }
  return blobs;
}

function extractBootstrapToken(
  html: string,
  patterns: RegExp[],
): string | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

/** Reads public bootstrap tokens from the authenticated home page HTML. */
export function extractHomeFeedBootstrap(html: string): HomeFeedBootstrap {
  const lsd = extractBootstrapToken(html, [
    /"LSD",\[\],\{"token":"([^"]+)"/,
    /"lsd"\s*:\s*"([^"]+)"/,
    /name="lsd"\s+value="([^"]+)"/,
  ]);
  const fbDtsg = extractBootstrapToken(html, [
    /"DTSGInitialData",\[\],\{"token":"([^"]+)"/,
    /"DTSGDeleteToken",\[\],\{"token":"([^"]+)"/,
    /"fb_dtsg"\s*:\s*"([^"]+)"/,
    /name="fb_dtsg"\s+value="([^"]+)"/,
  ]);
  const jazoest = fbDtsg
    ? `2${Array.from(fbDtsg).reduce(
        (sum, char) => sum + char.charCodeAt(0),
        0,
      )}`
    : extractBootstrapToken(html, [/name="jazoest"\s+value="([^"]+)"/]);
  return { lsd, fbDtsg, jazoest };
}

/** Detects login walls, checkpoints, and anti-bot challenges in HTML. */
export function detectHomeFeedAuthOrChallenge(html: string): boolean {
  return (
    /checkpoint_title|checkpoint\/block|"checkpoint"\s*:/i.test(html) ||
    /"(?:captcha)"\s*:|captcha_required|challenge_required|challenge_submit/i.test(
      html,
    ) ||
    /loginAndSignupPage|"login_form"|name="password"/i.test(html)
  );
}

/**
 * Normalizes an authenticated Threads home-feed HTML response into our
 * connector post contract. The response shape is best-effort because no live
 * authenticated fixture is available; malformed records are skipped safely.
 */
export function normalizeHomeFeedHtml(
  html: string,
  retrievedAt: string,
): HomeFeedNormalizeResult {
  const diagnostics: ConnectorDiagnostic[] = [];
  const posts: ConnectorPost[] = [];
  const seen = new Set<string>();
  let inspected = 0;
  let malformed = 0;

  const blobs = extractJsonBlobsFromHtml(html);
  for (const blob of blobs) {
    walkJson(blob, (row) => {
      inspected += 1;
      const post = normalizeThreadsWebPost(row, retrievedAt);
      if (!post) return;
      if (seen.has(post.externalPostId)) return;
      seen.add(post.externalPostId);
      posts.push(post);
    });
  }

  if (inspected === 0) {
    diagnostics.push({
      code: "malformed_record",
      message: "No structured home-feed data was found in the response.",
    });
  } else if (posts.length === 0) {
    malformed = 1;
    diagnostics.push({
      code: "malformed_record",
      message: "Home-feed data was present but contained no usable posts.",
    });
  }
  void malformed;

  return {
    posts,
    diagnostics,
    bootstrap: extractHomeFeedBootstrap(html),
  };
}

/**
 * Owner-only direct HTTP connector for the authenticated Threads home feed.
 * It requires an explicitly decrypted per-user session cookie and server
 * authorization; it never reads THREADS_COOKIE/COOKIE/THREADS_COOKIES.
 */
export class ThreadsHomeFeedConnector extends AuthorizedDataConnector {
  readonly source = "threads_home_feed" as const;
  readonly capabilities: ConnectorCapabilities = {
    multiKeyword: true,
    dateFilters: true,
    // Snapshot offset pagination: each request refetches the current home
    // snapshot and slices it locally. There is no server-side deep cursor.
    pagination: true,
    requiresAccount: true,
    isLive: true,
    testData: false,
  };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly timeoutMs: number;
  private readonly homeUrl: string;

  constructor(options: ThreadsHomeFeedConnectorOptions = {}) {
    super();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.homeUrl = options.homeUrl ?? HOME_URL;
  }

  isConfigured(): boolean {
    return false;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Threads home feed",
      kind: "third_party_connector",
      state: "not_connected",
      available: false,
      requiresAccount: true,
      testData: false,
      message:
        "Save your Threads session cookie in Settings to supplement public Threads search with posts from your home feed.",
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    if (input.ownerAuthorized !== true) {
      throw new ConnectorError(
        "not_authorized",
        "Threads home feed is only available to the workspace owner.",
      );
    }
    const cookie = typeof input.cookie === "string" ? input.cookie.trim() : "";
    if (!cookie) {
      throw new ConnectorError(
        "not_connected",
        "Save your Threads session cookie in Settings to scrape your home feed.",
      );
    }

    const limits = getSearchLimits();
    const keywords = Array.isArray(input.keywords)
      ? input.keywords
          .map((keyword) => (typeof keyword === "string" ? keyword.trim() : ""))
          .filter(Boolean)
      : [];
    if (
      keywords.length > limits.maxKeywords ||
      keywords.some((keyword) => keyword.length < 2 || keyword.length > 100)
    ) {
      throw new ConnectorError("invalid_request", "Search keywords are invalid.");
    }
    if (
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > MAX_SEARCH_CANDIDATE_LIMIT
    ) {
      throw new ConnectorError("invalid_request", "Result limit is invalid.");
    }
    if (
      (input.dateFrom && !isValidIsoDate(input.dateFrom)) ||
      (input.dateTo && !isValidIsoDate(input.dateTo)) ||
      (input.dateFrom && input.dateTo && input.dateFrom > input.dateTo)
    ) {
      throw new ConnectorError("invalid_request", "Date range is invalid.");
    }
    if (input.language !== undefined && !isSearchPostLanguage(input.language)) {
      throw new ConnectorError("invalid_request", "Language filter is invalid.");
    }
    let cursorOffset = 0;
    if (input.cursor !== undefined) {
      if (
        typeof input.cursor !== "string" ||
        !/^\d+$/.test(input.cursor.trim()) ||
        !Number.isSafeInteger(Number(input.cursor.trim()))
      ) {
        throw new ConnectorError(
          "invalid_request",
          "Search pagination is invalid.",
        );
      }
      cursorOffset = Number(input.cursor.trim());
      if (cursorOffset < 0 || cursorOffset >= MAX_SEARCH_CANDIDATE_LIMIT) {
        throw new ConnectorError(
          "invalid_request",
          "Search pagination is out of range.",
        );
      }
    }

    const deadlineAt =
      input.deadlineAt !== undefined
        ? Math.min(Date.now() + this.timeoutMs, input.deadlineAt)
        : Date.now() + this.timeoutMs;
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new ConnectorError(
        "timeout",
        "Threads home feed took too long to respond. Please try again.",
      );
    }

    let response: Response;
    try {
      response = await this.fetchImpl(this.homeUrl, {
        method: "GET",
        headers: {
          ...HOME_FEED_HEADERS,
          Cookie: cookie,
        },
        cache: "no-store",
        redirect: "follow",
        signal: AbortSignal.timeout(remainingMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new ConnectorError(
          "timeout",
          "Threads home feed took too long to respond. Please try again.",
        );
      }
      throw new ConnectorError(
        "provider_error",
        "Could not reach Threads to load your home feed. Please try again.",
      );
    }

    if (response.status === 429) {
      throw new ConnectorError(
        "rate_limited",
        "Threads rate limit reached while loading your home feed. Please try again later.",
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new ConnectorError(
        "token_expired",
        "Your saved Threads session cookie was rejected. Save a fresh cookie in Settings.",
      );
    }
    if (!response.ok) {
      throw new ConnectorError(
        "provider_error",
        `Threads home feed could not be loaded (HTTP ${response.status}).`,
      );
    }

    let finalPath = "";
    try {
      finalPath = new URL(response.url).pathname.toLowerCase();
    } catch {
      finalPath = "";
    }
    if (finalPath.includes("/login") || finalPath.includes("/accounts/login")) {
      throw new ConnectorError(
        "token_expired",
        "Your saved Threads session cookie is no longer signed in. Save a fresh cookie in Settings.",
      );
    }

    let html: string;
    try {
      html = await response.text();
    } catch {
      throw new ConnectorError(
        "invalid_response",
        "Threads home feed returned an unreadable response.",
      );
    }

    if (detectHomeFeedAuthOrChallenge(html)) {
      throw new ConnectorError(
        "not_authorized",
        "Threads challenged the home-feed request or the session cookie is not signed in. Save a fresh cookie in Settings; public Threads search still works.",
      );
    }

    const retrievedAt = this.now().toISOString();
    const normalized = normalizeHomeFeedHtml(html, retrievedAt);
    const queryTerms = collectQueryTerms(keywords);
    const filtered = normalized.posts
      .filter((post) =>
        isWithinWibDateRange(post.publishedAt, input.dateFrom, input.dateTo),
      )
      .filter((post) => matchesPostLanguage(post.content, input.language))
      .filter((post) => matchesQueryTerms(post.content, queryTerms));
    const deduped = dedupeConnectorPosts(filtered);
    if (deduped.duplicates > 0) {
      normalized.diagnostics.push({
        code: "duplicate_record",
        message: `Merged ${deduped.duplicates} duplicate record${deduped.duplicates === 1 ? "" : "s"}.`,
      });
    }
    // No true server-side deep pagination is available from the HTML snapshot,
    // so each page is a bounded offset slice of the freshly loaded snapshot.
    const posts = deduped.posts.slice(cursorOffset, cursorOffset + input.limit);
    const hasMore = deduped.posts.length > cursorOffset + posts.length;
    const nextCursor = hasMore
      ? String(cursorOffset + posts.length)
      : undefined;
    const notes: string[] = [];
    if (cursorOffset > 0) {
      notes.push(
        "Home-feed pagination uses the current home-feed snapshot; newer posts may shift page boundaries.",
      );
    }
    if (posts.length === 0) {
      notes.push("No fresh posts were found in the Threads home feed.");
    }
    return {
      posts,
      hasMore,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      diagnostics:
        normalized.diagnostics.length > 0
          ? normalized.diagnostics.slice(0, 20)
          : undefined,
      note: notes.length > 0 ? notes.join(" ") : undefined,
    };
  }
}
