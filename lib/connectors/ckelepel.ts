import "server-only";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import {
  MAX_SEARCH_CANDIDATE_LIMIT,
  getCkelepelGate,
  getSearchLimits,
  type CkelepelGate,
} from "@/lib/env";
import { isSearchPostLanguage } from "@/lib/domain";
import { matchesPostLanguage } from "@/lib/post-language";
import { isWithinWibDateRange } from "@/lib/search-date-range";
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

const PACKAGE_NAME = "ckelepel-threads";
const DEFAULT_TIMEOUT_MS = 30_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type UnknownRecord = Record<string, unknown>;

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export type CkelepelSearchThreads = (
  query: string | string[],
  options?: Record<string, unknown>,
) => Promise<unknown>;

export type CkelepelModule = {
  searchThreads?: CkelepelSearchThreads;
};

export type CkelepelLoader = () => Promise<CkelepelModule>;

export type CkelepelConnectorOptions = {
  gate?: () => CkelepelGate;
  loader?: CkelepelLoader;
  packageAvailable?: () => boolean;
  timeoutMs?: number;
  now?: () => Date;
};

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requireFromProject(): NodeRequire {
  return createRequire(`${process.cwd()}/package.json`);
}

/** Checks whether the pinned package is resolvable without invoking it. */
export function isCkelepelPackageResolvable(): boolean {
  try {
    requireFromProject().resolve(PACKAGE_NAME);
    return true;
  } catch {
    return false;
  }
}

/**
 * Loads only the verified package entry point. The package is an optional
 * dependency; this loader is never called unless the fail-closed feature and
 * authorization gates are all satisfied.
 */
export async function loadCkelepelModule(): Promise<CkelepelModule> {
  const resolved = requireFromProject().resolve(PACKAGE_NAME);
  const loaded = (await import(
    /* webpackIgnore: true */ pathToFileURL(resolved).href
  )) as unknown;
  if (!isRecord(loaded)) return {};
  return loaded as CkelepelModule;
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function optionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function safeCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return Math.floor(value);
}

function asRecord(value: unknown): UnknownRecord | null {
  return isRecord(value) ? value : null;
}

function extractExternalId(row: UnknownRecord): string | null {
  const raw = row.id ?? row.code;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  return null;
}

function extractContent(row: UnknownRecord): string | null {
  const raw = optionalString(row.caption) ?? optionalString(row.text);
  return raw;
}

function extractAuthor(row: UnknownRecord): string | null {
  const user = asRecord(row.user);
  const author = asRecord(row.author);
  return (
    optionalString(user?.username) ??
    optionalString(author?.username) ??
    optionalString(row.username) ??
    null
  );
}

function extractPermalink(row: UnknownRecord): string | null {
  return safeHttpUrl(row.url) ?? safeHttpUrl(row.permalink);
}

