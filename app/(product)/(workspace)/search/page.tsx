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
import { getSourceConnector } from "@/lib/connectors";
import { getSearchLimits } from "@/lib/env";
import { listDataSourcesForUser } from "@/lib/services/data-sources";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Search",
  description:
    "Search authorized sources for website development leads and analyze posts with AI.",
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
  const autoRun = params.run === "1" && keywordParam.length >= 2;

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

  return (
    <div>
      <header>
        <p className={eyebrowClass}>Lead discovery</p>
        <h1 className={`mt-2 ${pageTitleClass}`}>Search</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
          Search authorized sources for people asking for a website, online
          store, or web app. Every post is analyzed for buying intent,
          classified, and scored before you save it as a lead.
        </p>
      </header>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
        <div className="min-w-0 space-y-6">
          <SearchWorkbench
            initialKeyword={keywordParam}
            autoRun={autoRun}
            sources={sources}
            maxKeywords={limits.maxKeywords}
            maxResults={limits.maxResults}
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
                Use phrases people write when they need help, such as
                &ldquo;need a website&rdquo;, &ldquo;redesign my site&rdquo;,
                &ldquo;online store&rdquo;, or &ldquo;web app&rdquo;.
              </li>
              <li>
                Separate multiple keywords with commas or new lines to search
                up to {limits.maxKeywords} phrases in one run. Each keyword
                matches all of its words; broader words return more posts.
              </li>
              <li>
                The result limit controls how many posts a source returns. AI
                analysis runs on up to 25 posts per search; extra posts are
                still returned without analysis.
              </li>
              <li>
                Live Threads search retrieves public posts that match your
                keywords through the self-hosted ckelepel connector. Searching
                only reads public posts, and nothing is posted or replied to on
                your behalf.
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
