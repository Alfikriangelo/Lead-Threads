import type { Metadata } from "next";
import Link from "next/link";
import SearchHistoryList from "@/components/app/SearchHistoryList";
import { IconArrowRight } from "@/components/app/icons";
import {
  buttonSecondary,
  cardClass,
  cardPad,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "History",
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
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className={pageTitleClass}>History</h1>
          <p className="mt-1 text-sm text-body">Every search you run.</p>
        </div>
        <Link href="/search" className={`${buttonSecondary} shrink-0`}>
          New search
          <IconArrowRight className="h-4 w-4" />
        </Link>
      </header>

      <section
        className={`${cardClass} ${cardPad}`}
        aria-labelledby="history-list-title"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="history-list-title" className={sectionTitleClass}>
            All searches
          </h2>
          <p className="text-xs tabular-nums text-muted" role="status">
            {total} {total === 1 ? "search" : "searches"}
            {totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ""}
          </p>
        </div>
        <div className="mt-3">
          <SearchHistoryList items={items} showDelete />
        </div>

        {page > 1 || hasMore ? (
          <nav
            aria-label="Search history pagination"
            className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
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
