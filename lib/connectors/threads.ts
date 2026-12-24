import { isThreadsConfigured } from "@/lib/env";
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

type GraphErrorPayload = {
  error?: { message?: string; code?: number; type?: string };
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

function classifyThreadsError(
  status: number,
  payload: GraphErrorPayload | null,
  action: "search" | "publish" = "search",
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
        ? "Your Threads connection is not allowed to publish replies. Reconnect Threads in Settings and approve the threads_content_publish permission."
        : "Your Threads connection is missing permission for this request. Reconnect Threads in Settings and approve the requested permissions.",
    );
  }
  return new ConnectorError(
    "provider_error",
    cleanMessage(
      payload?.error?.message ?? payload?.error_message,
      action === "publish"
        ? "Threads could not send this reply right now. Please try again."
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
    params.set("until", String(toUnixSeconds(input.dateTo, true)));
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
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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

type GraphPostPayload = GraphErrorPayload & { id?: unknown };

async function postGraphForm(
  path: string,
  accessToken: string,
  params: Record<string, string>,
): Promise<GraphPostPayload> {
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
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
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
  if (!response.ok) {
    throw classifyThreadsError(response.status, payload, "publish");
  }
  if (payload && (payload.error || payload.error_message)) {
    throw classifyThreadsError(response.status, payload, "publish");
  }
  return payload ?? {};
}

/**
 * Publishes a text reply to an existing Threads post in two steps: create a
 * text container with `reply_to_id`, then publish that container. Requires a
 * Threads access token with the `threads_content_publish` permission.
 */
export async function publishThreadsReply(
  input: PublishThreadsReplyInput,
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
          "The Meta Threads API source is disabled on this deployment. Use the Threads (ckelepel) source on the Search page instead.",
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
        "The Meta Threads API source is disabled on this deployment. Use the Threads (ckelepel) source instead.",
      );
    }

    const retrievedAt = new Date().toISOString();
    const collected: ConnectorPost[] = [];
    const diagnostics: ConnectorDiagnostic[] = [];
    const perKeywordLimit = Math.max(1, Math.min(input.limit, 100));

    for (const keyword of keywords) {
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
    const posts = deduped.posts
      .sort((a, b) =>
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
      )
      .slice(0, input.limit);

    return {
      posts,
      hasMore: deduped.posts.length > posts.length,
      diagnostics: diagnostics.length > 0 ? diagnostics.slice(0, 20) : undefined,
      note:
        posts.length === 0
          ? "Threads returned no matching posts. Try broader keywords or a wider date range."
          : undefined,
    };
  }
}

export { classifyThreadsError, readJson as readThreadsJson, safeHttpUrl };
