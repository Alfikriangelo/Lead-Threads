import type { Metadata } from "next";
import Link from "next/link";
import {
  CategoryBadge,
  PriorityBadge,
  ResultOriginBadge,
  StatusBadge,
  TestDataBadge,
} from "@/components/app/Badges";
import { IconArrowRight, IconTarget } from "@/components/app/icons";
import {
  buttonPrimary,
  buttonSecondary,
  cardClass,
  cardPad,
  emptyStateClass,
  eyebrowClass,
  inputClass,
  labelClass,
  pageTitleClass,
  selectClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import {
  DATA_SOURCES,
  DATA_SOURCE_LABELS,
  LEAD_CATEGORIES,
  LEAD_STATUSES,
  PRIORITIES,
} from "@/lib/domain";
import { formatDate, truncate } from "@/lib/format";
import { listLeadsForUser } from "@/lib/services/leads";
import { getStore } from "@/lib/store";
import {
  leadListQueryFromParams,
  leadListQuerySchema,
} from "@/lib/validation";

export const metadata: Metadata = {
  title: "Leads",
  description: "Manage your saved website development leads.",
};

type LeadsPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const DEFAULT_QUERY = {
  page: 1,
  limit: 20,
} as const;

export default async function LeadsPage({ searchParams }: LeadsPageProps) {
  const user = await requireUser();
  const store = await getStore();
  const params = await searchParams;

  const parsedQuery = leadListQuerySchema.safeParse(
    leadListQueryFromParams(params),
  );
  const query = parsedQuery.success
    ? parsedQuery.data
    : { ...DEFAULT_QUERY, q: undefined, status: undefined, priority: undefined, category: undefined, source: undefined };

  const hasFilters = Boolean(
    query.q || query.status || query.priority || query.category || query.source,
  );

  const [allLeads, result] = await Promise.all([
    store.listLeads(user.id),
    listLeadsForUser(user.id, query),
  ]);
  const leads = result.items;
  const start = result.total === 0 ? 0 : (result.page - 1) * result.limit + 1;
  const end = Math.min(result.total, (result.page - 1) * result.limit + leads.length);

  function pageHref(page: number): string {
    const search = new URLSearchParams();
    if (query.q) search.set("q", query.q);
    if (query.status) search.set("status", query.status);
    if (query.priority) search.set("priority", query.priority);
    if (query.category) search.set("category", query.category);
    if (query.source) search.set("source", query.source);
    if (page > 1) search.set("page", String(page));
    const qs = search.toString();
    return qs ? `/leads?${qs}` : "/leads";
  }

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Lead management</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Leads</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
            Every lead you saved, with its AI category, priority, pipeline
            status, and notes. Open a lead to update status, write notes, and
            draft a reply.
          </p>
        </div>
        <Link href="/search" className={`${buttonPrimary} shrink-0`}>
          Find more leads
          <IconArrowRight className="h-4 w-4" />
        </Link>
      </header>

      {allLeads.length === 0 ? (
        <section className={`${emptyStateClass} mt-6`} aria-labelledby="leads-empty-title">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <IconTarget className="h-5 w-5" />
          </span>
          <div>
            <h2
              id="leads-empty-title"
              className="font-display text-lg font-medium tracking-[-0.02em] text-ink"
            >
              No saved leads yet
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-body">
              Search for posts that describe a website, store, or web app need,
              then choose Save as lead on the results you want to pursue. You
              can also import a post manually on the Search page.
            </p>
          </div>
          <Link href="/search" className={buttonPrimary}>
            Go to Search
            <IconArrowRight className="h-4 w-4" />
          </Link>
        </section>
      ) : (
        <>
          <section
            className={`${cardClass} ${cardPad} mt-6`}
            aria-labelledby="lead-filters-title"
          >
            <h2 id="lead-filters-title" className="font-display text-[1.0625rem] font-medium tracking-[-0.015em] text-ink">
              Filter leads
            </h2>
            <form action="/leads" method="get" className="mt-4 space-y-4">
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]">
                <div className="md:col-span-2 xl:col-span-1">
                  <label htmlFor="leads-q" className={labelClass}>
                    Search
                  </label>
                  <input
                    id="leads-q"
                    name="q"
                    type="search"
                    defaultValue={query.q ?? ""}
                    placeholder="Posts, authors, notes, categories..."
                    maxLength={100}
                    autoComplete="off"
                    className={inputClass}
                  />
                </div>
                <div>
                  <label htmlFor="leads-status" className={labelClass}>
                    Status
                  </label>
                  <select
                    id="leads-status"
                    name="status"
                    defaultValue={query.status ?? ""}
                    className={selectClass}
                  >
                    <option value="">All statuses</option>
                    {LEAD_STATUSES.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="leads-priority" className={labelClass}>
                    Priority
                  </label>
                  <select
                    id="leads-priority"
                    name="priority"
                    defaultValue={query.priority ?? ""}
                    className={selectClass}
                  >
                    <option value="">All priorities</option>
                    {PRIORITIES.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="leads-category" className={labelClass}>
                    Category
                  </label>
                  <select
                    id="leads-category"
                    name="category"
                    defaultValue={query.category ?? ""}
                    className={selectClass}
                  >
                    <option value="">All categories</option>
                    {LEAD_CATEGORIES.map((item) => (
                      <option key={item} value={item}>
                        {item}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="leads-source" className={labelClass}>
                    Source
                  </label>
                  <select
                    id="leads-source"
                    name="source"
                    defaultValue={query.source ?? ""}
                    className={selectClass}
                  >
                    <option value="">All sources</option>
                    {DATA_SOURCES.map((item) => (
                      <option key={item} value={item}>
                        {DATA_SOURCE_LABELS[item]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button type="submit" className={buttonPrimary}>
                  Apply filters
                </button>
                {hasFilters ? (
                  <Link href="/leads" className={buttonSecondary}>
                    Reset
                  </Link>
                ) : null}
                <p className="text-xs text-muted" role="status">
                  Showing {start}-{end} of {result.total}{" "}
                  {result.total === 1 ? "lead" : "leads"}
                  {hasFilters ? ` (from ${allLeads.length} saved)` : ""}
                </p>
              </div>
            </form>
          </section>

          {leads.length === 0 ? (
            <section className={`${emptyStateClass} mt-6`} aria-labelledby="leads-no-match-title">
              <div>
                <h2
                  id="leads-no-match-title"
                  className="font-display text-lg font-medium tracking-[-0.02em] text-ink"
                >
                  No leads match these filters
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-body">
                  Try a different keyword, clear one of the dropdown filters, or
                  reset to see every saved lead again.
                </p>
              </div>
              <Link href="/leads" className={buttonSecondary}>
                Reset filters
              </Link>
            </section>
          ) : (
            <>
              <ul className="mt-5 space-y-3.5">
                {leads.map((lead) => {
                  const { post, analysis } = lead;
                  const note = lead.notes.trim();
                  return (
                    <li key={lead.id}>
                      <Link
                        href={`/leads/${lead.id}`}
                        className={`${cardClass} block p-4 transition-colors hover:border-accent-line sm:p-5`}
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="break-all text-sm font-semibold text-ink">
                            {post.authorIdentifier
                              ? `@${post.authorIdentifier}`
                              : "Unknown author"}
                          </span>
                          <StatusBadge status={lead.status} />
                          <PriorityBadge priority={analysis.priority} />
                          <span className="inline-flex items-center rounded-full border border-accent-line bg-accent-soft px-2.5 py-1 font-mono text-[0.6875rem] font-semibold leading-none text-accent-dark lg:ml-auto">
                            Score {analysis.score}/100
                          </span>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          <CategoryBadge category={analysis.classification} />
                          <ResultOriginBadge source={post.source} />
                          {post.source === "demo" ? <TestDataBadge /> : null}
                          <span className="text-xs text-muted">
                            Saved {formatDate(lead.createdAt)}
                          </span>
                        </div>

                        <p className="mt-3 break-words text-sm leading-relaxed text-body">
                          {truncate(post.content, 190)}
                        </p>

                        {note ? (
                          <p className="mt-2 break-words rounded-[10px] border border-line bg-paper/70 px-3 py-2 text-xs leading-relaxed text-muted">
                            <span className="font-medium text-body">Note:</span>{" "}
                            {truncate(note, 150)}
                          </p>
                        ) : null}

                        <span className="mt-3.5 inline-flex items-center gap-1.5 text-xs font-medium text-accent">
                          Open lead
                          <IconArrowRight className="h-3.5 w-3.5" />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>

              {result.page > 1 || result.hasMore ? (
                <nav
                  aria-label="Leads pagination"
                  className="mt-6 flex flex-wrap items-center justify-between gap-2"
                >
                  {result.page > 1 ? (
                    <Link
                      href={pageHref(result.page - 1)}
                      className={`${buttonSecondary} flex-1 sm:flex-none`}
                    >
                      Previous
                    </Link>
                  ) : (
                    <span className="hidden sm:block" />
                  )}
                  <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
                    Page {result.page} of{" "}
                    {Math.max(1, Math.ceil(result.total / result.limit))}
                  </span>
                  {result.hasMore ? (
                    <Link
                      href={pageHref(result.page + 1)}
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
            </>
          )}
        </>
      )}
    </div>
  );
}
