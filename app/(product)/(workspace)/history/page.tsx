import type { Metadata } from "next";
import Link from "next/link";
import SearchHistoryList from "@/components/app/SearchHistoryList";
import { IconArrowRight, IconClock } from "@/components/app/icons";
import {
  buttonSecondary,
  cardClass,
  cardPad,
  eyebrowClass,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Search History",
  description:
    "Review, revisit, and delete your workspace search history records.",
};

type HistoryPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^\d+$/.test(raw)) return 1;
  return Math.min(10_000, Math.max(1, Number(raw)));
}

export default async function HistoryPage({ searchParams }: HistoryPageProps) {
  const user = await requireUser();
  const store = await getStore();
  const params = await searchParams;
  const page = parsePage(params.page);
  const limit = 20;
  const offset = (page - 1) * limit;

  const pageResult = store.listSearchHistoryPage
    ? await store.listSearchHistoryPage(user.id, limit, offset)
    : await Promise.all([
        store.listSearchHistory(user.id, limit, offset),
        store.countSearchHistory(user.id),
      ]).then(([items, total]) => ({ items, total }));
  const { items, total } = pageResult;
  const hasMore = offset + items.length < total;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Lead discovery</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Search History</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
            Every search you run is recorded with its keywords, source,
            filters, result count, and status, including empty, partial, and
            failed runs. Open an entry to review the posts it returned,
            including posts you never saved as leads. Delete an entry to remove
            only that record and its stored result links.
          </p>
        </div>
        <Link href="/search" className={`${buttonSecondary} shrink-0`}>
          New search
          <IconArrowRight className="h-4 w-4" />
        </Link>
      </header>

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="history-list-title"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconClock className="h-4 w-4" />
            </span>
            <h2 id="history-list-title" className={`min-w-0 ${sectionTitleClass}`}>
              All searches
            </h2>
          </div>
          <p className="text-xs text-muted" role="status">
            {total} {total === 1 ? "search" : "searches"}
            {totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ""}
          </p>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          Deleting a history record removes only that record and its stored
          result links. It does not delete saved leads, reply drafts, stored
          posts, or analyses. Use Delete workspace data in Settings to remove
          all workspace data.
        </p>
        <div className="mt-4">
          <SearchHistoryList items={items} showDelete />
        </div>

        {page > 1 || hasMore ? (
          <nav
            aria-label="Search history pagination"
            className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
          >
            {page > 1 ? (
              <Link
                href={page === 2 ? "/history" : `/history?page=${page - 1}`}
                className={`${buttonSecondary} flex-1 sm:flex-none`}
              >
                Previous
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
            <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
              Page {page} of {totalPages}
            </span>
            {hasMore ? (
              <Link
                href={`/history?page=${page + 1}`}
                className={`${buttonSecondary} flex-1 sm:flex-none`}
              >
                Next
                <IconArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <span className="hidden sm:block" />
            )}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
