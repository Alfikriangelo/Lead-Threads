import { isThreadsConfigured } from "@/lib/env";
import { matchesPostLanguage } from "@/lib/post-language";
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

const GRAPH_BASE = "https://graph.threads.com";
const REQUEST_TIMEOUT_MS = 20_000;
const KEYWORD_SEARCH_FIELDS =
  "id,text,media_type,permalink,timestamp,username";
// Text reply containers can briefly return code 24 / subcode 4279009 while
// Meta finishes preparing them. Retry only this known transient publish error.
const CONTAINER_NOT_READY_SUBCODE = 4279009;
const PUBLISH_RETRY_DELAYS_MS = [1_000, 2_000, 3_000, 4_000, 5_000] as const;

/**
 * Recognizes stored Threads errors that cannot succeed on retry because the
 * target post or its media ID is permanently unavailable. Used to clear stale
 * dead-lettered reply jobs left behind before permanent failures were skipped.
 */
export function isPermanentThreadsReplyError(message: string | null | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes("the requested resource does not exist") ||
    lower.includes("no longer available to reply") ||
    lower.includes("did not return a media id") ||
    lower.includes("missing a valid public permalink") ||
    lower.includes("http 404") ||
    lower.includes("http 400")
  );
}

type GraphErrorPayload = {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    type?: string;
  };
  error_message?: string;
  code?: number;
};

function toUnixSeconds(date: string, endOfDay: boolean): number {
  // Date filters use inclusive WIB calendar dates (UTC+7, no DST).
  const suffix = endOfDay
    ? "T23:59:59.999+07:00"
    : "T00:00:00.000+07:00";
  return Math.floor(Date.parse(`${date}${suffix}`) / 1000);
}

function cleanMessage(message: string | undefined, fallback: string): string {
  const value = (message ?? "").replace(/\s+/g, " ").trim();
  if (!value) return fallback;
  return value.length > 180 ? `${value.slice(0, 177)}...` : value;
}

type ThreadsErrorAction = "search" | "publish" | "replies";

function classifyThreadsError(
  status: number,
  payload: GraphErrorPayload | null,
  action: ThreadsErrorAction = "search",
): ConnectorError {
  const code = payload?.error?.code ?? payload?.code;
  if (
    status === 429 ||
    (typeof code === "number" && [4, 17, 32, 613].includes(code))
  ) {
    return new ConnectorError(
      "rate_limited",
      action === "publish"
        ? "Threads rate limit reached. Wait a few minutes before sending again."
        : action === "replies"
          ? "Threads rate limit reached. Wait a few minutes before checking replies again."
          : "Threads rate limit reached. Wait a few minutes before searching again.",
    );
  }
  if (code === 190 || status === 401) {
    return new ConnectorError(
      "token_expired",
      "Your Threads connection has expired. Reconnect Threads in Settings.",
    );
  }
  if (status === 403 || code === 10 || code === 200) {
    return new ConnectorError(
      "not_authorized",
      action === "publish"
        ? "Your Threads connection is not allowed to publish replies. Reconnect Threads in Settings and approve reply publishing permission."
        : action === "replies"
          ? "Your Threads connection is missing permission to read replies. Reconnect Threads in Settings and approve reply reading permission."
          : "Your Threads connection is missing permission for this request. Reconnect Threads in Settings and approve the requested permissions.",
    );
  }
  const rawMessage = payload?.error?.message ?? payload?.error_message ?? "";
  const rawLower = rawMessage.toLowerCase();
  const resourceMissing =
    code === 24 ||
    rawLower.includes("requested resource does not exist") ||
    rawLower.includes("does not exist") ||
    rawLower.includes("not found");
  if (
    resourceMissing &&
    (action === "publish" || action === "replies")
  ) {
    return new ConnectorError(
      "provider_error",
      "This Threads post is no longer available to reply to. It may have been deleted, is private, or replies are restricted. Copy the reply and post it manually.",
      { permanent: true },
    );
  }
  return new ConnectorError(
    "provider_error",
    cleanMessage(
      rawMessage,
      action === "publish"
        ? "Threads could not send this reply right now. Please try again."
        : action === "replies"
          ? "Threads could not check this post's replies right now. Please try again."
          : "Threads could not complete this request right now. Please try again.",
    ),
  );
}