function extractPublishedAt(row: UnknownRecord): string | null {
  const unix = row.taken_at;
  if (typeof unix === "number" && Number.isFinite(unix) && unix > 0) {
    const date = new Date(unix * 1000);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  const raw = row.published_at ?? row.timestamp;
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const date = new Date(raw > 10_000_000_000 ? raw : raw * 1000);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return null;
}

function extractEngagement(
  row: UnknownRecord,
): ConnectorPost["engagement"] | undefined {
  const metrics = asRecord(row.metrics) ?? {};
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

type NormalizeResult = {
  posts: ConnectorPost[];
  diagnostics: ConnectorDiagnostic[];
};

// The package falls back to the current epoch when a source post has no
// timestamp. Any timestamp stamped at or just after retrieval is treated as
// that fallback so we never present an invented timestamp as real.
const PACKAGE_FALLBACK_WINDOW_MS = 120_000;

function isPackageFallbackTimestamp(
  publishedAt: string,
  retrievedAt: string,
): boolean {
  const publishedMs = Date.parse(publishedAt);
  const retrievedMs = Date.parse(retrievedAt);
  if (Number.isNaN(publishedMs) || Number.isNaN(retrievedMs)) return false;
  return (
    publishedMs >= retrievedMs - 5_000 &&
    publishedMs <= retrievedMs + PACKAGE_FALLBACK_WINDOW_MS
  );
}

/**
 * Maps the verified Ckelepel package result shape to our normalized post
 * contract. Required fields (external id and content) are validated; optional
 * fields remain null when absent and are never invented. Malformed records are
 * skipped with a safe diagnostic that never echoes the raw payload.
 */
export function normalizeCkelepelResults(
  raw: unknown,
  retrievedAt: string,
): NormalizeResult {
  if (!isRecord(raw)) {
    throw new ConnectorError(
      "invalid_response",
      "The third-party Threads connector returned an unexpected response.",
    );
  }
  if (typeof raw.status === "string" && raw.status !== "ok") {
    throw new ConnectorError(
      "provider_error",
      "The third-party Threads connector could not complete the search.",
    );
  }
  if (!Array.isArray(raw.results)) {
    throw new ConnectorError(
      "invalid_response",
      "The third-party Threads connector returned an unexpected response.",
    );
  }

  const posts: ConnectorPost[] = [];
  const diagnostics: ConnectorDiagnostic[] = [];
  raw.results.forEach((value, index) => {
    if (!isRecord(value)) {
      diagnostics.push({
        code: "malformed_record",
        message: "Skipped a record that was not an object.",
        index,
      });
      return;
    }
    const externalPostId = extractExternalId(value);
    const content = extractContent(value);
    if (!externalPostId || !content) {
      diagnostics.push({
        code: "malformed_record",
        message: "Skipped a record missing a required id or post text.",
        index,
      });
      return;
    }
    const engagement = extractEngagement(value);
    const rawPublishedAt = extractPublishedAt(value);
    const publishedAt =
      rawPublishedAt && !isPackageFallbackTimestamp(rawPublishedAt, retrievedAt)
        ? rawPublishedAt
        : null;
    const post: ConnectorPost = {
      externalPostId,
      authorIdentifier: extractAuthor(value),
      content,
      permalink: extractPermalink(value),
      publishedAt,
      retrievedAt,
    };
    if (engagement) post.engagement = engagement;
    posts.push(post);
  });

  return { posts, diagnostics };
}

/**
 * Server-only adapter around the pinned `ckelepel-threads` package. Live
 * collection remains disabled unless the feature flag, authorization status,
 * and internal review reference are all configured. The package is never
 * loaded or called while the fail-closed gate is closed.
 */
export class CkelepelThreadsConnector extends AuthorizedDataConnector {
  readonly source = "ckelepel_threads" as const;
  readonly capabilities: ConnectorCapabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: true,
    requiresAccount: false,
    isLive: true,
    testData: false,
  };

  private readonly gate: () => CkelepelGate;
  private readonly loader: CkelepelLoader;
  private readonly packageAvailable: () => boolean;
  private readonly timeoutMs: number;
  private readonly now: () => Date;

  constructor(options: CkelepelConnectorOptions = {}) {
    super();
    this.gate = options.gate ?? getCkelepelGate;
    this.loader = options.loader ?? loadCkelepelModule;
    this.packageAvailable =
      options.packageAvailable ??
      (options.loader ? () => true : isCkelepelPackageResolvable);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.now = options.now ?? (() => new Date());
  }

  isConfigured(): boolean {
    return this.getStatus().available;
  }

  getStatus(): ConnectorStatus {
    const gate = this.gate();
    const base = {
      label: "Threads (ckelepel)",
      kind: "third_party_connector" as const,
      requiresAccount: false,
      testData: false,
    };
    if (gate.reason === "disabled") {
      return emptyConnectorStatus(this.source, {
        ...base,
        state: "disabled",
        available: false,
        message:
          "The third-party Threads connector is disabled on this deployment. No live collection runs.",
      });
    }
    if (gate.reason === "authorization_pending") {
      return emptyConnectorStatus(this.source, {
        ...base,
        state: "authorization_pending",
        available: false,
        message:
          "The third-party Threads connector is waiting for documented authorization and remains unavailable.",
      });
    }
    if (gate.reason === "review_reference_missing") {
      return emptyConnectorStatus(this.source, {
        ...base,
        state: "disabled",
        available: false,
        message:
          "The third-party Threads connector configuration is incomplete and remains unavailable.",
      });
    }
    if (!this.packageAvailable()) {
      return emptyConnectorStatus(this.source, {
        ...base,
        state: "unavailable",
        available: false,
        message:
          "The third-party Threads connector package is not installed on this server, so live search remains unavailable.",
      });
    }
    return emptyConnectorStatus(this.source, {
      ...base,
      state: "available",
      available: true,
      message:
        "Live public Threads search is enabled through ckelepel-threads. Searches retrieve public posts matching your keywords without connecting a Threads account.",
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    // Fail closed before resolving or invoking the external package.
    const gate = this.gate();
    if (gate.reason === "disabled") {
      throw new ConnectorError(
        "disabled",
        "The third-party Threads connector is disabled on this deployment.",
      );
    }
    if (gate.reason !== "enabled") {
      throw new ConnectorError(
        "not_authorized",
        gate.reason === "authorization_pending"
          ? "The third-party Threads connector is waiting for documented authorization and cannot run."
          : "The third-party Threads connector configuration is incomplete and cannot run.",
      );
    }

    const limits = getSearchLimits();
    const keywords = Array.isArray(input.keywords)
      ? input.keywords
          .map((keyword) => (typeof keyword === "string" ? keyword.trim() : ""))
          .filter(Boolean)
      : [];
    if (
      keywords.length === 0 ||
      keywords.length > limits.maxKeywords ||
      keywords.some((keyword) => keyword.length < 2 || keyword.length > 100)
    ) {
      throw new ConnectorError(
        "invalid_request",
        "The connector search keywords are invalid.",
      );
    }
    if (
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > MAX_SEARCH_CANDIDATE_LIMIT
    ) {
      throw new ConnectorError(
        "invalid_request",
        "The connector result limit is invalid.",
      );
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
          "The connector cursor is invalid.",
        );
      }
      cursorOffset = Number(input.cursor.trim());
      if (cursorOffset < 0 || cursorOffset >= MAX_SEARCH_CANDIDATE_LIMIT) {
        throw new ConnectorError(
          "invalid_request",
          "The connector cursor is out of range.",
        );
      }
    }
    if (
      (input.dateFrom && !isValidIsoDate(input.dateFrom)) ||
      (input.dateTo && !isValidIsoDate(input.dateTo)) ||
      (input.dateFrom && input.dateTo && input.dateFrom > input.dateTo)
    ) {
      throw new ConnectorError(
        "invalid_request",
        "The connector date range is invalid.",
      );
    }
    if (input.language !== undefined && !isSearchPostLanguage(input.language)) {
      throw new ConnectorError(
        "invalid_request",
        "The connector language filter is invalid.",
      );
    }

    let loadedModule: CkelepelModule;
    try {
      loadedModule = await this.loader();
    } catch {
      throw new ConnectorError(
        "not_configured",
        "The third-party Threads connector package is not installed on this server.",
      );
    }
    const searchThreads = loadedModule?.searchThreads;
    if (typeof searchThreads !== "function") {
      throw new ConnectorError(
        "not_configured",
        "The installed third-party Threads connector does not expose the verified search function.",
      );
    }

    const retrievedAt = this.now().toISOString();
    const hasDateFilter = Boolean(input.dateFrom || input.dateTo);
    const hasLanguageFilter = Boolean(
      input.language && input.language !== "all",
    );
    // The package has no server-side date or language filter, so fetch extra
    // candidates and filter them locally before applying the limit.
    const localFilterExtra =
      hasDateFilter || hasLanguageFilter
        ? Math.max(input.limit, input.limit * 3)
        : input.limit;
    const fetchLimit = Math.min(
      MAX_SEARCH_CANDIDATE_LIMIT,
      Math.max(cursorOffset + input.limit, cursorOffset + localFilterExtra),
    );
    const deadlineAt = Date.now() + this.timeoutMs;

    const invokeSearch = async (strict: boolean): Promise<unknown> => {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        throw new ConnectorError(
          "timeout",
          "The third-party Threads connector took too long to respond.",
        );
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          Promise.resolve().then(() =>
            searchThreads(keywords, {
              limit: fetchLimit,
              expand: true,
              strict,
            }),
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(
                new ConnectorError(
                  "timeout",
                  "The third-party Threads connector took too long to respond.",
                ),
              );
            }, remainingMs);
          }),
        ]);
      } catch (error) {
        if (error instanceof ConnectorError) throw error;
        throw new ConnectorError(
          "provider_error",
          "The third-party Threads connector could not complete the search.",
        );
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    const filterPosts = (posts: ConnectorPost[]): ConnectorPost[] =>
      dedupeConnectorPosts(posts)
        .posts.filter((post) =>
          isWithinWibDateRange(post.publishedAt, input.dateFrom, input.dateTo),
        )
        .filter((post) => matchesPostLanguage(post.content, input.language));

    // Strict matching protects precision, but when strict results are too few
    // to fill the requested page, fall back to the package's looser matcher
    // and merge both batches before dedupe/filtering. AI relevance filtering
    // still runs afterwards in the search service.
    const strictRaw = await invokeSearch(true);
    const strictNormalized = normalizeCkelepelResults(strictRaw, retrievedAt);
    const diagnostics = [...strictNormalized.diagnostics];
    const strictFilteredCount = filterPosts(strictNormalized.posts).length;
    const combinedPosts = [...strictNormalized.posts];
    if (strictFilteredCount < cursorOffset + input.limit) {
      const looseRaw = await invokeSearch(false);
      const looseNormalized = normalizeCkelepelResults(looseRaw, retrievedAt);
      diagnostics.push(...looseNormalized.diagnostics);
      combinedPosts.push(...looseNormalized.posts);
    }

    const deduped = dedupeConnectorPosts(combinedPosts);
    if (deduped.duplicates > 0) {
      diagnostics.push({
        code: "duplicate_record",
        message: `Merged ${deduped.duplicates} duplicate connector record${deduped.duplicates === 1 ? "" : "s"}.`,
      });
    }
    const dateFiltered = deduped.posts.filter((post) =>
      isWithinWibDateRange(post.publishedAt, input.dateFrom, input.dateTo),
    );
    const languageFiltered = dateFiltered.filter((post) =>
      matchesPostLanguage(post.content, input.language),
    );
    const posts = languageFiltered.slice(
      cursorOffset,
      cursorOffset + input.limit,
    );
    const hasMore = languageFiltered.length > cursorOffset + posts.length;
    return {
      posts,
      hasMore,
      ...(hasMore
        ? { nextCursor: String(cursorOffset + posts.length) }
        : {}),
      diagnostics: diagnostics.length > 0 ? diagnostics.slice(0, 20) : undefined,
      note:
        posts.length === 0
          ? hasLanguageFilter
            ? "The connector found no matching posts in the selected language. Try another language or broader keywords."
            : hasDateFilter
              ? "The connector found no matching posts in the selected date range. Try a wider range or broader keywords."
              : "The connector returned no matching posts. Try broader keywords."
          : undefined,
    };
  }
}
