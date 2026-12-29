import type { Metadata } from "next";
import Link from "next/link";
import SearchHistoryList from "@/components/app/SearchHistoryList";
import {
  ConnectorStateBadge,
  PriorityBadge,
  StatusBadge,
} from "@/components/app/Badges";
import {
  IconArrowRight,
  IconSearch,
  IconShield,
  IconSparkles,
} from "@/components/app/icons";
import {
  buttonPrimary,
  buttonSmall,
  cardClass,
  cardPad,
  emptyStateClass,
  eyebrowClass,
  inputClass,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { getAiProviderInfo } from "@/lib/ai";
import { requireUser } from "@/lib/auth";
import {
  LEAD_CATEGORIES,
  LEAD_STATUSES,
  PRIORITIES,
} from "@/lib/domain";
import { formatDate, truncate } from "@/lib/format";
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
  barClass,
}: {
  label: string;
  count: number;
  total: number;
  barClass: string;
}) {
  const pct = total > 0 ? Math.round((count / total) * 100) : 0;
  return (
    <li>
      <div className="flex items-baseline justify-between gap-3 text-[0.8125rem]">
        <span className="min-w-0 truncate text-body" title={label}>
          {label}
        </span>
        <span className="shrink-0 font-mono text-xs font-medium text-ink">
          {count}
          <span className="text-muted"> ({pct}%)</span>
        </span>
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-paper"
        aria-hidden="true"
      >
        <div
          className={`h-full rounded-full ${barClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </li>
  );
}

const PRIORITY_BARS: Record<string, string> = {
  High: "bg-accent",
  Medium: "bg-[#e3a73b]",
  Low: "bg-[#b8bdd0]",
};

export default async function DashboardPage() {
  const user = await requireUser();
  const store = await getStore();
  const [leadSummary, history, dataSources] = await Promise.all([
    store.getLeadDashboardSummary
      ? store.getLeadDashboardSummary(user.id).catch(() => null)
      : Promise.resolve(null),
    store.listSearchHistory(user.id, 8),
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
  const priorityCounts = PRIORITIES.map((priority) => ({
    label: priority,
    count: leadSummary
      ? (leadSummary.priorityCounts[priority] ?? 0)
      : (fallbackLeads ?? []).filter(
          (lead) => lead.analysis.priority === priority,
        ).length,
  }));
  const categoryCounts = LEAD_CATEGORIES.map((category) => ({
    label: category,
    count: leadSummary
      ? (leadSummary.categoryCounts[category] ?? 0)
      : (fallbackLeads ?? []).filter(
          (lead) => lead.analysis.classification === category,
        ).length,
  }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count);

  const stats = [
    { label: "Total leads", value: total, hint: "Saved to your pipeline" },
    { label: "High priority", value: highPriority, hint: "Score 75 or higher" },
    { label: "In progress", value: inProgress, hint: "Qualified or Contacted" },
    { label: "Converted", value: converted, hint: "Won work" },
  ];

  const aiTitle =
    provider.kind === "groq" ? provider.model : "Built-in analyzer";
  const aiNote =
    provider.kind === "groq"
      ? "New posts and reply drafts are analyzed with AI. Public post text is sent for analysis only."
      : "New posts and reply drafts are analyzed by the built-in analyzer.";

  const displayName = user.fullName.trim() || user.email.split("@")[0] || "there";

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Overview</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Dashboard</h1>
          <p className="mt-2 max-w-2xl break-words text-sm leading-relaxed text-body">
            Welcome back, {displayName}. Track your pipeline and start a new
            search in seconds.
          </p>
        </div>
        <Link href="/search" className={`${buttonPrimary} shrink-0`}>
          <IconSearch className="h-4 w-4" />
          New search
        </Link>
      </header>

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="quick-search-title"
      >
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-center">
          <div>
            <h2 id="quick-search-title" className={sectionTitleClass}>
              Quick search
            </h2>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Describe what you want to find to open Search and analyze
              matching posts right away with the live source available to your
              account.
            </p>
          </div>
          <form
            action="/search"
            method="get"
            className="flex flex-col gap-2 sm:flex-row"
          >
            <input type="hidden" name="run" value="1" />
            <label htmlFor="quick-goal" className="sr-only">
              Your goal
            </label>
            <input
              id="quick-goal"
              name="goal"
              type="search"
              required
              minLength={3}
              maxLength={300}
              placeholder="e.g. cari customer yang butuh website"
              autoComplete="off"
              className={`${inputClass} sm:min-w-0 sm:flex-1`}
            />
            <button type="submit" className={`${buttonPrimary} shrink-0`}>
              <IconSearch className="h-4 w-4" />
              Search
            </button>
          </form>
        </div>
      </section>

      <dl className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <div key={stat.label} className={`${cardClass} ${cardPad}`}>
            <dt className="font-mono text-[0.6875rem] font-medium uppercase tracking-[0.14em] text-muted">
              {stat.label}
            </dt>
            <dd className="mt-2">
              <span className="font-display text-[2.1rem] font-medium leading-none tracking-[-0.03em] text-ink">
                {stat.value}
              </span>
              <p className="mt-2 text-xs text-muted">{stat.hint}</p>
            </dd>
          </div>
        ))}
      </dl>

      {total === 0 ? (
        <section className={`${emptyStateClass} mt-6`} aria-labelledby="empty-dashboard-title">
          <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
            <IconSparkles className="h-5 w-5" />
          </span>
          <div>
            <h2
              id="empty-dashboard-title"
              className="font-display text-lg font-medium tracking-[-0.02em] text-ink"
            >
              No leads yet
            </h2>
            <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-body">
              Run a goal search, review the analyzed posts, and save the ones
              worth pursuing. You can also paste a post manually on the Search
              page.
            </p>
          </div>
          <Link href="/search" className={buttonPrimary}>
            Find leads
            <IconArrowRight className="h-4 w-4" />
          </Link>
        </section>
      ) : (
        <div className="mt-6 grid gap-6 lg:grid-cols-3">
          <section className={`${cardClass} ${cardPad}`} aria-labelledby="dash-pipeline-title">
            <h2 id="dash-pipeline-title" className={sectionTitleClass}>
              Pipeline by status
            </h2>
            <ul className="mt-4 space-y-3">
              {statusCounts.map((item) => (
                <DistributionRow
                  key={item.label}
                  label={item.label}
                  count={item.count}
                  total={total}
                  barClass="bg-accent"
                />
              ))}
            </ul>
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="dash-priority-title">
            <h2 id="dash-priority-title" className={sectionTitleClass}>
              Priority mix
            </h2>
            <ul className="mt-4 space-y-3">
              {priorityCounts.map((item) => (
                <DistributionRow
                  key={item.label}
                  label={item.label}
                  count={item.count}
                  total={total}
                  barClass={PRIORITY_BARS[item.label] ?? "bg-accent"}
                />
              ))}
            </ul>
            <p className="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-muted">
              High is 75 or above, Medium is 50 to 74, and Low is below 50.
            </p>
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="dash-category-title">
            <h2 id="dash-category-title" className={sectionTitleClass}>
              Lead categories
            </h2>
            {categoryCounts.length === 0 ? (
              <p className="mt-4 text-sm text-muted">
                Categories appear once you save leads.
              </p>
            ) : (
              <ul className="mt-4 space-y-3">
                {categoryCounts.map((item) => (
                  <DistributionRow
                    key={item.label}
                    label={item.label}
                    count={item.count}
                    total={total}
                    barClass="bg-[#7d8fff]"
                  />
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] xl:items-start">
        <div className="min-w-0 space-y-6">
          <section className={`${cardClass} ${cardPad}`} aria-labelledby="dash-recent-leads-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="dash-recent-leads-title" className={sectionTitleClass}>
                Recent leads
              </h2>
              <Link
                href="/leads"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-4 hover:underline"
              >
                View all
                <IconArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            {recentLeads.length === 0 ? (
              <p className="mt-4 text-sm leading-relaxed text-muted">
                Saved leads will appear here. Start with a search to find
                website development opportunities.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {recentLeads.map((lead) => (
                  <li key={lead.id} className="py-3.5 first:pt-1 last:pb-0">
                    <Link
                      href={`/leads/${lead.id}`}
                      className="group block rounded-[10px]"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-all text-sm font-semibold text-ink transition-colors group-hover:text-accent">
                          {lead.post.authorIdentifier
                            ? `@${lead.post.authorIdentifier}`
                            : "Unknown author"}
                        </span>
                        <StatusBadge status={lead.status} />
                        <PriorityBadge priority={lead.analysis.priority} />
                      </div>
                      <p className="mt-1.5 break-words text-[0.8125rem] leading-relaxed text-body">
                        {truncate(lead.post.content, 140)}
                      </p>
                      <p className="mt-1.5 text-xs text-muted">
                        {lead.analysis.classification} · Saved{" "}
                        {formatDate(lead.createdAt)}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="dash-recent-searches-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="dash-recent-searches-title" className={sectionTitleClass}>
                Recent searches
              </h2>
              <Link
                href="/history"
                className="inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-4 hover:underline"
              >
                Search history
                <IconArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
            <div className="mt-4">
              <SearchHistoryList items={history.slice(0, 5)} />
            </div>
          </section>
        </div>

        <aside aria-label="Sources and AI" className="min-w-0">
          <section className={`${cardClass} ${cardPad}`} aria-labelledby="dash-sources-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="dash-sources-title" className={sectionTitleClass}>
                Sources and AI
              </h2>
              <Link href="/settings" className={buttonSmall}>
                Manage
                <IconArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <ul className="mt-4 space-y-4">
              {dataSources
                .filter(
                  (source) =>
                    !(
                      source.source === "threads" &&
                      source.state === "not_configured"
                    ),
                )
                .map((source) => {
                const icon =
                  source.source === "threads" ? (
                    <IconSearch className="h-4 w-4" />
                  ) : source.source === "ckelepel_threads" ? (
                    <IconShield className="h-4 w-4" />
                  ) : source.source === "manual" ? (
                    <IconArrowRight className="h-4 w-4" />
                  ) : (
                    <IconSparkles className="h-4 w-4" />
                  );
                return (
                  <li key={source.source} className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                      {icon}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-medium text-ink">
                          {source.label}
                        </p>
                        <ConnectorStateBadge state={source.state} />
                      </div>
                      <p className="mt-0.5 text-xs leading-relaxed text-body">
                        {source.message}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="mt-5 rounded-[14px] border border-line bg-paper/70 p-3.5">
              <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                AI analysis
              </p>
              <p className="mt-1.5 text-sm font-medium text-ink">{aiTitle}</p>
              <p className="mt-1 text-xs leading-relaxed text-body">{aiNote}</p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
