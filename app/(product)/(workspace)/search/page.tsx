import type { Metadata } from "next";
import Link from "next/link";
import ManualImportPanel from "@/components/app/ManualImportPanel";
import SearchHistoryList from "@/components/app/SearchHistoryList";
import SearchWorkbench from "@/components/app/SearchWorkbench";
import { IconArrowRight } from "@/components/app/icons";
import {
  cardClass,
  cardPad,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import {
  THREADS_COMMUNITIES,
  isSearchPostLanguage,
} from "@/lib/domain";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { getSourceConnector } from "@/lib/connectors";
import { getAiAnalysisCapPerSearch, getSearchLimits } from "@/lib/env";
import { listDataSourcesForUser } from "@/lib/services/data-sources";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Search",
  description:
    "Describe who or what you want to find in natural language and search authorized sources with AI analysis.",
};

type SearchPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const user = await requireUser();
  const store = await getStore();
  const params = await searchParams;

  const rawKeyword =
    typeof params.keyword === "string" ? params.keyword : "";
  const keywordParam = rawKeyword.trim().slice(0, 100);
  const rawGoal = typeof params.goal === "string" ? params.goal : "";
  const goalParam = rawGoal.trim().slice(0, 300);
  const languageParam = isSearchPostLanguage(params.language)
    ? params.language
    : "all";
  const autoRun =
    params.run === "1" &&
    (goalParam.length >= 3 || keywordParam.length >= 2);

  const [history, dataSources] = await Promise.all([
    store.listSearchHistory(user.id, 5),
    listDataSourcesForUser(user.id),
  ]);
  const sources = dataSources
    .filter((item) => item.source !== "manual")
    .map((item) => ({
      ...item,
      capabilities: getSourceConnector(item.source).capabilities,
    }));
  const limits = getSearchLimits();
  const aiAnalysisCap = getAiAnalysisCapPerSearch();
  const canUseCommunities = isThreadsHomeFeedOwner(user);

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className={pageTitleClass}>Search</h1>
          <p className="mt-1 max-w-xl text-sm text-body">
            Describe what you need in plain language and let AI find matching
            posts.
          </p>
        </div>
      </header>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
        <div className="min-w-0 space-y-5">
          <SearchWorkbench
            initialKeyword={keywordParam}
            initialGoal={goalParam}
            initialLanguage={languageParam}
            autoRun={autoRun}
            sources={sources}
            canUseCommunities={canUseCommunities}
            communities={THREADS_COMMUNITIES}
            maxKeywords={limits.maxKeywords}
            maxResults={limits.maxResults}
            aiAnalysisCap={aiAnalysisCap}
          />

          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="search-history-title"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 id="search-history-title" className={sectionTitleClass}>
                Recent searches
              </h2>
              <Link
                href="/history"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
              >
                View all
                <IconArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <div className="mt-2">
              <SearchHistoryList items={history} />
            </div>
          </section>
        </div>

        <aside className="min-w-0" aria-label="Manual import">
          <ManualImportPanel />
        </aside>
      </div>
    </div>
  );
}
