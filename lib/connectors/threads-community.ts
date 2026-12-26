import "server-only";
import { MAX_SEARCH_CANDIDATE_LIMIT, getSearchLimits } from "@/lib/env";
import {
  getThreadsCommunity,
  isSearchPostLanguage,
  isThreadsCommunityId,
  normalizeThreadsCommunityIds,
  type ThreadsCommunity,
  type ThreadsCommunityId,
} from "@/lib/domain";
import { matchesPostLanguage } from "@/lib/post-language";
import { isWithinWibDateRange } from "@/lib/search-date-range";
import {
  detectHomeFeedAuthOrChallenge,
  extractJsonBlobsFromHtml,
  HOME_FEED_HEADERS,
  normalizeThreadsWebPost,
} from "./threads-home-feed";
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

export const THREADS_COMMUNITY_SEARCH_URL = "https://www.threads.com/search";

const DEFAULT_TIMEOUT_MS = 30_000;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_COMMUNITY_KEYWORDS = 4;
const MAX_CONCURRENT_REQUESTS = 3;

type UnknownRecord = Record<string, unknown>;

export type CommunityPageInfo = {
  hasNextPage: boolean;
  endCursor: string | null;
};

export type CommunitySearchNormalizeResult = {
  posts: ConnectorPost[];
  diagnostics: ConnectorDiagnostic[];
  pageInfo: CommunityPageInfo | null;
};

export type ThreadsCommunityConnectorOptions = {
  fetchImpl?: typeof fetch;
  now?: () => Date;
  timeoutMs?: number;
};

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function resolveCommunity(
  community: Pick<ThreadsCommunity, "id" | "name"> | ThreadsCommunityId,
): ThreadsCommunity {
  const resolved =
    typeof community === "string" ? getThreadsCommunity(community) : community;
  if (!resolved || !isThreadsCommunityId(resolved.id)) {
    throw new ConnectorError(
      "invalid_request",
      "Threads Community selection is invalid.",
    );
  }
  return { id: resolved.id, name: resolved.name };
}

