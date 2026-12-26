import type { Metadata } from "next";
import Link from "next/link";
import ManualImportPanel from "@/components/app/ManualImportPanel";
import SearchHistoryList from "@/components/app/SearchHistoryList";
import SearchWorkbench from "@/components/app/SearchWorkbench";
import { IconArrowRight } from "@/components/app/icons";
import {
  buttonSecondary,
  cardClass,
  cardPad,
  eyebrowClass,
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
    store.listSearchHistory(user.id, 12),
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
    <div>
      <header>
        <p className={eyebrowClass}>Lead discovery</p>
        <h1 className={`mt-2 ${pageTitleClass}`}>Search</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
          Describe what you want to find in natural language. The planner turns
          your goal into effective search phrases, and AI analysis matches each
          post to what you are looking for.
        </p>
      </header>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
        <div className="min-w-0 space-y-6">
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="search-history-title" className={sectionTitleClass}>
                Search history
              </h2>
              <Link
                href="/history"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-4 hover:underline"
              >
                View all
                <IconArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Every search is recorded with its source, filters, result count,
              and status, including empty, failed, and rate-limited runs.
            </p>
            <div className="mt-4">
              <SearchHistoryList items={history} />
            </div>
          </section>
        </div>

        <aside aria-label="Manual import and search tips" className="min-w-0 space-y-6">
          <ManualImportPanel />

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="search-tips-title">
            <h2 id="search-tips-title" className={sectionTitleClass}>
              Search tips
            </h2>
            <ul className="mt-3 space-y-3 text-[0.8125rem] leading-relaxed text-body">
              <li>
                Write your goal the way you would tell a colleague, such as
                &ldquo;saya ingin mencari customer yang butuh website&rdquo; or
                &ldquo;cari info loker web developer&rdquo;.
              </li>
              <li>
                The planner generates up to {limits.maxKeywords} effective
                search phrases from your goal. You can add topic keywords such
                as &ldquo;website&rdquo; or &ldquo;web developer&rdquo; to keep
                the search focused.
              </li>
              <li>
                The result limit controls how many posts a source returns. AI
                analysis runs on up to {aiAnalysisCap} posts per search; extra
                posts are still returned without analysis.
              </li>
              <li>
                Use the post language filter to keep only Indonesian or only
                English posts; the default searches and plans in both
                languages.
              </li>
              <li>
                Live Threads search retrieves public posts that match your
                keywords on Threads and, when your account has home-feed access,
                merges in your Threads home feed. The workspace owner can also
                include posts from joined Threads Communities. Result badges
                show whether each post came from Normal search, Home feed, or a
                Threads Community. Searching only reads posts, and nothing is
                posted or replied to on your behalf.
              </li>
            </ul>
            <Link href="/leads" className={`${buttonSecondary} mt-4 w-full`}>
              View saved leads
              <IconArrowRight className="h-4 w-4" />
            </Link>
          </section>
        </aside>
      </div>
    </div>
  );
}
