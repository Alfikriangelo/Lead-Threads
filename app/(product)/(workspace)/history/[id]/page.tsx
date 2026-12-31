import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  SearchStatusBadge,
  SourceBadge,
  TestDataBadge,
} from "@/components/app/Badges";
import SearchResultsSection from "@/components/app/SearchResultsSection";
import { summarizeParameters } from "@/components/app/SearchHistoryList";
import { IconArrowLeft } from "@/components/app/icons";
import {
  buttonSecondary,
  eyebrowClass,
  pageTitleClass,
} from "@/components/app/ui";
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
  const paramsSummary = summarizeParameters(history.parameters);

  return (
    <div>
      <div>
        <Link
          href="/history"
          className="inline-flex h-9 items-center gap-2 rounded-full pr-3 text-[0.8125rem] font-medium text-body transition-colors hover:text-ink"
        >
          <IconArrowLeft className="h-4 w-4" />
          Back to search history
        </Link>
      </div>

      <header className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Search history</p>
          <h1 className={`mt-2 break-words ${pageTitleClass}`}>
            {history.keyword}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <SourceBadge source={history.dataSource} />
            {history.dataSource === "demo" ? <TestDataBadge /> : null}
            <SearchStatusBadge status={history.status} />
          </div>
          <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
            <span>
              {history.resultCount}{" "}
              {history.resultCount === 1 ? "result" : "results"}
            </span>
            <span aria-hidden="true">·</span>
            <time dateTime={completedAt}>{formatDateTime(completedAt)}</time>
            {history.errorCode ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-[0.6875rem]">
                  {history.errorCode}
                </span>
              </>
            ) : null}
          </p>
          {paramsSummary ? (
            <p className="mt-1 break-words text-xs text-muted">
              {paramsSummary}
            </p>
          ) : null}
        </div>
        <Link href="/search" className={`${buttonSecondary} shrink-0`}>
          New search
        </Link>
      </header>

      <div className="mt-6">
        <SearchResultsSection
          key={history.id}
          initialHistory={history}
          initialPage={result}
          analyze={history.parameters.analyze !== false}
          aiAnalysisCap={aiAnalysisCap}
          title="Stored results"
          description="Posts returned by this search are kept with the history entry even when you did not save them as leads. Delete this history entry to remove only the record and its stored result links; posts, analyses, and saved leads remain."
          card
        />
      </div>
    </div>
  );
}
