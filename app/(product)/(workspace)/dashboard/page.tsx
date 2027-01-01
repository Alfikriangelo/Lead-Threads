import type { Metadata } from "next";
import Link from "next/link";
import SearchHistoryList from "@/components/app/SearchHistoryList";
import {
  ConnectorStateBadge,
  PriorityBadge,
  StatusBadge,
} from "@/components/app/Badges";
import { IconArrowRight, IconSearch } from "@/components/app/icons";
import {
  buttonPrimary,
  buttonSmall,
  cardClass,
  cardPad,
  emptyStateClass,
  inputClass,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { getAiProviderInfo } from "@/lib/ai";
import { requireUser } from "@/lib/auth";
import { LEAD_STATUSES } from "@/lib/domain";
import { truncate } from "@/lib/format";
import { listDataSourcesForUser } from "@/lib/services/data-sources";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Dashboard",
  description: "Leads, searches, and pipeline overview for your workspace.",
};

function DistributionRow({
  label,
  count,
  total,
}: {
  label: string;
  count: number;
  total: number;
}) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-[0.8125rem]">
        <span className="min-w-0 truncate text-body">{label}</span>
        <span className="shrink-0 tabular-nums text-muted">
          <span className="font-semibold text-ink">{count}</span>
          <span className="ml-1 text-xs">{pct}%</span>
        </span>
      </div>
      <div
        className="mt-1.5 h-1 overflow-hidden rounded-full bg-paper"
        aria-hidden="true"
      >
        <div
          className="h-full rounded-full bg-accent"
          style={{ width: `${pct}%` }}
        />
      </div>
    </li>
  );
}

