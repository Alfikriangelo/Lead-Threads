import {
  AuthorizedDataConnector,
  emptyConnectorStatus,
  type ConnectorCapabilities,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "./types";
import { DEMO_POSTS } from "./demo-data";
import { matchesPostLanguage } from "@/lib/post-language";
import { isWithinWibDateRange } from "@/lib/search-date-range";

function matchesKeyword(
  post: { content: string; authorIdentifier: string | null },
  keyword: string,
): boolean {
  const haystack = `${post.content} ${post.authorIdentifier ?? ""}`.toLowerCase();
  const tokens = keyword
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.every((token) => haystack.includes(token));
}

/** Deterministic synthetic sample-data connector for demo mode and tests. */
export class DemoConnector extends AuthorizedDataConnector {
  readonly source = "demo" as const;
  readonly capabilities: ConnectorCapabilities = {
    multiKeyword: true,
    dateFilters: true,
    pagination: true,
    requiresAccount: false,
    isLive: false,
    testData: true,
  };

  isConfigured(): boolean {
    return true;
  }

  getStatus(): ConnectorStatus {
    return emptyConnectorStatus(this.source, {
      label: "Sample data",
      kind: "mock",
      state: "available",
      available: true,
      message:
        "Built-in synthetic sample posts for exploring search, AI analysis, and lead management. No live Threads data is used.",
      testData: true,
    });
  }

  async search(input: ConnectorSearchInput): Promise<ConnectorSearchResult> {
    if (!Array.isArray(input.keywords) || input.keywords.length === 0) {
      return { posts: [], hasMore: false };
    }
    const retrievedAt = new Date().toISOString();
    let offset = 0;
    if (input.cursor) {
      const parsed = Number(input.cursor);
      if (
        !/^\d+$/.test(input.cursor.trim()) ||
        !Number.isSafeInteger(parsed) ||
        parsed < 0
      ) {
        return { posts: [], hasMore: false, note: "Invalid cursor." };
      }
      offset = parsed;
    }
    const limit = Math.max(1, Math.min(input.limit || 20, 300));
    const matched = DEMO_POSTS.filter((post) => {
      if (!input.keywords.some((keyword) => matchesKeyword(post, keyword))) {
        return false;
      }
      if (
        !isWithinWibDateRange(post.publishedAt, input.dateFrom, input.dateTo)
      ) {
        return false;
      }
      if (!matchesPostLanguage(post.content, input.language)) {
        return false;
      }
      return true;
    })
      .map((post) => ({ ...post, retrievedAt }))
      .sort((a, b) =>
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
      );

    const posts = matched.slice(offset, offset + limit);
    const hasMore = matched.length > offset + posts.length;
    return {
      posts,
      hasMore,
      ...(hasMore ? { nextCursor: String(offset + posts.length) } : {}),
      note: "Sample dataset for exploring the workspace. No live Threads data is used.",
    };
  }
}
