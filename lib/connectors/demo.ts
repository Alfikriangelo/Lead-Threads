import {
  AuthorizedDataConnector,
  emptyConnectorStatus,
  type ConnectorCapabilities,
  type ConnectorSearchInput,
  type ConnectorSearchResult,
  type ConnectorStatus,
} from "./types";
import { DEMO_POSTS } from "./demo-data";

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
    pagination: false,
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
    const limit = Math.max(1, Math.min(input.limit || 20, 100));
    const matched = DEMO_POSTS.filter((post) => {
      if (!input.keywords.some((keyword) => matchesKeyword(post, keyword))) {
        return false;
      }
      const day = post.publishedAt ? post.publishedAt.slice(0, 10) : null;
      if (input.dateFrom && (!day || day < input.dateFrom)) return false;
      if (input.dateTo && (!day || day > input.dateTo)) return false;
      return true;
    })
      .map((post) => ({ ...post, retrievedAt }))
      .sort((a, b) =>
        (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
      );

    const posts = matched.slice(0, limit);
    return {
      posts,
      hasMore: matched.length > posts.length,
      note: "Sample dataset for exploring the workspace. No live Threads data is used.",
    };
  }
}
