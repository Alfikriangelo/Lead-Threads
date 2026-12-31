import type { Metadata } from "next";
import Link from "next/link";
import {
  CategoryBadge,
  PriorityBadge,
  ResultOriginBadge,
  StatusBadge,
  TestDataBadge,
} from "@/components/app/Badges";
import {
  IconArrowLeft,
  IconArrowRight,
  IconExternal,
  IconTarget,
} from "@/components/app/icons";
import {
  badgeBase,
  buttonBase,
  buttonPrimary,
  buttonSecondary,
  buttonSmall,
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
  LOCAL_WEBSITE_STATUS_LABELS,
  PRIORITIES,
} from "@/lib/domain";
import { formatDate, truncate } from "@/lib/format";
import { listLeadsForUser } from "@/lib/services/leads";
import { listContactedLocalLeadsPageForUser } from "@/lib/services/local-leads";
import {
  leadListQueryFromParams,
  leadListQuerySchema,
  localLeadListQuerySchema,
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

const LOCAL_LEADS_PAGE_SIZE = 10;

function parsePositivePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^\d+$/.test(raw)) return 1;
  return Math.min(10_000, Math.max(1, Number(raw)));
}

export default async function LeadsPage({ searchParams }: LeadsPageProps) {
  const user = await requireUser();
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

  const localPage = parsePositivePage(params.localPage);
  const localQuery = localLeadListQuerySchema.parse({
    page: localPage,
    limit: LOCAL_LEADS_PAGE_SIZE,
    sort: "contacted",
  });
  const [result, contactedLocalPage] = await Promise.all([
    listLeadsForUser(user.id, query),
    listContactedLocalLeadsPageForUser(user.id, localQuery),
  ]);
  const leads = result.items;
  const allLeadsCount = result.allTotal ?? result.total;
  const contactedLocalLeads = contactedLocalPage.items;
  const contactedLocalTotal = contactedLocalPage.total;
  const localTotalPages = Math.max(
    1,
    Math.ceil(contactedLocalTotal / contactedLocalPage.limit),
  );
  const localSafePage = Math.min(contactedLocalPage.page, localTotalPages);
  const hasAnyLeads = allLeadsCount > 0 || contactedLocalTotal > 0;
  const requestedView = Array.isArray(params.view)
    ? params.view[0]
    : params.view;
  const explicitView =
    requestedView === "local" || requestedView === "threads"
      ? requestedView
      : null;
  const view =
    explicitView ??
    (allLeadsCount === 0 && contactedLocalTotal > 0
      ? "local"
      : "threads");
  const isLocalView = view === "local";
  const start = result.total === 0 ? 0 : (result.page - 1) * result.limit + 1;
  const end = Math.min(result.total, (result.page - 1) * result.limit + leads.length);

  function pageHref(page: number): string {
    const search = new URLSearchParams();
    search.set("view", "threads");
    if (query.q) search.set("q", query.q);
    if (query.status) search.set("status", query.status);
    if (query.priority) search.set("priority", query.priority);
    if (query.category) search.set("category", query.category);
    if (query.source) search.set("source", query.source);
    if (page > 1) search.set("page", String(page));
    return `/leads?${search.toString()}`;
  }

  function localPageHref(page: number): string {
    const search = new URLSearchParams();
    search.set("view", "local");
    if (page > 1) search.set("localPage", String(page));
    return `/leads?${search.toString()}`;
  }

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Lead management</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Leads</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
            Switch between Threads leads and contacted local businesses with
            the buttons below. Threads leads show their AI category, priority,
            pipeline status, and notes; open one to update status, write notes,
            and draft a reply.
          </p>
        </div>
        <Link href="/search" className={`${buttonPrimary} shrink-0`}>
          Find more leads
          <IconArrowRight className="h-4 w-4" />
        </Link>
      </header>

      {!hasAnyLeads ? (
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
          <nav
            className="mt-6 flex flex-wrap items-center gap-2"
            aria-label="Switch lead source view"
          >
            <Link
              href={pageHref(1)}
              aria-current={!isLocalView ? "page" : undefined}
              className={`${buttonBase} h-10 border px-4 text-[0.8125rem] ${
                !isLocalView
                  ? "border-accent bg-accent text-white"
                  : "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft"
              }`}
            >
              Threads leads
              <span
                className={`font-mono text-[0.6875rem] ${
                  !isLocalView ? "text-white/80" : "text-muted"
                }`}
              >
                {allLeadsCount}
              </span>
            </Link>
            <Link
              href="/leads?view=local"
              aria-current={isLocalView ? "page" : undefined}
              className={`${buttonBase} h-10 border px-4 text-[0.8125rem] ${
                isLocalView
                  ? "border-accent bg-accent text-white"
                  : "border-line-strong bg-surface text-body hover:border-accent hover:bg-accent-soft"
              }`}
            >
              Local business leads
              <span
                className={`font-mono text-[0.6875rem] ${
                  isLocalView ? "text-white/80" : "text-muted"
                }`}
              >
                {contactedLocalTotal}
              </span>
            </Link>
          </nav>

          {isLocalView ? (
            <section
              className="mt-6"
              aria-labelledby="local-business-leads-title"
            >
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-0">
                  <h2
                    id="local-business-leads-title"
                    className="font-display text-lg font-medium tracking-[-0.02em] text-ink"
                  >
                    Local business leads
                  </h2>
                  <p className="mt-1 max-w-2xl text-sm leading-relaxed text-body">
                    Local businesses you marked as contacted in Local Leads.
                    They stay in a separate group from Threads leads and never
                    enter Threads reply automation.
                  </p>
                </div>
                <span className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.12em] text-muted">
                  {contactedLocalTotal} contacted
                </span>
              </div>
              {contactedLocalTotal > 0 ? (
                <>
                <ul className="mt-4 space-y-3.5">
                {contactedLocalLeads.map((lead) => {
                  const phoneHref = lead.phone
                    ? `tel:${lead.phone.replace(/[^\d+]/g, "")}`
                    : null;
                  return (
                    <li key={`local-${lead.id}`}>
                      <article className={`${cardClass} p-4 sm:p-5`}>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="break-words text-sm font-semibold text-ink">
                            {lead.name}
                          </span>
                          <StatusBadge status="Contacted" />
                          <span
                            className={`${badgeBase} border-accent-line bg-accent-soft text-accent-dark`}
                          >
                            Local business
                          </span>
                          <span className="text-xs text-muted lg:ml-auto">
                            Contacted {formatDate(lead.contactedAt)}
                          </span>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center gap-2">
                          <span
                            className={`${badgeBase} ${
                              lead.websiteStatus === "NO_WEBSITE"
                                ? "border-accent-line bg-accent-soft text-accent-dark"
                                : lead.websiteStatus === "SOCIAL_ONLY"
                                  ? "border-[#f0d49b] bg-warning-soft text-warning"
                                  : "border-line bg-paper text-muted"
                            }`}
                          >
                            {LOCAL_WEBSITE_STATUS_LABELS[lead.websiteStatus]}
                          </span>
                          {lead.category ? (
                            <span className="text-xs text-muted">
                              {lead.category}
                            </span>
                          ) : null}
                          {lead.rating !== null ? (
                            <span className="text-xs text-muted">
                              {lead.rating.toFixed(1)} / 5
                              {lead.reviewCount !== null
                                ? ` (${lead.reviewCount} reviews)`
                                : ""}
                            </span>
                          ) : null}
                        </div>

                        {lead.address ? (
                          <p className="mt-3 break-words text-sm leading-relaxed text-body">
                            {lead.address}
                          </p>
                        ) : null}

                        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                          <span>
                            Phone:{" "}
                            {phoneHref && lead.phone ? (
                              <a
                                href={phoneHref}
                                className="font-medium text-accent underline-offset-2 hover:underline"
                              >
                                {lead.phone}
                              </a>
                            ) : (
                              "No public phone"
                            )}
                          </span>
                          {lead.googleMapsUrl ? (
                            <a
                              href={lead.googleMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-accent underline-offset-2 hover:underline"
                            >
                              Google Maps
                              <IconExternal className="h-3.5 w-3.5" />
                            </a>
                          ) : null}
                        </p>

                        <div className="mt-3.5 flex flex-wrap items-center gap-2">
                          <Link
                            href="/local-leads"
                            className={`${buttonSmall} min-h-11 px-4`}
                          >
                            Open Local Leads
                            <IconArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </div>
                      </article>
                    </li>
                  );
                })}
                </ul>
                {localTotalPages > 1 ? (
                  <nav
                    aria-label="Local business leads pagination"
                    className="mt-6 flex flex-wrap items-center justify-between gap-2"
                  >
                    {localSafePage > 1 ? (
                      <Link
                        href={localPageHref(localSafePage - 1)}
                        className={`${buttonSecondary} flex-1 sm:flex-none`}
                      >
                        <IconArrowLeft className="h-4 w-4" />
                        Previous
                      </Link>
                    ) : (
                      <span className="hidden sm:block" />
                    )}
                    <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
                      Showing {(localSafePage - 1) * contactedLocalPage.limit + 1}
                      –{Math.min(localSafePage * contactedLocalPage.limit, contactedLocalTotal)} of{" "}
                      {contactedLocalTotal} · Page {localSafePage} of{" "}
                      {localTotalPages}
                    </span>
                    {localSafePage < localTotalPages ? (
                      <Link
                        href={localPageHref(localSafePage + 1)}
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
              ) : (
                <div className={`${emptyStateClass} mt-4`}>
                  <div>
                    <h3 className="font-display text-lg font-medium tracking-[-0.02em] text-ink">
                      No contacted local leads yet
                    </h3>
                    <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-body">
                      Open Local Leads and mark a saved local business as
                      contacted to show it in this view.
                    </p>
                  </div>
                  <Link href="/local-leads" className={buttonSecondary}>
                    Open Local Leads
                    <IconArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              )}
            </section>
          ) : null}

          {!isLocalView ? (
            <>
          <div className="mt-6 flex flex-wrap items-end justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-display text-lg font-medium tracking-[-0.02em] text-ink">
                Threads leads
              </h2>
              <p className="mt-1 max-w-2xl text-sm leading-relaxed text-body">
                Leads saved from Threads search, manual imports, and sample
                data.
              </p>
            </div>
            <span className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.12em] text-muted">
              {allLeadsCount} saved
            </span>
          </div>

          {allLeadsCount === 0 ? (
            <section
              className={`${emptyStateClass} mt-4`}
              aria-labelledby="threads-leads-empty-title"
            >
              <div>
                <h2
                  id="threads-leads-empty-title"
                  className="font-display text-lg font-medium tracking-[-0.02em] text-ink"
                >
                  No Threads leads saved yet
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-body">
                  Search for posts that describe a website, store, or web app
                  need, then choose Save as lead on the results you want to
                  pursue. Switch to Local business leads above to see
                  contacted local businesses.
                </p>
              </div>
              <Link href="/search" className={buttonSecondary}>
                Go to Search
                <IconArrowRight className="h-4 w-4" />
              </Link>
            </section>
          ) : (
            <>
          <section
            className={`${cardClass} ${cardPad} mt-4`}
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
                  {hasFilters ? ` (from ${allLeadsCount} saved)` : ""}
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
                          <span className="break-words text-sm font-semibold text-ink">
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
            </>
          ) : null}
        </>
      )}
    </div>
  );
}