async function readJson(
  response: Response,
): Promise<Record<string, unknown> | null> {
  try {
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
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

function threadsPostTargetFromPermalink(
  permalink: string | null,
): { url: string; shortcode: string } | null {
  const safe = safeHttpUrl(permalink);
  if (!safe) return null;
  let parsed: URL;
  try {
    parsed = new URL(safe);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host !== "threads.com" &&
    host !== "www.threads.com" &&
    host !== "threads.net" &&
    host !== "www.threads.net"
  ) {
    return null;
  }
  const match = /\/(?:@[^/]+\/post|t)\/([A-Za-z0-9_-]+)/.exec(parsed.pathname);
  if (!match) return null;
  return { url: parsed.toString(), shortcode: match[1] };
}

/**
 * Sources whose stored post ID is the Threads web `pk`/code rather than the
 * Graph API media ID required by `reply_to_id`. Their public permalink is
 * resolved to the Graph API media ID before checking comments or publishing.
 */
export function canResolveThreadsReplyTargetFromPermalink(
  permalink: string | null,
): boolean {
  return Boolean(threadsPostTargetFromPermalink(permalink));
}

export function requiresThreadsPermalinkResolution(source: string): boolean {
  return source === "ckelepel_threads" || source === "threads_home_feed";
}

const THREADS_MEDIA_ID_PATTERN = /^\d{10,25}$/;

function findMediaIdInJsonValue(
  value: unknown,
  shortcode: string,
): string | null {
  if (!value || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findMediaIdInJsonValue(item, shortcode);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  if (record.code === shortcode && typeof record.fbid === "string") {
    if (THREADS_MEDIA_ID_PATTERN.test(record.fbid)) return record.fbid;
  }
  for (const child of Object.values(record)) {
    const found = findMediaIdInJsonValue(child, shortcode);
    if (found) return found;
  }
  return null;
}

/**
 * Threads embeds the post page payload as JSON script tags. Videos can place
 * many kilobytes of manifest data between the post code and its media ID, so
 * parse the containing script and locate the matching post object first.
 */
function findMediaIdInJsonScript(
  html: string,
  shortcode: string,
): string | null {
  const marker = `"code":${JSON.stringify(shortcode)}`;
  let index = html.indexOf(marker);
  while (index >= 0) {
    const scriptStart = html.lastIndexOf("<script", index);
    const openEnd =
      scriptStart >= 0 ? html.indexOf(">", scriptStart) : -1;
    const scriptEnd =
      openEnd >= 0 ? html.indexOf("</script>", openEnd) : -1;
    if (scriptStart >= 0 && openEnd >= 0 && scriptEnd > index) {
      const body = html.slice(openEnd + 1, scriptEnd);
      try {
        const parsed: unknown = JSON.parse(body);
        const found = findMediaIdInJsonValue(parsed, shortcode);
        if (found) return found;
      } catch {
        // Not a standalone JSON script; try the next occurrence.
      }
    }
    index = html.indexOf(marker, index + marker.length);
  }
  return null;
}

/**
 * The ckclepel package exposes the Threads web `pk`, while the Meta reply API
 * requires the Graph API media ID (`fbid`). Extract the media ID nearest to the
 * matching post code from the public post HTML.
 */
export function extractThreadsMediaIdFromHtml(
  html: string,
  shortcode: string,
): string | null {
  const fromJson = findMediaIdInJsonScript(html, shortcode);
  if (fromJson) return fromJson;

  const marker = `"code":${JSON.stringify(shortcode)}`;
  const lookahead = 50_000;
  let index = html.indexOf(marker);
  while (index >= 0) {
    const start = index + marker.length;
    const nextMarker = html.indexOf('"code":', start);
    const end = Math.min(
      html.length,
      start + lookahead,
      nextMarker >= 0 ? nextMarker : html.length,
    );
    const match = /"fbid":"?(\d{10,25})"?/.exec(html.slice(start, end));
    if (match) return match[1];
    index = html.indexOf(marker, start);
  }
  return null;
}

const THREADS_PAGE_HEADERS: Record<string, string> = {
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
  Pragma: "no-cache",
  "Sec-Fetch-Dest": "document",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "none",
  "Sec-Fetch-User": "?1",
  "Upgrade-Insecure-Requests": "1",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

const DEFAULT_THREADS_MEDIA_ID_ATTEMPTS = 3;
const DEFAULT_THREADS_MEDIA_ID_RETRY_DELAY_MS = 400;

/**
 * Resolves the ID to use as `reply_to_id` for a stored post. Meta Threads API
 * posts already carry a Graph API media ID; ckclepel and home-feed posts carry
 * the Threads web `pk`/code and must be mapped through their public permalink.
 * Transient network, 429/5xx, and missing-ID responses are retried with spaced
 * attempts and browser-like headers (never an Authorization header).
 */
export async function resolveThreadsReplyTargetId(
  input: {
    source: string;
    externalPostId: string;
    permalink: string | null;
  },
  deps: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    attempts?: number;
    retryDelayMs?: number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<string> {
  if (!requiresThreadsPermalinkResolution(input.source)) {
    return input.externalPostId;
  }

  const target = threadsPostTargetFromPermalink(input.permalink);
  if (!target) {
    throw new ConnectorError(
      "provider_error",
      "This Threads post is missing a valid public permalink, so its Threads media ID could not be resolved. Copy the reply and post it yourself.",
      { permanent: true },
    );
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 15_000;
  const attempts = Math.max(
    1,
    Math.floor(deps.attempts ?? DEFAULT_THREADS_MEDIA_ID_ATTEMPTS),
  );
  const retryDelayMs = Math.max(
    0,
    Math.floor(deps.retryDelayMs ?? DEFAULT_THREADS_MEDIA_ID_RETRY_DELAY_MS),
  );
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const overallDeadlineMs = Date.now() + Math.max(1, timeoutMs);

  const waitBeforeRetry = async (attemptIndex: number): Promise<boolean> => {
    const remainingMs = overallDeadlineMs - Date.now();
    if (remainingMs <= 0) return false;
    const delayMs = Math.min(remainingMs, retryDelayMs * (attemptIndex + 1));
    if (delayMs > 0) await sleep(delayMs);
    return overallDeadlineMs - Date.now() > 0;
  };

  let lastError: ConnectorError | null = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const remainingMs = overallDeadlineMs - Date.now();
    if (remainingMs <= 0) break;
    const attemptTimeoutMs = Math.max(1, Math.min(8_000, remainingMs));
    let response: Response;
    try {
      response = await fetchImpl(target.url, {
        method: "GET",
        headers: THREADS_PAGE_HEADERS,
        cache: "no-store",
        redirect: "follow",
        signal: AbortSignal.timeout(attemptTimeoutMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      lastError =
        name === "TimeoutError" || name === "AbortError"
          ? new ConnectorError(
              "timeout",
              "Threads took too long to verify this post. Please try again.",
            )
          : new ConnectorError(
              "provider_error",
              "Could not reach Threads to verify this post. Please try again.",
            );
      if (attempt < attempts - 1 && (await waitBeforeRetry(attempt))) continue;
      throw lastError;
    }

    if (!response.ok) {
      const status = response.status;
      const transient = status === 429 || status === 408 || status >= 500;
      lastError =
        status === 429
          ? new ConnectorError(
              "rate_limited",
              "Threads rate limit reached. Wait a few minutes before sending again.",
            )
          : new ConnectorError(
              "provider_error",
              `Threads could not verify this post (HTTP ${status}). Please try again.`,
              { permanent: !transient },
            );
      if (transient && attempt < attempts - 1 && (await waitBeforeRetry(attempt))) {
        continue;
      }
      throw lastError;
    }

    let html: string;
    try {
      html = await response.text();
    } catch {
      lastError = new ConnectorError(
        "provider_error",
        "Threads could not verify this post. Please try again.",
      );
      if (attempt < attempts - 1 && (await waitBeforeRetry(attempt))) continue;
      throw lastError;
    }
    const mediaId = extractThreadsMediaIdFromHtml(html, target.shortcode);
    if (mediaId) return mediaId;
    lastError = new ConnectorError(
      "provider_error",
      "Threads did not return a media ID for this post. Copy the reply and post it yourself.",
      { permanent: true },
    );
    if (attempt < attempts - 1 && (await waitBeforeRetry(attempt))) continue;
    throw lastError;
  }

  throw (
    lastError ??
    new ConnectorError(
      "timeout",
      "Threads took too long to verify this post. Please try again.",
    )
  );
}

async function searchOneKeyword(
  keyword: string,
  input: ConnectorSearchInput,
  accessToken: string,
): Promise<{ rows: unknown[] }> {
  const params = new URLSearchParams({
    q: keyword,
    search_type: "RECENT",
    search_mode: "KEYWORD",
    limit: String(Math.min(Math.max(input.limit, 1), 100)),
    fields: KEYWORD_SEARCH_FIELDS,
  });
  if (input.dateFrom) {
    params.set("since", String(toUnixSeconds(input.dateFrom, false)));
  }
  if (input.dateTo) {
    // Meta rejects `until` timestamps later than its current clock, which
    // happens when the range ends today (end of day in WIB is still future).
    const endOfDay = toUnixSeconds(input.dateTo, true);
    const nowSeconds = Math.floor(Date.now() / 1000);
    params.set("until", String(Math.min(endOfDay, nowSeconds)));
  }

  const remainingMs =
    input.deadlineAt === undefined
      ? REQUEST_TIMEOUT_MS
      : Math.min(REQUEST_TIMEOUT_MS, input.deadlineAt - Date.now());
  if (remainingMs <= 0) {
    throw new ConnectorError(
      "timeout",
      "Threads took too long to respond. Please try again.",
    );
  }

  let response: Response;
  try {
    response = await fetch(
      `${GRAPH_BASE}/v1.0/keyword_search?${params.toString()}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(remainingMs),
      },
    );
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new ConnectorError(
        "timeout",
        "Threads took too long to respond. Please try again.",
      );
    }
    throw new ConnectorError(
      "provider_error",
      "Could not reach Threads. Check your connection and try again.",
    );
  }

  const payload = (await readJson(response)) as
    | (GraphErrorPayload & { data?: unknown })
    | null;

  if (!response.ok) {
    throw classifyThreadsError(response.status, payload);
  }
  if (payload && (payload.error || payload.error_message)) {
    throw classifyThreadsError(response.status, payload);
  }

  return { rows: Array.isArray(payload?.data) ? payload.data : [] };
}

export type PublishThreadsReplyInput = {
  threadsUserId: string;
  accessToken: string;
  text: string;
  replyToId: string;
};

export type PublishThreadsReplyResult = {
  remoteReplyId: string;
};

export type PublishThreadsReplyOptions = {
  /** Test-only override for the delays between container-prepare retries. */
  retryDelaysMs?: readonly number[];
  /** Absolute epoch-ms deadline; no request or retry wait may cross it. */
  deadlineAt?: number;
};

type GraphPostPayload = GraphErrorPayload & { id?: unknown };

function isContainerNotReadyError(payload: GraphPostPayload | null): boolean {
  const code = payload?.error?.code ?? payload?.code;
  const subcode = payload?.error?.error_subcode;
  const message = (
    payload?.error?.message ??
    payload?.error_message ??
    ""
  ).toLowerCase();
  return (
    code === 24 ||
    subcode === CONTAINER_NOT_READY_SUBCODE ||
    message.includes("requested resource does not exist") ||
    message.includes("not ready") ||
    message.includes("try again in a few seconds")
  );
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type PostGraphFormOptions = {
  retryContainerNotReady?: boolean;
  retryDelaysMs?: readonly number[];
  deadlineAt?: number;
};

async function postGraphForm(
  path: string,
  accessToken: string,
  params: Record<string, string>,
  options: PostGraphFormOptions = {},
): Promise<GraphPostPayload> {
  const retryDelays = options.retryContainerNotReady
    ? (options.retryDelaysMs ?? PUBLISH_RETRY_DELAYS_MS)
    : [];

  for (let attempt = 0; ; attempt += 1) {
    const remainingMs =
      options.deadlineAt === undefined
        ? REQUEST_TIMEOUT_MS
        : Math.min(REQUEST_TIMEOUT_MS, options.deadlineAt - Date.now());
    if (remainingMs <= 0) {
      throw new ConnectorError(
        "timeout",
        "Threads took too long to respond. Please try again.",
      );
    }
    let response: Response;
    try {
      response = await fetch(`${GRAPH_BASE}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(params).toString(),
        cache: "no-store",
        signal: AbortSignal.timeout(remainingMs),
      });
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new ConnectorError(
          "timeout",
          "Threads took too long to respond. Please try again.",
        );
      }
      throw new ConnectorError(
        "provider_error",
        "Could not reach Threads. Check your connection and try again.",
      );
    }

    const payload = (await readJson(response)) as GraphPostPayload | null;
    const failed =
      !response.ok || Boolean(payload?.error || payload?.error_message);
    if (!failed) return payload ?? {};

    if (options.retryContainerNotReady && isContainerNotReadyError(payload)) {
      if (attempt < retryDelays.length) {
        const delay = retryDelays[attempt];
        if (
          options.deadlineAt !== undefined &&
          Date.now() + delay >= options.deadlineAt
        ) {
          throw new ConnectorError(
            "timeout",
            "Threads took too long to prepare this reply. Please try again in a few seconds.",
          );
        }
        await wait(delay);
        continue;
      }
      throw new ConnectorError(
        "provider_error",
        "Threads took too long to prepare this reply. Please try again in a few seconds.",
      );
    }
    throw classifyThreadsError(response.status, payload, "publish");
  }
}

/**
 * Publishes a text reply to an existing Threads post in two steps: create a
 * text container with `reply_to_id`, then publish that container. Requires a
 * Threads access token with the `threads_content_publish` permission.
 */
export async function publishThreadsReply(
  input: PublishThreadsReplyInput,
  options: PublishThreadsReplyOptions = {},
): Promise<PublishThreadsReplyResult> {
  const userId = encodeURIComponent(input.threadsUserId);
  const container = await postGraphForm(
    `/v1.0/${userId}/threads`,
    input.accessToken,
    {
      media_type: "TEXT",
      text: input.text,
      reply_to_id: input.replyToId,
    },
    { deadlineAt: options.deadlineAt },
  );
  const creationId =
    typeof container.id === "string" ? container.id.trim() : "";
  if (!creationId) {
    throw new ConnectorError(
      "invalid_response",
      "Threads did not return a draft id for this reply. Please try again.",
    );
  }

  const published = await postGraphForm(
    `/v1.0/${userId}/threads_publish`,
    input.accessToken,
    { creation_id: creationId },
    {
      retryContainerNotReady: true,
      retryDelaysMs: options.retryDelaysMs,
      deadlineAt: options.deadlineAt,
    },
  );
  const remoteReplyId =
    typeof published.id === "string" ? published.id.trim() : "";
  if (!remoteReplyId) {
    throw new ConnectorError(
      "invalid_response",
      "Threads did not confirm the published reply. Check your Threads profile before trying again.",
    );
  }
  return { remoteReplyId };
}

const CONVERSATION_REPLY_FIELDS = "id,username,is_reply,is_reply_owned_by_me";
const CONVERSATION_DEFAULT_PAGE_LIMIT = 50;
const CONVERSATION_DEFAULT_MAX_PAGES = 4;

function normalizeThreadsUsername(value: unknown): string {
  return typeof value === "string"
    ? value.trim().replace(/^@+/, "").toLowerCase()
    : "";
}

export type ThreadsConversationCheckInput = {
  /** Graph API media ID (threads post id) to inspect. */
  mediaId: string;
  accessToken: string;
  /** Connected account username, matched case-insensitively as a fallback. */
  username?: string | null;
  /** Absolute epoch-ms deadline for the read requests. */
  deadlineAt?: number;
  pageLimit?: number;
  maxPages?: number;
  fetchImpl?: typeof fetch;
};

/**
 * Returns true when the connected Threads account already replied somewhere in
 * the post's conversation. Uses `is_reply_owned_by_me` from the Meta API and
 * falls back to matching the connected username. Requires the token to grant
 * `threads_read_replies`; callers decide how to fail closed on errors.
 */
export async function hasOwnThreadsReplyInConversation(
  input: ThreadsConversationCheckInput,
): Promise<boolean> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const mediaId = input.mediaId.trim();
  if (!mediaId) {
    throw new ConnectorError(
      "invalid_request",
      "This post is missing a Threads media ID, so its replies could not be checked.",
    );
  }
  const targetUsername = normalizeThreadsUsername(input.username);
  const pageLimit = Math.min(
    100,
    Math.max(1, Math.floor(input.pageLimit ?? CONVERSATION_DEFAULT_PAGE_LIMIT)),
  );
  const maxPages = Math.max(
    1,
    Math.floor(input.maxPages ?? CONVERSATION_DEFAULT_MAX_PAGES),
  );
  const seenCursors = new Set<string>();
  let after: string | null = null;

  for (let page = 0; page < maxPages; page += 1) {
    const remainingMs =
      input.deadlineAt === undefined
        ? REQUEST_TIMEOUT_MS
        : Math.min(REQUEST_TIMEOUT_MS, input.deadlineAt - Date.now());
    if (remainingMs <= 0) {
      throw new ConnectorError(
        "timeout",
        "Threads took too long to check this post's replies. Please try again.",
      );
    }
    const params = new URLSearchParams({
      fields: CONVERSATION_REPLY_FIELDS,
      reverse: "true",
      limit: String(pageLimit),
    });
    if (after) params.set("after", after);

    let response: Response;
    try {
      response = await fetchImpl(
        `${GRAPH_BASE}/v1.0/${encodeURIComponent(mediaId)}/conversation?${params.toString()}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${input.accessToken}`,
            Accept: "application/json",
          },
          cache: "no-store",
          signal: AbortSignal.timeout(remainingMs),
        },
      );
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") {
        throw new ConnectorError(
          "timeout",
          "Threads took too long to check this post's replies. Please try again.",
        );
      }
      throw new ConnectorError(
        "provider_error",
        "Could not reach Threads to check this post's replies. Please try again.",
      );
    }

    const payload = (await readJson(response)) as
      | (GraphErrorPayload & {
          data?: unknown;
          paging?: { cursors?: { after?: unknown } };
        })
      | null;
    if (!response.ok || payload?.error || payload?.error_message) {
      throw classifyThreadsError(response.status, payload, "replies");
    }
    const rows = Array.isArray(payload?.data) ? payload.data : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const item = row as Record<string, unknown>;
      if (item.is_reply_owned_by_me === true) return true;
      if (
        targetUsername &&
        normalizeThreadsUsername(item.username) === targetUsername
      ) {
        return true;
      }
    }
    const nextCursor =
      typeof payload?.paging?.cursors?.after === "string"
        ? payload.paging.cursors.after.trim()
        : "";
    if (!nextCursor || rows.length === 0 || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    after = nextCursor;
  }
  return false;
}

/**
 * Threads Keyword Search connector. Uses the user's own access token and only
 * requests public posts the granted permissions allow us to read.
 */
export class ThreadsConnector extends AuthorizedDataConnector {
  readonly source = "threads" as const;
  readonly capabilities: ConnectorCapabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: false,
    requiresAccount: true,
    isLive: true,
    testData: false,
  };

  isConfigured(): boolean {
    return isThreadsConfigured();
  }

  getStatus(): ConnectorStatus {
    if (!isThreadsConfigured()) {
      return emptyConnectorStatus(this.source, {
        label: "Threads",
        kind: "authorized_api",
        state: "not_configured",
        available: false,
        requiresAccount: true,
        message:
          "Threads account connection is unavailable right now. Use Live Threads search on the Search page instead.",
      });
    }
    return emptyConnectorStatus(this.source, {
      label: "Threads",
      kind: "authorized_api",
      state: "available",
      available: true,
      requiresAccount: true,
      message:
        "Connect your Threads account in Settings to search public posts your granted permissions allow.",
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    if (!input.accessToken) {
      throw new ConnectorError(
        "not_connected",
        "Connect your Threads account in Settings before searching Threads.",
      );
    }
    const keywords = Array.isArray(input.keywords)
      ? input.keywords.map((keyword) => keyword.trim()).filter(Boolean)
      : [];
    if (keywords.length === 0) {
      throw new ConnectorError(
        "provider_error",
        "Enter at least one keyword to search Threads.",
      );
    }
    if (!this.isConfigured()) {
      throw new ConnectorError(
        "not_configured",
        "Threads account connection is unavailable right now. Use Live Threads search instead.",
      );
    }

    const retrievedAt = new Date().toISOString();
    const collected: ConnectorPost[] = [];
    const diagnostics: ConnectorDiagnostic[] = [];
    const languageFilterActive = Boolean(
      input.language && input.language !== "all",
    );
    const perKeywordLimit = Math.max(
      1,
      Math.min(
        languageFilterActive ? input.limit * 2 : input.limit,
        100,
      ),
    );

    for (const keyword of keywords) {
      if (
        input.deadlineAt !== undefined &&
        Date.now() >= input.deadlineAt
      ) {
        if (collected.length > 0) break;
        throw new ConnectorError(
          "timeout",
          "Threads took too long to respond. Please try again.",
        );
      }
      const { rows } = await searchOneKeyword(
        keyword,
        { ...input, limit: perKeywordLimit },
        input.accessToken,
      );
      rows.forEach((row, index) => {
        if (!row || typeof row !== "object") {
          diagnostics.push({
            code: "malformed_record",
            message: "Skipped a Threads record that was not an object.",
            index,
          });
          return;
        }
        const item = row as Record<string, unknown>;
        const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : null;
        const text = typeof item.text === "string" ? item.text.trim() : "";
        if (!id || !text) {
          diagnostics.push({
            code: "malformed_record",
            message: "Skipped a Threads record missing a required id or text field.",
            index,
          });
          return;
        }
        const timestamp =
          typeof item.timestamp === "string" &&
          !Number.isNaN(Date.parse(item.timestamp))
            ? new Date(item.timestamp).toISOString()
            : null;
        const permalink = safeHttpUrl(item.permalink);
        const username =
          typeof item.username === "string" && item.username.trim()
            ? item.username.trim()
            : null;
        collected.push({
          externalPostId: id,
          authorIdentifier: username,
          content: text,
          permalink,
          publishedAt: timestamp,
          retrievedAt,
        });
      });
    }

    const deduped = dedupeConnectorPosts(collected);
    if (deduped.duplicates > 0) {
      diagnostics.push({
        code: "duplicate_record",
        message: `Merged ${deduped.duplicates} duplicate Threads record${deduped.duplicates === 1 ? "" : "s"}.`,
      });
    }
    const languageFiltered = deduped.posts.filter((post) =>
      matchesPostLanguage(post.content, input.language),
    );
    const posts = languageFiltered
      .sort((a, b) =>
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
      )
      .slice(0, input.limit);

    return {
      posts,
      hasMore: languageFiltered.length > posts.length,
      diagnostics: diagnostics.length > 0 ? diagnostics.slice(0, 20) : undefined,
      note:
        posts.length === 0
          ? languageFilterActive
            ? "Threads returned no matching posts in the selected language. Try another language, broader keywords, or a wider date range."
            : "Threads returned no matching posts. Try broader keywords or a wider date range."
          : undefined,
    };
  }
}

export { classifyThreadsError, readJson as readThreadsJson, safeHttpUrl };
