import type {
  DataSource,
  SearchPostLanguage,
  ThreadsCommunityId,
} from "@/lib/domain";

export type ConnectorEngagement = {
  likes?: number;
  replies?: number;
  reposts?: number;
  quotes?: number;
};

/** Internal normalized record every connector must return. */
export type ConnectorPost = {
  externalPostId: string;
  /** Null when the source did not provide an author handle. Never fabricated. */
  authorIdentifier: string | null;
  content: string;
  permalink: string | null;
  /** Null when the source did not provide a timestamp. Never fabricated. */
  publishedAt: string | null;
  /** UTC ISO-8601 retrieval timestamp. */
  retrievedAt: string;
  engagement?: ConnectorEngagement;
  /** Threads Community where an owner-only community search found the post. */
  communityId?: ThreadsCommunityId | null;
};

export type ConnectorSearchInput = {
  keywords: string[];
  limit: number;
  dateFrom?: string;
  dateTo?: string;
  /** Optional post language filter; omitted or "all" keeps every language. */
  language?: SearchPostLanguage;
  cursor?: string;
  /** Required by providers that act on behalf of a user (Threads). */
  accessToken?: string;
  /**
   * Explicit per-user session cookie. Used only by servers that already
   * decrypted the owner's saved cookie; connectors never fall back to env
   * cookies when this is required.
   */
  cookie?: string;
  /** Server-verified owner authorization for owner-only connectors. */
  ownerAuthorized?: boolean;
  /** Allowlisted Threads Communities selected for owner-only community search. */
  communityIds?: ThreadsCommunityId[];
  /** Absolute epoch-ms deadline shared by multi-step connector requests. */
  deadlineAt?: number;
};

export type ConnectorDiagnostic = {
  code:
    | "malformed_record"
    | "duplicate_record"
    | "unsupported_filter"
    | "partial_result";
  /** Safe diagnostic message; never contains raw provider payloads or secrets. */
  message: string;
  index?: number;
};

export type ConnectorSearchResult = {
  posts: ConnectorPost[];
  hasMore: boolean;
  nextCursor?: string;
  note?: string;
  diagnostics?: ConnectorDiagnostic[];
};

export type ConnectorCapabilities = {
  multiKeyword: boolean;
  dateFilters: boolean;
  pagination: boolean;
  requiresAccount: boolean;
  isLive: boolean;
  testData: boolean;
};

export type ConnectorStatusState =
  | "available"
  | "connected"
  | "not_connected"
  | "expired"
  | "disabled"
  | "authorization_pending"
  | "not_configured"
  | "unavailable";

export type ConnectorStatus = {
  source: DataSource;
  label: string;
  kind: "mock" | "authorized_api" | "third_party_connector" | "manual_import";
  state: ConnectorStatusState;
  available: boolean;
  message: string;
  testData: boolean;
  requiresAccount: boolean;
};

export type ConnectorErrorCode =
  | "invalid_request"
  | "disabled"
  | "not_authorized"
  | "not_connected"
  | "not_configured"
  | "rate_limited"
  | "token_expired"
  | "timeout"
  | "provider_error"
  | "invalid_response"
  | "unsupported";

export class ConnectorError extends Error {
  readonly code: ConnectorErrorCode;
  /**
   * True when retrying the exact same request cannot succeed (for example an
   * invalid permalink or a 404 post). Automation treats these as a terminal
   * skipped reply instead of burning retries or dead-letter alerts.
   */
  readonly permanent: boolean;

  constructor(
    code: ConnectorErrorCode,
    message: string,
    options: { permanent?: boolean } = {},
  ) {
    super(message);
    this.name = "ConnectorError";
    this.code = code;
    this.permanent = options.permanent ?? false;
  }
}

/**
 * Every lead source implements this boundary. A connector may only read data
 * the user is authorized to access; it never decides how leads are stored.
 */
export abstract class AuthorizedDataConnector {
  abstract readonly source: DataSource;
  abstract readonly capabilities: ConnectorCapabilities;
  abstract isConfigured(): boolean;
  abstract getStatus(): ConnectorStatus;
  abstract search(input: ConnectorSearchInput): Promise<ConnectorSearchResult>;
}

/** Removes duplicate posts by external identity while keeping first occurrence. */
export function dedupeConnectorPosts(posts: ConnectorPost[]): {
  posts: ConnectorPost[];
  duplicates: number;
} {
  const seen = new Set<string>();
  const unique: ConnectorPost[] = [];
  let duplicates = 0;
  for (const post of posts) {
    if (seen.has(post.externalPostId)) {
      duplicates += 1;
      continue;
    }
    seen.add(post.externalPostId);
    unique.push(post);
  }
  return { posts: unique, duplicates };
}

export function emptyConnectorStatus(
  source: DataSource,
  overrides: Partial<ConnectorStatus> & {
    label: string;
    kind: ConnectorStatus["kind"];
    message: string;
  },
): ConnectorStatus {
  return {
    source,
    label: overrides.label,
    kind: overrides.kind,
    state: overrides.state ?? "unavailable",
    available: overrides.available ?? false,
    message: overrides.message,
    testData: overrides.testData ?? false,
    requiresAccount: overrides.requiresAccount ?? false,
  };
}
