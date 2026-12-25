import type { Metadata } from "next";
import Link from "next/link";
import { ScheduleRunStatusBadge } from "@/components/app/Badges";
import RunScheduleButton from "@/components/app/RunScheduleButton";
import {
  IconAlert,
  IconArrowRight,
  IconBolt,
  IconCheck,
  IconClock,
} from "@/components/app/icons";
import {
  alertSuccessClass,
  alertWarningClass,
  badgeBase,
  buttonPrimary,
  buttonSecondary,
  buttonSmall,
  cardClass,
  cardPad,
  emptyStateClass,
  eyebrowClass,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { requireUser } from "@/lib/auth";
import {
  DATA_SOURCE_LABELS,
  type SearchSchedule,
  type SearchScheduleRun,
} from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Automation",
  description:
    "Monitor hourly automation status, results, and complete run history.",
};

type AutomationPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

const pillEnabled = `${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`;
const pillPaused = `${badgeBase} border-line bg-paper text-muted`;

function parsePage(value: string | string[] | undefined): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw || !/^\d+$/.test(raw)) return 1;
  return Math.min(10_000, Math.max(1, Number(raw)));
}

function scheduleLabel(
  schedule: Pick<SearchSchedule, "goal" | "keywords">,
): string {
  return schedule.goal.trim() || schedule.keywords.join(", ") || "Saved search";
}

function nextHour(now: Date): Date {
  const next = new Date(now);
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(next.getUTCHours() + 1);
  return next;
}

