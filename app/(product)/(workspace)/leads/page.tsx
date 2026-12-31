import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import {
  CategoryBadge,
  PriorityBadge,
  ResultOriginBadge,
  StatusBadge,
  TestDataBadge,
} from "@/components/app/Badges";
import AnalysisFeedback from "@/components/app/AnalysisFeedback";
import DataTable from "@/components/app/DataTable";
import {
  LocalLeadOutreachCard,
  LocalLeadWhatsAppLink,
} from "@/components/app/LocalLeadOutreach";
import {
  IconArrowLeft,
  IconArrowRight,
  IconExternal,
  IconSearch,
} from "@/components/app/icons";
import {
  badgeBase,
  buttonBase,
  buttonPrimary,
  buttonSecondary,
  buttonSmall,
  cardClass,
  emptyStateClass,
  inputClass,
  pageTitleClass,
  selectClass,
  tableCellClass,
  tableHeadCellClass,
  tableHeadClass,
  tableRowClass,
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
    : {
        ...DEFAULT_QUERY,
        q: undefined,
        status: undefined,
        priority: undefined,
        category: undefined,
        source: undefined,
      };

  const activeFilterCount = [
    query.q,
    query.status,
    query.priority,
    query.category,
    query.source,
  ].filter(Boolean).length;
  const hasFilters = activeFilterCount > 0;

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
  const end = Math.min(
    result.total,
    (result.page - 1) * result.limit + leads.length,
  );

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
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className={pageTitleClass}>Leads</h1>
          <p className="mt-1 text-sm text-body">
            Saved Threads leads and contacted local businesses.
          </p>
        </div>
        <Link href="/search" className={`${buttonPrimary} shrink-0`}>
          <IconSearch className="h-4 w-4" />
          New search
        </Link>
      </header>

      {!hasAnyLeads ? (
        <section
          className={emptyStateClass}
          aria-labelledby="leads-empty-title"
        >
          <div>
            <h2
              id="leads-empty-title"
              className="font-display text-base font-semibold text-ink"
            >
              No saved leads yet
            </h2>
            <p className="mx-auto mt-1 max-w-sm text-sm text-body">
              Run a search, review the results, and save the posts worth
              pursuing.
            </p>
          </div>
          <Link href="/search" className={buttonPrimary}>
            Find leads
            <IconArrowRight className="h-4 w-4" />
          </Link>
        </section>
      ) : (
        <>
          <nav
            className="inline-flex flex-wrap gap-1 rounded-control border border-line bg-surface p-1"
            aria-label="Lead source"
          >
            <Link
              href={pageHref(1)}
              aria-current={!isLocalView ? "page" : undefined}
              className={`${buttonBase} h-10 px-3.5 text-[0.8125rem] ${
                !isLocalView
                  ? "bg-accent-soft font-semibold text-accent-dark"
                  : "text-body hover:bg-paper"
              }`}
            >
              Threads
              <span className="tabular-nums opacity-70">{allLeadsCount}</span>
            </Link>
            <Link
              href="/leads?view=local"
              aria-current={isLocalView ? "page" : undefined}
              className={`${buttonBase} h-10 px-3.5 text-[0.8125rem] ${
                isLocalView
                  ? "bg-accent-soft font-semibold text-accent-dark"
                  : "text-body hover:bg-paper"
              }`}
            >
              Local
              <span className="tabular-nums opacity-70">
                {contactedLocalTotal}
              </span>
            </Link>
          </nav>

          {isLocalView ? (
            <section className="space-y-3" aria-label="Local business leads">
              {contactedLocalTotal > 0 ? (
                <>
                  <ul className="grid gap-3 xl:hidden" aria-label="Local business leads">
                    {contactedLocalLeads.map((lead) => {
                      return (
                        <li key={`local-${lead.id}`} className={`${cardClass} p-4`}>
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h2 className="break-words text-sm font-semibold text-ink">
                                {lead.name}
                              </h2>
                              <p className="mt-1 text-xs text-muted">
                                {[
                                  LOCAL_WEBSITE_STATUS_LABELS[lead.websiteStatus],
                                  lead.category,
                                  lead.rating !== null
                                    ? `${lead.rating.toFixed(1)}/5`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            </div>
                            <StatusBadge status="Contacted" />
                          </div>
                          {lead.address ? (
                            <p className="mt-2 text-[0.8125rem] leading-relaxed text-body">
                              {lead.address}
                            </p>
                          ) : null}
                          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                            {lead.phone ? (
                              <LocalLeadWhatsAppLink
                                lead={lead}
                                className="font-medium text-accent hover:underline"
                              >
                                {lead.phone}
                              </LocalLeadWhatsAppLink>
                            ) : (
                              <span className="text-muted">No phone</span>
                            )}
                            {lead.googleMapsUrl ? (
                              <a
                                href={lead.googleMapsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                              >
                                Maps
                                <IconExternal className="h-3.5 w-3.5" />
                              </a>
                            ) : null}
                            <span className="tabular-nums text-muted">
                              Contacted {formatDate(lead.contactedAt)}
                            </span>
                          </div>
                          <LocalLeadOutreachCard lead={lead} className="mt-3" />
                        </li>
                      );
                    })}
                  </ul>

                  <DataTable label="Local business leads table">
                    <colgroup>
                      <col className="w-[34%]" />
                      <col className="w-[20%]" />
                      <col className="w-[16%]" />
                      <col className="w-[18%]" />
                      <col className="w-[12%]" />
                    </colgroup>
                    <thead className={tableHeadClass}>
                      <tr>
                        <th scope="col" className={tableHeadCellClass}>
                          Business
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          Website
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          Phone
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          Contacted
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {contactedLocalLeads.map((lead) => {
                        return (
                          <Fragment key={`local-${lead.id}`}>
                          <tr className={tableRowClass}>
                            <td className={tableCellClass}>
                              <p className="break-words text-sm font-semibold text-ink">
                                {lead.name}
                              </p>
                              <p className="mt-1 break-words text-xs text-muted">
                                {[
                                  lead.category,
                                  lead.rating !== null
                                    ? `${lead.rating.toFixed(1)}/5`
                                    : null,
                                  lead.address,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            </td>
                            <td className={tableCellClass}>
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
                            </td>
                            <td className={`${tableCellClass} text-xs`}>
                              {lead.phone ? (
                                <LocalLeadWhatsAppLink
                                  lead={lead}
                                  className="font-medium text-accent hover:underline"
                                >
                                  {lead.phone}
                                </LocalLeadWhatsAppLink>
                              ) : (
                                <span className="text-muted">—</span>
                              )}
                            </td>
                            <td className={`${tableCellClass} text-xs tabular-nums text-body`}>
                              {formatDate(lead.contactedAt)}
                            </td>
                            <td className={tableCellClass}>
                              <Link
                                href="/local-leads"
                                className={`${buttonSmall} h-9 px-3 text-xs`}
                              >
                                Open
                              </Link>
                            </td>
                          </tr>
                          <tr>
                            <td colSpan={5} className="px-4 pb-4 pt-0">
                              <LocalLeadOutreachCard lead={lead} />
                            </td>
                          </tr>
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </DataTable>

                  {localTotalPages > 1 ? (
                    <nav
                      aria-label="Local business leads pagination"
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      {localSafePage > 1 ? (
                        <Link
                          href={localPageHref(localSafePage - 1)}
                          className={buttonSecondary}
                        >
                          <IconArrowLeft className="h-4 w-4" />
                          Previous
                        </Link>
                      ) : (
                        <span className="hidden sm:block" />
                      )}
                      <span className="order-first w-full text-center text-xs text-muted sm:order-none sm:w-auto">
                        Page {localSafePage} of {localTotalPages}
                      </span>
                      {localSafePage < localTotalPages ? (
                        <Link
                          href={localPageHref(localSafePage + 1)}
                          className={buttonSecondary}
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
                <section className={emptyStateClass}>
                  <div>
                    <h2 className="font-display text-base font-semibold text-ink">
                      No contacted local leads yet
                    </h2>
                    <p className="mx-auto mt-1 max-w-sm text-sm text-body">
                      Mark a local business as contacted in Local Leads to see it
                      here.
                    </p>
                  </div>
                  <Link href="/local-leads" className={buttonSecondary}>
                    Open Local Leads
                  </Link>
                </section>
              )}
            </section>
          ) : allLeadsCount === 0 ? (
            <section className={emptyStateClass}>
              <div>
                <h2 className="font-display text-base font-semibold text-ink">
                  No Threads leads saved yet
                </h2>
                <p className="mx-auto mt-1 max-w-sm text-sm text-body">
                  Run a search and save the posts you want to pursue.
                </p>
              </div>
              <Link href="/search" className={buttonSecondary}>
                Find leads
              </Link>
            </section>
          ) : (
            <section className="space-y-3" aria-label="Threads leads">
              <details
                className={cardClass}
                open={hasFilters || undefined}
              >
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 text-sm font-medium text-ink [&::-webkit-details-marker]:hidden">
                  <span>
                    Filters
                    {hasFilters ? (
                      <span className="ml-2 text-xs font-normal text-muted">
                        {activeFilterCount} active
                      </span>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted">
                    {result.total} of {allLeadsCount}
                  </span>
                </summary>
                <form
                  action="/leads"
                  method="get"
                  className="space-y-3 border-t border-line p-4"
                >
                  <input type="hidden" name="view" value="threads" />
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.5fr)_repeat(4,minmax(0,1fr))]">
                    <div className="sm:col-span-2 xl:col-span-1">
                      <label htmlFor="leads-q" className="sr-only">
                        Search leads
                      </label>
                      <input
                        id="leads-q"
                        name="q"
                        type="search"
                        defaultValue={query.q ?? ""}
                        placeholder="Search posts, authors, notes..."
                        maxLength={100}
                        autoComplete="off"
                        className={inputClass}
                      />
                    </div>
                    <div>
                      <label htmlFor="leads-status" className="sr-only">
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
                      <label htmlFor="leads-priority" className="sr-only">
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
                      <label htmlFor="leads-category" className="sr-only">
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
                      <label htmlFor="leads-source" className="sr-only">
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
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="submit" className={buttonPrimary}>
                      Apply filters
                    </button>
                    {hasFilters ? (
                      <Link href="/leads" className={buttonSecondary}>
                        Reset
                      </Link>
                    ) : null}
                    <span className="text-xs tabular-nums text-muted" role="status">
                      Showing {start}–{end} of {result.total}
                    </span>
                  </div>
                </form>
              </details>

              {leads.length === 0 ? (
                <section
                  className={emptyStateClass}
                  aria-labelledby="leads-no-match-title"
                >
                  <div>
                    <h2
                      id="leads-no-match-title"
                      className="font-display text-base font-semibold text-ink"
                    >
                      No leads match these filters
                    </h2>
                    <p className="mx-auto mt-1 max-w-sm text-sm text-body">
                      Try a different keyword or reset the filters.
                    </p>
                  </div>
                  <Link href="/leads" className={buttonSecondary}>
                    Reset filters
                  </Link>
                </section>
              ) : (
                <>
                  <ul className="grid gap-3 xl:hidden" aria-label="Threads leads">
                    {leads.map((lead) => {
                      const { post, analysis } = lead;
                      const note = lead.notes.trim();
                      return (
                        <li key={lead.id} className={`${cardClass} p-4`}>
                          <Link
                            href={`/leads/${lead.id}`}
                            className="block transition-colors hover:text-accent"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="break-words text-sm font-semibold text-ink">
                                {post.authorIdentifier
                                  ? `@${post.authorIdentifier}`
                                  : "Unknown author"}
                              </span>
                              <StatusBadge status={lead.status} />
                              <PriorityBadge priority={analysis.priority} />
                              <span className="ml-auto text-xs tabular-nums text-muted">
                                {analysis.score}/100
                              </span>
                            </div>
                            <p className="mt-2 line-clamp-3 break-words text-[0.8125rem] leading-relaxed text-body">
                              {truncate(post.content, 190)}
                            </p>
                            {note ? (
                              <p className="mt-1.5 line-clamp-1 break-words text-xs text-muted">
                                Note: {truncate(note, 120)}
                              </p>
                            ) : null}
                            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                              <span>{analysis.classification}</span>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                Saved {formatDate(lead.createdAt)}
                              </span>
                            </p>
                          </Link>
                          <div className="mt-3 border-t border-line pt-3">
                            <AnalysisFeedback
                              analysisId={analysis.id}
                              initialFeedback={analysis.feedback}
                              compact
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  <DataTable label="Threads leads table">
                    <colgroup>
                      <col className="w-[33%]" />
                      <col className="w-[14%]" />
                      <col className="w-[8%]" />
                      <col className="w-[10%]" />
                      <col className="w-[23%]" />
                      <col className="w-[12%]" />
                    </colgroup>
                    <thead className={tableHeadClass}>
                      <tr>
                        <th scope="col" className={tableHeadCellClass}>
                          Lead
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          Status
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          Score
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          Saved
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          Feedback
                        </th>
                        <th scope="col" className={tableHeadCellClass}>
                          <span className="sr-only">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {leads.map((lead) => {
                        const { post, analysis } = lead;
                        const note = lead.notes.trim();
                        return (
                          <tr key={lead.id} className={tableRowClass}>
                            <td className={tableCellClass}>
                              <Link
                                href={`/leads/${lead.id}`}
                                className="break-words text-sm font-semibold text-ink hover:text-accent"
                              >
                                {post.authorIdentifier
                                  ? `@${post.authorIdentifier}`
                                  : "Unknown author"}
                              </Link>
                              <p className="mt-1 line-clamp-2 break-words text-[0.8125rem] leading-relaxed text-body">
                                {truncate(post.content, 170)}
                              </p>
                              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                <CategoryBadge category={analysis.classification} />
                                <ResultOriginBadge
                                  source={post.source}
                                  communityId={post.communityId}
                                />
                                {post.source === "demo" ? <TestDataBadge /> : null}
                                {note ? (
                                  <span className="break-words text-xs text-muted">
                                    Note: {truncate(note, 60)}
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className={tableCellClass}>
                              <div className="flex flex-col items-start gap-1.5">
                                <StatusBadge status={lead.status} />
                                <PriorityBadge priority={analysis.priority} />
                              </div>
                            </td>
                            <td className={`${tableCellClass} text-sm font-semibold tabular-nums text-ink`}>
                              {analysis.score}
                              <span className="text-xs font-normal text-muted">
                                /100
                              </span>
                            </td>
                            <td className={`${tableCellClass} text-xs tabular-nums text-body`}>
                              {formatDate(lead.createdAt)}
                            </td>
                            <td className={tableCellClass}>
                              <AnalysisFeedback
                                analysisId={analysis.id}
                                initialFeedback={analysis.feedback}
                                compact
                              />
                            </td>
                            <td className={tableCellClass}>
                              <Link
                                href={`/leads/${lead.id}`}
                                className={`${buttonSmall} h-9 px-3 text-xs`}
                              >
                                Open
                              </Link>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </DataTable>

                  {result.page > 1 || result.hasMore ? (
                    <nav
                      aria-label="Leads pagination"
                      className="flex flex-wrap items-center justify-between gap-2"
                    >
                      {result.page > 1 ? (
                        <Link
                          href={pageHref(result.page - 1)}
                          className={buttonSecondary}
                        >
                          <IconArrowLeft className="h-4 w-4" />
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
                          className={buttonSecondary}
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
            </section>
          )}
        </>
      )}
    </div>
  );
}