export default async function DashboardPage() {
  const user = await requireUser();
  const store = await getStore();
  const [leadSummary, history, dataSources] = await Promise.all([
    store.getLeadDashboardSummary
      ? store.getLeadDashboardSummary(user.id).catch(() => null)
      : Promise.resolve(null),
    store.listSearchHistory(user.id, 5),
    listDataSourcesForUser(user.id),
  ]);
  const fallbackLeads =
    leadSummary === null ? await store.listLeads(user.id) : null;

  const provider = getAiProviderInfo();

  const total = leadSummary ? leadSummary.total : (fallbackLeads?.length ?? 0);
  const highPriority = leadSummary
    ? leadSummary.highPriority
    : (fallbackLeads ?? []).filter(
        (lead) => lead.analysis.priority === "High",
      ).length;
  const inProgress = leadSummary
    ? leadSummary.inProgress
    : (fallbackLeads ?? []).filter(
        (lead) => lead.status === "Qualified" || lead.status === "Contacted",
      ).length;
  const converted = leadSummary
    ? leadSummary.converted
    : (fallbackLeads ?? []).filter((lead) => lead.status === "Converted")
        .length;
  const recentLeads = leadSummary
    ? leadSummary.recentLeads
    : (fallbackLeads ?? []).slice(0, 5);

  const statusCounts = LEAD_STATUSES.map((status) => ({
    label: status,
    count: leadSummary
      ? (leadSummary.statusCounts[status] ?? 0)
      : (fallbackLeads ?? []).filter((lead) => lead.status === status).length,
  }));

  const stats = [
    { label: "Total leads", value: total },
    { label: "High priority", value: highPriority },
    { label: "In progress", value: inProgress },
    { label: "Converted", value: converted },
  ];

  const visibleSources = dataSources.filter(
    (source) =>
      !(source.source === "threads" && source.state === "not_configured"),
  );

  const displayName = user.fullName.trim() || user.email.split("@")[0] || "there";

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className={pageTitleClass}>Dashboard</h1>
          <p className="mt-1 text-sm text-body">Welcome back, {displayName}.</p>
        </div>
        <Link href="/search" className={`${buttonPrimary} shrink-0`}>
          <IconSearch className="h-4 w-4" />
          New search
        </Link>
      </header>

      <section className={cardClass} aria-label="Quick search">
        <form
          action="/search"
          method="get"
          className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center"
        >
          <input type="hidden" name="run" value="1" />
          <label htmlFor="quick-goal" className="sr-only">
            Describe what you want to find
          </label>
          <input
            id="quick-goal"
            name="goal"
            type="search"
            required
            minLength={3}
            maxLength={300}
            placeholder="Describe what you want to find, e.g. businesses needing a website"
            autoComplete="off"
            className={`${inputClass} sm:min-w-0 sm:flex-1`}
          />
          <button type="submit" className={`${buttonPrimary} shrink-0`}>
            <IconSearch className="h-4 w-4" />
            Search
          </button>
        </form>
      </section>

      <dl className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className={`${cardClass} p-4`}>
            <dt className="text-xs font-medium text-muted">{stat.label}</dt>
            <dd className="mt-1.5 font-display text-[1.75rem] font-semibold leading-none tracking-[-0.03em] tabular-nums text-ink">
              {stat.value}
            </dd>
          </div>
        ))}
      </dl>

      {total === 0 ? (
        <section
          className={emptyStateClass}
          aria-labelledby="empty-dashboard-title"
        >
          <div>
            <h2
              id="empty-dashboard-title"
              className="font-display text-base font-semibold text-ink"
            >
              No leads yet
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
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] xl:items-start">
          <div className="min-w-0 space-y-5">
            <section
              className={`${cardClass} ${cardPad}`}
              aria-labelledby="dash-recent-leads-title"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="dash-recent-leads-title" className={sectionTitleClass}>
                  Recent leads
                </h2>
                <Link
                  href="/leads"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                >
                  View all
                  <IconArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
              {recentLeads.length === 0 ? (
                <p className="mt-3 text-sm text-muted">No leads yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-line">
                  {recentLeads.map((lead) => (
                    <li key={lead.id}>
                      <Link
                        href={`/leads/${lead.id}`}
                        className="group block py-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="break-words text-sm font-semibold text-ink group-hover:text-accent">
                            {lead.post.authorIdentifier
                              ? `@${lead.post.authorIdentifier}`
                              : "Unknown author"}
                          </span>
                          <StatusBadge status={lead.status} />
                          <PriorityBadge priority={lead.analysis.priority} />
                          <span className="ml-auto text-xs tabular-nums text-muted">
                            {lead.analysis.score}/100
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 break-words text-[0.8125rem] leading-relaxed text-body">
                          {truncate(lead.post.content, 140)}
                        </p>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section
              className={`${cardClass} ${cardPad}`}
              aria-labelledby="dash-recent-searches-title"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="dash-recent-searches-title" className={sectionTitleClass}>
                  Recent searches
                </h2>
                <Link
                  href="/history"
                  className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                >
                  History
                  <IconArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
              <div className="mt-2">
                <SearchHistoryList items={history} />
              </div>
            </section>
          </div>

          <aside className="min-w-0 space-y-5" aria-label="Pipeline and sources">
            <section
              className={`${cardClass} ${cardPad}`}
              aria-labelledby="dash-pipeline-title"
            >
              <h2 id="dash-pipeline-title" className={sectionTitleClass}>
                Pipeline
              </h2>
              <ul className="mt-3 space-y-3">
                {statusCounts.map((item) => (
                  <DistributionRow
                    key={item.label}
                    label={item.label}
                    count={item.count}
                    total={total}
                  />
                ))}
              </ul>
            </section>

            <section
              className={`${cardClass} ${cardPad}`}
              aria-labelledby="dash-sources-title"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="dash-sources-title" className={sectionTitleClass}>
                  Sources
                </h2>
                <Link href="/settings" className={`${buttonSmall} h-8 px-3 text-xs`}>
                  Manage
                </Link>
              </div>
              <ul className="mt-2 divide-y divide-line">
                {visibleSources.map((source) => {
                  const healthy =
                    source.state === "available" ||
                    source.state === "connected";
                  return (
                    <li key={source.source} className="py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[0.8125rem] font-medium text-ink">
                          {source.label}
                        </span>
                        <ConnectorStateBadge state={source.state} />
                      </div>
                      {!healthy && source.message ? (
                        <p className="mt-1 text-xs text-muted">
                          {source.message}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 border-t border-line pt-3 text-xs text-muted">
                AI analysis ·{" "}
                <span className="font-medium text-body">
                  {provider.kind !== "heuristic"
                    ? provider.model
                    : "Built-in analyzer"}
                </span>
              </p>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