function formatDuration(startedAt: string, finishedAt: string): string {
  const started = Date.parse(startedAt);
  const finished = Date.parse(finishedAt);
  if (!Number.isFinite(started) || !Number.isFinite(finished)) return "-";
  const ms = Math.max(0, finished - started);
  if (ms < 1_000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return `${minutes}m ${seconds}s`;
}

function RunMetrics({ run }: { run: SearchScheduleRun }) {
  return (
    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-body">
      <span>{run.fetchedCount} fetched</span>
      <span aria-hidden="true" className="text-muted">
        ·
      </span>
      <span>{run.leadsSavedCount} leads saved</span>
      <span aria-hidden="true" className="text-muted">
        ·
      </span>
      <span>{run.repliedCount} auto-sent</span>
      {run.analysisPending ? (
        <>
          <span aria-hidden="true" className="text-muted">
            ·
          </span>
          <span className="text-warning">Analysis continues next hour</span>
        </>
      ) : null}
    </p>
  );
}

export default async function AutomationPage({
  searchParams,
}: AutomationPageProps) {
  const user = await requireUser();
  const store = await getStore();
  const params = await searchParams;
  const page = parsePage(params.page);
  const limit = 20;
  const offset = (page - 1) * limit;

  const [schedule, runs, latestRuns, totalRuns] = await Promise.all([
    store.getSearchSchedule(user.id),
    store.listSearchScheduleRuns(user.id, limit, offset).catch(() => []),
    store.listSearchScheduleRuns(user.id, 1, 0).catch(() => []),
    store.countSearchScheduleRuns(user.id).catch(() => 0),
  ]);
  const hasMore = offset + runs.length < totalRuns;
  const totalPages = Math.max(1, Math.ceil(totalRuns / limit));
  const latestRun = latestRuns[0] ?? null;

  const now = new Date();
  const upcomingRun = nextHour(now);
  const lastRunMs = schedule?.lastRunAt ? Date.parse(schedule.lastRunAt) : NaN;
  const updatedMs = schedule ? Date.parse(schedule.updatedAt) : NaN;
  const latestActivityMs = Math.max(
    Number.isFinite(lastRunMs) ? lastRunMs : 0,
    Number.isFinite(updatedMs) ? updatedMs : 0,
  );
  const stale =
    Boolean(schedule?.enabled) &&
    latestActivityMs > 0 &&
    now.getTime() - latestActivityMs >= 2 * 60 * 60 * 1_000;

  return (
    <div>
      <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className={eyebrowClass}>Automation</p>
          <h1 className={`mt-2 ${pageTitleClass}`}>Hourly Automation</h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
            See whether hourly automation is active, what the latest run
            found, and every run recorded with its start time, finish time,
            results, and notes.
          </p>
        </div>
        <div className="flex flex-col items-stretch gap-2 sm:items-end">
          {schedule ? <RunScheduleButton /> : null}
          <Link
            href="/settings#hourly-automation"
            className={`${schedule ? buttonSecondary : buttonPrimary} shrink-0`}
          >
            {schedule ? "Edit schedule" : "Set up automation"}
            <IconArrowRight className="h-4 w-4" />
          </Link>
          {schedule ? (
            <p className="max-w-xs text-xs leading-relaxed text-muted sm:text-right">
              Run now uses your saved goal, keywords, filters, and auto-send
              setting.
            </p>
          ) : null}
        </div>
      </header>

      {!schedule ? (
        <section
          className={`${cardClass} ${cardPad} mt-6`}
          aria-labelledby="automation-empty-title"
        >
          <div className={emptyStateClass}>
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconBolt className="h-5 w-5" />
            </span>
            <div>
              <h2
                id="automation-empty-title"
                className="font-display text-lg font-medium tracking-[-0.02em] text-ink"
              >
                Hourly automation is not set up yet
              </h2>
              <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-body">
                Save a goal or keywords in Settings to run the search every
                hour, save relevant leads automatically, and optionally send
                replies to High priority posts.
              </p>
            </div>
            <Link
              href="/settings#hourly-automation"
              className={buttonPrimary}
            >
              Set up in Settings
              <IconArrowRight className="h-4 w-4" />
            </Link>
          </div>
        </section>
      ) : (
        <>
          {stale ? (
            <div className={`${alertWarningClass} mt-5`} role="status">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Hourly automation is enabled, but no run has been recorded
                since{" "}
                {formatDateTime(new Date(latestActivityMs))}. Automatic hourly
                runs may be delayed or not reaching this workspace yet. Use
                Run now to test the saved setup while the hourly trigger is
                checked.
              </span>
            </div>
          ) : schedule.enabled ? (
            <div className={`${alertSuccessClass} mt-5`} role="status">
              <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {latestRun
                  ? `Hourly automation is active. The next run is due ${formatDateTime(upcomingRun)}.`
                  : `Hourly automation is enabled. The first run is due ${formatDateTime(upcomingRun)}.`}
              </span>
            </div>
          ) : (
            <div className={`${alertWarningClass} mt-5`} role="status">
              <IconClock className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Hourly automation is paused. Saved settings are kept, and no
                automatic run will start until you enable it again.
              </span>
            </div>
          )}

          <section
            className={`${cardClass} ${cardPad} mt-6`}
            aria-labelledby="automation-status-title"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="automation-status-title"
                    className={sectionTitleClass}
                  >
                    Current schedule
                  </h2>
                  <span
                    className={
                      schedule.enabled ? pillEnabled : pillPaused
                    }
                  >
                    {schedule.enabled ? "Enabled" : "Paused"}
                  </span>
                </div>
                <p className="mt-2 break-words text-sm font-medium text-ink">
                  {scheduleLabel(schedule)}
                </p>
                {schedule.goal.trim() && schedule.keywords.length > 0 ? (
                  <p className="mt-1 break-words text-xs leading-relaxed text-muted">
                    Keywords: {schedule.keywords.join(", ")}
                  </p>
                ) : null}
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 px-3.5 py-1.5 text-xs font-medium text-body">
                Every hour at the top of the hour
              </div>
            </div>

            <dl className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">Next run</dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {schedule.enabled
                    ? formatDateTime(upcomingRun)
                    : "Paused"}
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">
                  Last run recorded
                </dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {schedule.lastRunAt
                    ? formatDateTime(schedule.lastRunAt)
                    : "Not run yet"}
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">Source</dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {DATA_SOURCE_LABELS[schedule.source]}
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5">
                <dt className="text-xs font-medium text-muted">
                  Posts per hour
                </dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  Up to {schedule.limit}
                </dd>
              </div>
              <div className="rounded-[14px] border border-line bg-paper/60 p-3.5 sm:col-span-2 xl:col-span-4">
                <dt className="text-xs font-medium text-muted">Auto-send</dt>
                <dd className="mt-1.5 text-sm font-medium text-ink">
                  {schedule.autoReply
                    ? `On, up to ${schedule.maxRepliesPerRun} replies per hour. Only High priority posts scoring 75 or higher are eligible.`
                    : "Off. Relevant posts are saved as leads for manual follow-up."}
                </dd>
              </div>
            </dl>

            {latestRun ? (
              <div className="mt-5 rounded-[14px] border border-line bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">
                    Latest run
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`${badgeBase} border-line bg-paper text-muted`}>
                      {latestRun.trigger === "manual"
                        ? "Manual run"
                        : "Hourly run"}
                    </span>
                    <ScheduleRunStatusBadge status={latestRun.status} />
                  </div>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-muted">
                  Started{" "}
                  <time dateTime={latestRun.startedAt}>
                    {formatDateTime(latestRun.startedAt)}
                  </time>{" "}
                  · Finished{" "}
                  <time dateTime={latestRun.finishedAt}>
                    {formatDateTime(latestRun.finishedAt)}
                  </time>{" "}
                  · Duration{" "}
                  {formatDuration(latestRun.startedAt, latestRun.finishedAt)}
                </p>
                <RunMetrics run={latestRun} />
                {latestRun.errorMessage ? (
                  <p className="mt-2 break-words text-xs leading-relaxed text-warning">
                    {latestRun.errorMessage}
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {latestRun.searchHistoryId ? (
                    <Link
                      href={`/history/${latestRun.searchHistoryId}`}
                      className={`${buttonSmall} h-8 px-3 text-xs`}
                    >
                      View search results
                      <IconArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  ) : null}
                  <Link
                    href="/leads"
                    className="text-xs font-medium text-accent underline-offset-4 hover:underline"
                  >
                    Open leads
                  </Link>
                </div>
              </div>
            ) : (
              <div className="mt-5 rounded-[14px] border border-dashed border-line-strong bg-paper/50 p-4 text-xs leading-relaxed text-muted">
                No run has been recorded for this schedule yet. Each hourly
                run and manual Run now execution will appear in the history
                below with its timestamp and results.
              </div>
            )}
          </section>
        </>
      )}

      <section
        className={`${cardClass} ${cardPad} mt-6`}
        aria-labelledby="automation-history-title"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconClock className="h-4 w-4" />
            </span>
            <h2 id="automation-history-title" className={sectionTitleClass}>
              Run history
            </h2>
          </div>
          <p className="text-xs text-muted" role="status">
            {totalRuns} {totalRuns === 1 ? "run" : "runs"}
            {totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ""}
          </p>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-muted">
          Every hourly sweep and manual run is listed with its start time,
          finish time, duration, fetched posts, saved leads, auto-sent replies,
          and any notes.
        </p>

        {runs.length === 0 ? (
          <div className={`${emptyStateClass} mt-4`}>
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent">
              <IconBolt className="h-5 w-5" />
            </span>
            <div>
              <p className="text-sm font-medium text-ink">
                No automation runs yet
              </p>
              <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">
                Runs will appear here after the next scheduled hour or after
                you use Run now.
              </p>
            </div>
          </div>
        ) : (
          <ul className="mt-4 divide-y divide-line">
            {runs.map((run) => (
              <li key={run.id} className="py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-ink">
                        {scheduleLabel(run)}
                      </span>
                      <span
                        className={`${badgeBase} border-line bg-paper text-muted`}
                      >
                        {run.trigger === "manual" ? "Manual run" : "Hourly run"}
                      </span>
                      <ScheduleRunStatusBadge status={run.status} />
                    </div>
                    <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                      <span>
                        Started{" "}
                        <time dateTime={run.startedAt}>
                          {formatDateTime(run.startedAt)}
                        </time>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Finished{" "}
                        <time dateTime={run.finishedAt}>
                          {formatDateTime(run.finishedAt)}
                        </time>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Duration{" "}
                        {formatDuration(run.startedAt, run.finishedAt)}
                      </span>
                    </p>
                    <RunMetrics run={run} />
                    {run.goal.trim() && run.keywords.length > 0 ? (
                      <p className="mt-1 break-words text-xs text-muted">
                        Keywords: {run.keywords.join(", ")}
                      </p>
                    ) : null}
                    {run.errorMessage ? (
                      <p className="mt-1.5 break-words text-xs leading-relaxed text-warning">
                        {run.errorMessage}
                      </p>
                    ) : null}
                  </div>
                  {run.searchHistoryId ? (
                    <Link
                      href={`/history/${run.searchHistoryId}`}
                      className={`${buttonSmall} h-8 shrink-0 px-3 text-xs`}
                      aria-label={`View search results from ${formatDateTime(run.startedAt)}`}
                    >
                      View results
                    </Link>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}

        {page > 1 || hasMore ? (
          <nav
            aria-label="Automation history pagination"
            className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4"
          >
            {page > 1 ? (
              <Link
                href={page === 2 ? "/automation" : `/automation?page=${page - 1}`}
                className={buttonSecondary}
              >
                Previous
              </Link>
            ) : (
              <span />
            )}
            <span className="text-xs text-muted">
              Page {page} of {totalPages}
            </span>
            {hasMore ? (
              <Link
                href={`/automation?page=${page + 1}`}
                className={buttonSecondary}
              >
                Next
                <IconArrowRight className="h-4 w-4" />
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </section>
    </div>
  );
}
