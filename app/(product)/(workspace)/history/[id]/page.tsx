import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  SearchStatusBadge,
  SourceBadge,
  TestDataBadge,
} from "@/components/app/Badges";
import SearchResultsSection from "@/components/app/SearchResultsSection";
import { IconArrowLeft } from "@/components/app/icons";
import { buttonSecondary, pageTitleClass } from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { getAiAnalysisCapPerSearch } from "@/lib/env";
import { formatDateTime } from "@/lib/format";
import { getSearchHistoryResultsPageForUser } from "@/lib/services/search";
import { searchHistoryResultsQuerySchema } from "@/lib/validation";

export const metadata: Metadata = {
  title: "Search history results",
  description:
    "Review the posts returned by a previous search, including posts not saved as leads.",
};

type HistoryDetailPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function firstParam(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const trimmed = raw?.trim();
  return trimmed ? trimmed : undefined;
}

export default async function HistoryDetailPage({
  params,
  searchParams,
}: HistoryDetailPageProps) {
  const { id } = await params;
  const user = await requireUser();
  const queryParams = await searchParams;
  const parsedQuery = searchHistoryResultsQuerySchema.safeParse({
    page: firstParam(queryParams.page),
    limit: "10",
    categories: firstParam(queryParams.categories),
  });
  const query = parsedQuery.success
    ? parsedQuery.data
    : searchHistoryResultsQuerySchema.parse({});
  const detail = await getSearchHistoryResultsPageForUser(user.id, id, query);
  if (!detail) notFound();
  const { history, result } = detail;
  const aiAnalysisCap = getAiAnalysisCapPerSearch();
  const completedAt = history.completedAt ?? history.createdAt;

  return (
    <div className="space-y-5">
      <div>
        <Link
          href="/history"
          className="inline-flex min-h-10 items-center gap-2 pr-3 text-[0.8125rem] font-medium text-body transition-colors hover:text-ink"
        >
          <IconArrowLeft className="h-4 w-4" />
          Back to history
        </Link>
      </div>

      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className={`break-words ${pageTitleClass}`}>
            {history.keyword}
          </h1>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <SourceBadge source={history.dataSource} />
            {history.dataSource === "demo" ? <TestDataBadge /> : null}
            <SearchStatusBadge status={history.status} />
            <span className="text-xs tabular-nums text-muted">
              {history.resultCount}{" "}
              {history.resultCount === 1 ? "result" : "results"} ·{" "}
              <time dateTime={completedAt}>{formatDateTime(completedAt)}</time>
            </span>
            {history.errorCode ? (
              <span className="font-mono text-[0.6875rem] text-muted">
                {history.errorCode}
              </span>
            ) : null}
          </div>
        </div>
        <Link href="/search" className={`${buttonSecondary} shrink-0`}>
          New search
        </Link>
      </header>

      <SearchResultsSection
        key={history.id}
        initialHistory={history}
        initialPage={result}
        analyze={history.parameters.analyze !== false}
        aiAnalysisCap={aiAnalysisCap}
        title="Results"
        card
      />
    </div>
  );
}
