import {
  countSearchResultCategories,
  filterSearchResultsByCategories,
  sortByPublishedAtDesc,
  summarizeSearchAnalysis,
  type LeadCategory,
  type SearchResultItem,
} from "@/lib/domain";
import type { SearchResultPageResult } from "@/lib/store/types";

export type SearchResultPageQuery = {
  page?: number;
  limit?: number;
  categories?: readonly LeadCategory[];
};

function normalizePage(value: number | undefined): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(10_000, Math.max(1, Math.floor(value ?? 1)));
}

function normalizeLimit(value: number | undefined): number {
  if (!Number.isFinite(value)) return 10;
  return Math.min(100, Math.max(1, Math.floor(value ?? 10)));
}

/**
 * Server-side (or optimistic client refresh) pagination over one search's
 * stored results. Category counts and metrics always describe every item in
 * the search, matching the full-results behavior.
 */
export function buildSearchResultPage(
  items: readonly SearchResultItem[],
  query: SearchResultPageQuery = {},
): SearchResultPageResult {
  const page = normalizePage(query.page);
  const limit = normalizeLimit(query.limit);
  const sorted = sortByPublishedAtDesc(
    [...items],
    (item) => item.post.publishedAt,
  );
  const categoryCounts = countSearchResultCategories(sorted);
  const metrics = summarizeSearchAnalysis(sorted);
  const categories = query.categories ?? [];
  const filtered = filterSearchResultsByCategories(sorted, categories);
  const start = (page - 1) * limit;
  const pageItems = filtered.slice(start, start + limit);
  return {
    items: pageItems,
    page,
    limit,
    total: filtered.length,
    unfilteredTotal: sorted.length,
    hasMore: start + pageItems.length < filtered.length,
    categoryCounts,
    metrics,
  };
}