/** Builds the authenticated Threads search URL for one joined community. */
export function buildThreadsCommunitySearchUrl(
  community: Pick<ThreadsCommunity, "id" | "name"> | ThreadsCommunityId,
  query: string,
): string {
  const resolved = resolveCommunity(community);
  const url = new URL(THREADS_COMMUNITY_SEARCH_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("serp_type", "default");
  url.searchParams.set("community_tag_id", resolved.id);
  url.searchParams.set("community_tag_name", resolved.name);
  return url.toString();
}

/** Finds Threads searchResults payloads embedded in SSR script tags. */
function collectSearchResultsNodes(value: unknown): UnknownRecord[] {
  const found: UnknownRecord[] = [];
  const seenObjects = new Set<object>();
  const seenResults = new Set<object>();
  const stack: unknown[] = [value];
  let guard = 0;
  while (stack.length > 0 && guard < 200_000) {
    guard += 1;
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (seenObjects.has(current)) continue;
    seenObjects.add(current);
    if (Array.isArray(current)) {
      for (let index = current.length - 1; index >= 0; index -= 1) {
        stack.push(current[index]);
      }
      continue;
    }
    const record = current as UnknownRecord;
    const searchResults = record.searchResults;
    if (
      isRecord(searchResults) &&
      Array.isArray(searchResults.edges) &&
      !seenResults.has(searchResults)
    ) {
      seenResults.add(searchResults);
      found.push(searchResults);
    }
    const values = Object.values(record);
    for (let index = values.length - 1; index >= 0; index -= 1) {
      stack.push(values[index]);
    }
  }
  return found;
}

/**
 * Normalizes an authenticated Threads community search SSR response. Only the
 * `searchResults.edges[].node.thread.thread_items[].post` records are parsed so
 * nested caption metadata or other embedded posts are never double-counted.
 * The requested allowlisted community id is attached to every returned post
 * because Threads' nested tag_header id is not the query community id.
 */
export function normalizeCommunitySearchHtml(
  html: string,
  retrievedAt: string,
  communityId: ThreadsCommunityId,
): CommunitySearchNormalizeResult {
  if (!isThreadsCommunityId(communityId)) {
    throw new ConnectorError(
      "invalid_request",
      "Threads Community selection is invalid.",
    );
  }
  const diagnostics: ConnectorDiagnostic[] = [];
  const posts: ConnectorPost[] = [];
  const seen = new Set<string>();
  let pageInfo: CommunityPageInfo | null = null;

  const blobs = extractJsonBlobsFromHtml(html);
  const searchResultsNodes: UnknownRecord[] = [];
  for (const blob of blobs) {
    searchResultsNodes.push(...collectSearchResultsNodes(blob));
  }

  for (const searchResults of searchResultsNodes) {
    if (!pageInfo && isRecord(searchResults.page_info)) {
      pageInfo = {
        hasNextPage: searchResults.page_info.has_next_page === true,
        endCursor: optionalString(searchResults.page_info.end_cursor),
      };
    }
    const edges = Array.isArray(searchResults.edges)
      ? searchResults.edges
      : [];
    for (const edge of edges) {
      if (!isRecord(edge) || !isRecord(edge.node)) continue;
      const thread = edge.node.thread;
      if (!isRecord(thread)) continue;
      const threadItems = Array.isArray(thread.thread_items)
        ? thread.thread_items
        : [];
      for (const item of threadItems) {
        if (!isRecord(item) || !isRecord(item.post)) continue;
        const post = normalizeThreadsWebPost(item.post, retrievedAt);
        if (!post || seen.has(post.externalPostId)) continue;
        seen.add(post.externalPostId);
        post.communityId = communityId;
        posts.push(post);
      }
    }
  }

  if (searchResultsNodes.length === 0) {
    diagnostics.push({
      code: "malformed_record",
      message: "No structured community search data was found in the response.",
    });
  } else if (posts.length === 0) {
    diagnostics.push({
      code: "malformed_record",
      message: "Community search data was present but contained no usable posts.",
    });
  }

  return { posts, diagnostics, pageInfo };
}

type CommunityTask = {
  community: ThreadsCommunity;
  keyword: string;
};

type CommunityTaskOutcome =
  | { ok: true; result: CommunitySearchNormalizeResult }
  | { ok: false; error: unknown };

/**
 * Owner-only direct HTTP connector for searching the Threads Communities the
 * workspace owner has joined. It requires an explicitly decrypted owner cookie
 * and server-verified owner authorization, uses an allowlisted community id,
 * and never reads cookies from environment variables.
 */
export class ThreadsCommunityConnector extends AuthorizedDataConnector {
  readonly source = "ckelepel_threads" as const;
  readonly capabilities: ConnectorCapabilities = {
    multiKeyword: true,
    dateFilters: true,
    // Each request reads the current SSR snapshot and pages through it with a
    // bounded offset, matching the home-feed connector's snapshot pagination.
    pagination: true,
    requiresAccount: true,
    isLive: true,
    testData: false,
  };

  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly timeoutMs: number;

  constructor(options: ThreadsCommunityConnectorOptions = {}) {
    super();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    return false;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Threads Communities",
      kind: "third_party_connector",
      state: "not_connected",
      available: false,
      requiresAccount: true,
      testData: false,
      message:
        "Save your Threads session cookie in Settings to include posts from your joined Threads Communities.",
    });
  }

  private async fetchCommunityPage(input: {
    task: CommunityTask;
    cookie: string;
    retrievedAt: string;
    deadlineAt: number;
  }): Promise<CommunitySearchNormalizeResult> {
    const { task, cookie, retrievedAt, deadlineAt } = input;
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) {
      throw new ConnectorError(
        "timeout",
        "Threads Communities took too long to respond. Please try again.",
      );
    }
    const url = buildThreadsCommunitySearchUrl(task.community, task.keyword);
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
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
          "Threads Communities took too long to respond. Please try again.",
        );
      }
      throw new ConnectorError(
        "provider_error",
        "Could not reach Threads to load your Threads Communities. Please try again.",
      );
    }

    if (response.status === 429) {
      throw new ConnectorError(
        "rate_limited",
        "Threads rate limit reached while loading Threads Communities. Please try again later.",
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
        `Threads Communities could not be loaded (HTTP ${response.status}).`,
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
        "Threads Communities returned an unreadable response.",
      );
    }
    if (detectHomeFeedAuthOrChallenge(html)) {
      throw new ConnectorError(
        "not_authorized",
        "Threads challenged the community search request or the session cookie is not signed in. Save a fresh cookie in Settings; public Threads search still works.",
      );
    }
    return normalizeCommunitySearchHtml(
      html,
      retrievedAt,
      task.community.id,
    );
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    if (input.ownerAuthorized !== true) {
      throw new ConnectorError(
        "not_authorized",
        "Threads Communities are only available to the workspace owner.",
      );
    }
    const cookie = typeof input.cookie === "string" ? input.cookie.trim() : "";
    if (!cookie) {
      throw new ConnectorError(
        "not_connected",
        "Save your Threads session cookie in Settings to search Threads Communities.",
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
    if (
      !Array.isArray(input.communityIds) ||
      input.communityIds.length === 0 ||
      input.communityIds.some((id) => !isThreadsCommunityId(id))
    ) {
      throw new ConnectorError(
        "invalid_request",
        "Threads Community selection is invalid.",
      );
    }
    const communities = normalizeThreadsCommunityIds(input.communityIds)
      .map((id) => getThreadsCommunity(id))
      .filter((community): community is ThreadsCommunity => Boolean(community));
    if (communities.length === 0) {
      throw new ConnectorError(
        "invalid_request",
        "Threads Community selection is invalid.",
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
    if (deadlineAt - Date.now() <= 0) {
      throw new ConnectorError(
        "timeout",
        "Threads Communities took too long to respond. Please try again.",
      );
    }

    const retrievedAt = this.now().toISOString();
    const queryKeywords = keywords.slice(0, MAX_COMMUNITY_KEYWORDS);
    const tasks: CommunityTask[] = [];
    for (const keyword of queryKeywords) {
      for (const community of communities) {
        tasks.push({ community, keyword });
      }
    }
    const outcomes: CommunityTaskOutcome[] = new Array(tasks.length);
    let nextTaskIndex = 0;
    const worker = async () => {
      for (;;) {
        const index = nextTaskIndex;
        nextTaskIndex += 1;
        if (index >= tasks.length) return;
        try {
          const result = await this.fetchCommunityPage({
            task: tasks[index],
            cookie,
            retrievedAt,
            deadlineAt,
          });
          outcomes[index] = { ok: true, result };
        } catch (error) {
          outcomes[index] = { ok: false, error };
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(MAX_CONCURRENT_REQUESTS, tasks.length) },
        () => worker(),
      ),
    );

    const successes = outcomes.filter(
      (outcome): outcome is { ok: true; result: CommunitySearchNormalizeResult } =>
        outcome.ok,
    );
    const failures = outcomes
      .filter((outcome): outcome is { ok: false; error: unknown } => !outcome.ok)
      .map((outcome) => outcome.error);
    if (successes.length === 0) {
      const primary =
        failures.find(
          (error) =>
            error instanceof ConnectorError &&
            (error.code === "token_expired" || error.code === "not_authorized"),
        ) ??
        failures.find(
          (error) =>
            error instanceof ConnectorError && error.code === "rate_limited",
        ) ??
        failures[0];
      if (primary instanceof ConnectorError) throw primary;
      throw new ConnectorError(
        "provider_error",
        "Could not load Threads Communities. Please try again.",
      );
    }

    const notes: string[] = [];
    const diagnostics: ConnectorDiagnostic[] = [];
    if (failures.length > 0) {
      diagnostics.push({
        code: "partial_result",
        message: "Some Threads Community searches could not be loaded.",
      });
      const firstFailure = failures[0];
      const detail =
        firstFailure instanceof Error && firstFailure.message
          ? firstFailure.message.replace(/\s+/g, " ").trim().slice(0, 200)
          : "The community search could not be completed.";
      notes.push(`Some Threads Community searches were skipped: ${detail}`);
    }
    if (keywords.length > queryKeywords.length) {
      notes.push(
        `Only the first ${queryKeywords.length} keywords were sent to Threads Communities.`,
      );
    }

    const filtered: ConnectorPost[] = [];
    for (const success of successes) {
      diagnostics.push(...success.result.diagnostics);
      for (const post of success.result.posts) {
        if (!isWithinWibDateRange(post.publishedAt, input.dateFrom, input.dateTo)) {
          continue;
        }
        if (!matchesPostLanguage(post.content, input.language)) continue;
        filtered.push(post);
      }
    }
    const deduped = dedupeConnectorPosts(filtered);
    if (deduped.duplicates > 0) {
      diagnostics.push({
        code: "duplicate_record",
        message: `Merged ${deduped.duplicates} duplicate record${deduped.duplicates === 1 ? "" : "s"}.`,
      });
    }

    const posts = deduped.posts.slice(cursorOffset, cursorOffset + input.limit);
    const hasMore = deduped.posts.length > cursorOffset + posts.length;
    const nextCursor = hasMore
      ? String(cursorOffset + posts.length)
      : undefined;
    if (cursorOffset > 0) {
      notes.push(
        "Community pagination uses the current community search snapshot; newer posts may shift page boundaries.",
      );
    }
    if (posts.length === 0) {
      notes.push("No fresh posts were found in the selected Threads Communities.");
    }
    return {
      posts,
      hasMore,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      diagnostics:
        diagnostics.length > 0 ? diagnostics.slice(0, 20) : undefined,
      note: notes.length > 0 ? notes.join(" ") : undefined,
    };
  }
}
