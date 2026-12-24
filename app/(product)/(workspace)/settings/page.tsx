import type { Metadata } from "next";
import Link from "next/link";
import { signOutAction } from "@/app/actions/auth";
import DeleteWorkspaceDataButton from "@/components/app/DeleteWorkspaceDataButton";
import RetrainLearningButton from "@/components/app/RetrainLearningButton";
import SettingsProfileForm from "@/components/app/SettingsProfileForm";
import SettingsScheduleForm, {
  type ScheduleFormValues,
  type ScheduleSourceOption,
} from "@/components/app/SettingsScheduleForm";
import ThreadsDisconnectButton from "@/components/app/ThreadsDisconnectButton";
import { ConnectorStateBadge, TestDataBadge } from "@/components/app/Badges";
import {
  IconAlert,
  IconArrowRight,
  IconCheck,
  IconLink,
  IconLogOut,
  IconShield,
  IconSparkles,
} from "@/components/app/icons";
import {
  alertSuccessClass,
  alertWarningClass,
  badgeBase,
  buttonPrimary,
  buttonSecondary,
  cardClass,
  cardPad,
  eyebrowClass,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { getAiProviderInfo } from "@/lib/ai";
import { requireUser } from "@/lib/auth";
import type { SearchSource } from "@/lib/domain";
import { getSearchLimits, isDemoMode, isThreadsConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { CONTACT_EMAIL, privacyMailto } from "@/lib/site";
import { listDataSourcesForUser } from "@/lib/services/data-sources";
import { getStore } from "@/lib/store";

export const metadata: Metadata = {
  title: "Settings",
  description:
    "Manage your profile, connected sources, AI analysis, and workspace data.",
};

type SettingsPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

type Notice = { tone: "success" | "warning"; message: string };

const THREADS_NOTICES: Record<string, Notice> = {
  connected: {
    tone: "success",
    message:
      "Threads connected. You can now choose Threads account as the data source on the Search page.",
  },
  denied: {
    tone: "warning",
    message:
      "Threads authorization was cancelled or denied. No account was connected.",
  },
  state: {
    tone: "warning",
    message:
      "The Threads authorization response could not be verified, so nothing was connected. Please try again.",
  },
  token: {
    tone: "warning",
    message:
      "Threads did not complete the connection. Please try again, or check the Threads app configuration on the server.",
  },
  unconfigured: {
    tone: "warning",
    message:
      "The Meta Threads API account connection is disabled on this deployment. Use the Threads (ckelepel) source on the Search page instead.",
  },
};

const pillConnected = `${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`;
const pillExpired = `${badgeBase} border-[#f0d49b] bg-warning-soft text-warning`;
const pillNeutral = `${badgeBase} border-line bg-paper text-muted`;

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  const user = await requireUser();
  const store = await getStore();
  const params = await searchParams;

  const [connection, dataSources, schedule, learningProfile] =
    await Promise.all([
      store.getConnection(user.id, "threads"),
      listDataSourcesForUser(user.id),
      store.getSearchSchedule(user.id),
      // Settings must still render if the learning profile table has not been
      // migrated yet; the Retrain button surfaces the safe error instead.
      store.getUserLearningProfile(user.id).catch(() => null),
    ]);
  const threadsConfigured = isThreadsConfigured();
  const otherSources = dataSources.filter(
    (source) => source.source !== "threads",
  );
  const provider = getAiProviderInfo();
  const demoMode = isDemoMode();
  const searchLimits = getSearchLimits();

  const scheduleSources: ScheduleSourceOption[] = dataSources
    .filter((source) => source.source !== "manual")
    .map((source) => ({
      source: source.source as SearchSource,
      label: source.label,
      state: source.state,
      available: source.available,
    }));
  const defaultScheduleSource: SearchSource =
    scheduleSources.find(
      (source) => source.source === "ckelepel_threads" && source.available,
    )?.source ??
    scheduleSources.find(
      (source) => source.source === "threads" && source.state === "connected",
    )?.source ??
    scheduleSources.find((source) => source.source === "demo")?.source ??
    "demo";
  const initialSchedule: ScheduleFormValues = {
    enabled: schedule?.enabled ?? false,
    goal: schedule?.goal ?? "",
    keywords: schedule?.keywords ?? [],
    source: schedule?.source ?? defaultScheduleSource,
    language: schedule?.language ?? "all",
    limit: Math.min(
      schedule?.limit ?? Math.min(20, searchLimits.maxResults),
      searchLimits.maxResults,
    ),
    autoReply: schedule?.autoReply ?? false,
    maxRepliesPerRun: schedule?.maxRepliesPerRun ?? 3,
  };
  const threadsConnected = connection?.connectionStatus === "connected";
  const threadsExpired = connection?.connectionStatus === "expired";
  const autoReplyAvailable = threadsConfigured && threadsConnected;
  const autoReplyUnavailableReason = !threadsConfigured
    ? "Auto-send is disabled on this deployment because the Meta Threads API is not enabled. The hourly search still runs and saves leads, but replies stay unsent."
    : threadsExpired
      ? "Your Threads connection is expired. Reconnect Threads above to enable auto-send."
      : !threadsConnected
        ? "Connect your Threads account above to enable auto-send. Until then, the hourly search still runs and saves leads."
        : null;

  const threadsKey =
    typeof params.threads === "string" ? params.threads : undefined;
  const notice = threadsKey ? THREADS_NOTICES[threadsKey] : undefined;

  return (
    <div>
      <header>
        <p className={eyebrowClass}>Workspace</p>
        <h1 className={`mt-2 ${pageTitleClass}`}>Settings</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-body">
          Manage your profile, connected sources, AI analysis, and workspace
          data. Each account has its own private workspace.
        </p>
      </header>

      {notice ? (
        <div
          className={`mt-5 ${
            notice.tone === "success" ? alertSuccessClass : alertWarningClass
          }`}
          role={notice.tone === "success" ? "status" : "alert"}
        >
          {notice.tone === "success" ? (
            <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          ) : (
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          )}
          <span>{notice.message}</span>
        </div>
      ) : null}

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.12fr)_minmax(0,1fr)] xl:items-start">
        <div className="min-w-0 space-y-6">
          <section className={`${cardClass} ${cardPad}`} aria-labelledby="settings-profile-title">
            <h2 id="settings-profile-title" className={sectionTitleClass}>
              Profile
            </h2>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Your account details. The email is used to sign in and cannot be
              changed here.
            </p>

            <dl className="mt-4 grid gap-3 rounded-[14px] border border-line bg-paper/60 p-3.5 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted">Email address</dt>
                <dd className="mt-1 break-all font-medium text-ink">
                  {user.email}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">Member since</dt>
                <dd className="mt-1 font-medium text-ink">
                  {formatDate(user.createdAt)}
                </dd>
              </div>
            </dl>

            <SettingsProfileForm initialFullName={user.fullName} />
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="settings-sources-title">
            <h2 id="settings-sources-title" className={sectionTitleClass}>
              Data sources
            </h2>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Choose where searches pull posts from. Live sources appear only
              when they are configured and available for your account. Sample
              data and manual import work without connecting an account.
            </p>

            <ul className="mt-4 space-y-4">
              {threadsConfigured || connection ? (
              <li className="rounded-[14px] border border-line bg-paper/60 p-4">
                <div className="flex flex-wrap items-start gap-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-ink text-white">
                    <IconLink className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-ink">Threads</p>
                      <span
                        className={
                          threadsConnected
                            ? pillConnected
                            : threadsExpired
                              ? pillExpired
                              : pillNeutral
                        }
                      >
                        {threadsConnected
                          ? "Connected"
                          : threadsExpired
                            ? "Expired"
                            : "Not connected"}
                      </span>
                      {threadsConnected && connection ? (
                        <span className="text-xs font-medium text-body">
                          @{connection.username}
                        </span>
                      ) : null}
                    </div>

                    {threadsConnected && connection ? (
                      <div className="mt-2 space-y-1.5 text-xs leading-relaxed text-body">
                        <p>
                          Search reads public Threads posts that your granted
                          permissions allow. Reply drafts are published from
                          your connected account only when you explicitly
                          confirm Send on a lead page, which requires the{" "}
                          <code className="font-mono text-[0.6875rem]">
                            threads_content_publish
                          </code>{" "}
                          permission.
                        </p>
                        <p>
                          Access token expires{" "}
                          {connection.tokenExpiresAt
                            ? formatDate(connection.tokenExpiresAt)
                            : "when revoked or replaced"}
                          . Tokens are encrypted at rest and never shown in the
                          browser.
                        </p>
                      </div>
                    ) : (
                      <p className="mt-2 text-xs leading-relaxed text-body">
                        {threadsExpired
                          ? "Your Threads connection expired. Reconnect to keep searching live posts."
                          : "Connect your Threads account to search live public posts. Sample data and manual import work without connecting."}
                      </p>
                    )}

                    {!threadsConfigured ? (
                      <p className={`${alertWarningClass} mt-3 text-xs`}>
                        <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>
                          The Meta Threads API connection is disabled on this
                          deployment. Use the Threads (ckelepel) source on the
                          Search page instead.
                        </span>
                      </p>
                    ) : null}

                    <div className="mt-3.5 flex flex-wrap items-center gap-2">
                      {threadsConfigured ? (
                        <a
                          href="/api/auth/threads"
                          className={
                            threadsConnected ? buttonSecondary : buttonPrimary
                          }
                        >
                          {threadsConnected
                            ? "Reconnect Threads"
                            : threadsExpired
                              ? "Reconnect Threads"
                              : "Connect Threads"}
                          <IconArrowRight className="h-4 w-4" />
                        </a>
                      ) : null}
                      {connection ? (
                        <ThreadsDisconnectButton username={connection.username} />
                      ) : null}
                    </div>
                  </div>
                </div>
              </li>
              ) : null}

              {otherSources.map((source) => (
                <li
                  key={source.source}
                  className="rounded-[14px] border border-line bg-paper/60 p-4"
                >
                  <div className="flex flex-wrap items-start gap-3">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
                      {source.source === "manual" ? (
                        <IconShield className="h-4 w-4" />
                      ) : source.source === "ckelepel_threads" ? (
                        <IconLink className="h-4 w-4" />
                      ) : (
                        <IconSparkles className="h-4 w-4" />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-sm font-semibold text-ink">
                          {source.label}
                        </p>
                        <ConnectorStateBadge state={source.state} />
                        {source.testData ? <TestDataBadge /> : null}
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-body">
                        {source.message}
                      </p>
                      {source.source === "manual" ? (
                        <Link
                          href="/search"
                          className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-accent underline-offset-4 hover:underline"
                        >
                          Open Search
                          <IconArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      ) : null}
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            <p className="mt-4 text-xs leading-relaxed text-muted">
              Disconnecting a source revokes the permission when the provider
              allows it and deletes the stored token. Searches, leads, notes,
              and drafts already in your workspace are kept until you delete
              them. You can delete individual search history entries from Search
              History.
            </p>
          </section>

          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="settings-schedule-title"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="settings-schedule-title" className={sectionTitleClass}>
                Hourly automation
              </h2>
              <span
                className={
                  initialSchedule.enabled ? pillConnected : pillNeutral
                }
              >
                {initialSchedule.enabled ? "Enabled" : "Paused"}
              </span>
            </div>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Configure a search that runs every hour with the same saved goal
              and keywords, analyzes fresh matching posts, and saves relevant
              leads automatically. Turn on auto-send to publish replies from
              your connected Threads account to the owners of posts found by
              that same goal during the hourly run.
            </p>
            <SettingsScheduleForm
              initial={initialSchedule}
              saved={{
                lastRunAt: schedule?.lastRunAt ?? null,
                lastRunStatus: schedule?.lastRunStatus ?? null,
                lastRunError: schedule?.lastRunError ?? null,
                lastFetchedCount: schedule?.lastFetchedCount ?? 0,
                lastRepliedCount: schedule?.lastRepliedCount ?? 0,
              }}
              sources={scheduleSources}
              maxKeywords={searchLimits.maxKeywords}
              maxResults={searchLimits.maxResults}
              autoReplyAvailable={autoReplyAvailable}
              autoReplyUnavailableReason={autoReplyUnavailableReason}
            />
          </section>
        </div>

        <div className="min-w-0 space-y-6">
          <section className={`${cardClass} ${cardPad}`} aria-labelledby="settings-ai-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="settings-ai-title" className={sectionTitleClass}>
                AI analysis
              </h2>
              <span
                className={
                  provider.kind === "groq" ? pillConnected : pillNeutral
                }
              >
                {provider.kind === "groq" ? "Groq" : "Local fallback"}
              </span>
            </div>
            <p className="mt-3 text-sm font-medium text-ink">
              {provider.kind === "groq"
                ? `Groq (${provider.model})`
                : "Deterministic local analyzer"}
            </p>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              {provider.kind === "groq"
                ? "New posts and reply drafts are analyzed with Groq. Public post text is sent to Groq for classification and drafting only. Your API key stays on the server."
                : "GROQ_API_KEY is not set, so posts are classified and reply drafts are written by a deterministic local analyzer. Results are repeatable but less nuanced than a language model."}
            </p>
            <ul className="mt-3.5 space-y-2 text-xs leading-relaxed text-body">
              <li className="flex gap-2">
                <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <span>
                  Categories: Website Development, Website Redesign,
                  E-commerce Website, Web Application, Looking for Web
                  Developer, General Business Discussion, and Not Relevant.
                </span>
              </li>
              <li className="flex gap-2">
                <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <span>
                  Scores combine intent, relevance, specificity, and
                  opportunity. High priority starts at 75, Medium at 50.
                </span>
              </li>
              <li className="flex gap-2">
                <span aria-hidden="true" className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
                <span>
                  Reply drafts are suggestions only and are not sent unless you
                  confirm Send on a lead page or turn on auto-send in Hourly
                  automation. Manual sending requires the optional Meta Threads
                  API connection and a confirmed reply before it is published
                  from your connected account.
                </span>
              </li>
            </ul>
            <Link
              href="/privacy-policy#ai-and-providers"
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-accent underline-offset-4 hover:underline"
            >
              AI providers in the Privacy Policy
              <IconArrowRight className="h-3.5 w-3.5" />
            </Link>
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="settings-learning-title">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="settings-learning-title" className={sectionTitleClass}>
                Feedback learning
              </h2>
              <span
                className={learningProfile ? pillConnected : pillNeutral}
              >
                {learningProfile ? "Profile active" : "Not trained yet"}
              </span>
            </div>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Relevant and Not relevant feedback is saved immediately, but the
              learned profile normally rebuilds on the hourly schedule. Use
              Retrain now to rebuild it from your latest feedback right away so
              new searches and analyses use it without waiting.
            </p>
            <dl className="mt-4 grid gap-3 rounded-[14px] border border-line bg-paper/60 p-3.5 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-muted">
                  Feedback items
                </dt>
                <dd className="mt-1 font-medium text-ink">
                  {learningProfile?.feedbackCount ?? 0}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">
                  Last trained
                </dt>
                <dd className="mt-1 font-medium text-ink">
                  {learningProfile
                    ? formatDate(learningProfile.lastLearnedAt)
                    : "Never"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">Relevant</dt>
                <dd className="mt-1 font-medium text-ink">
                  {learningProfile?.relevantCount ?? 0}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted">
                  Not relevant
                </dt>
                <dd className="mt-1 font-medium text-ink">
                  {learningProfile?.irrelevantCount ?? 0}
                </dd>
              </div>
            </dl>
            <div className="mt-4">
              <RetrainLearningButton />
            </div>
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="settings-privacy-title">
            <h2 id="settings-privacy-title" className={sectionTitleClass}>
              Privacy and data
            </h2>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              Read how we access, use, store, and share information in the{" "}
              <Link
                href="/privacy-policy"
                className="font-medium text-accent underline-offset-4 hover:underline"
              >
                Privacy Policy
              </Link>
              .
            </p>

            <div className="mt-4 rounded-[14px] border border-line bg-paper/60 p-3.5">
              <p className="text-sm font-medium text-ink">
                Delete workspace data
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-body">
                This removes your saved leads, notes, reply drafts, search
                history, analyses, imported posts, hourly automation schedule,
                and Threads connection right away, so you do not need to wait
                for a request. Your login stays active and you can start fresh
                at any time. Individual search history entries can also be
                deleted from Search History.
              </p>
              <div className="mt-3">
                <DeleteWorkspaceDataButton />
              </div>
            </div>

            <div className="mt-3.5 rounded-[14px] border border-line bg-paper/60 p-3.5">
              <p className="text-sm font-medium text-ink">
                Delete your account
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-body">
                To remove your login and profile as well, email{" "}
                <a
                  href={privacyMailto}
                  className="font-medium text-accent underline decoration-accent-line underline-offset-4 hover:text-accent-dark"
                >
                  {CONTACT_EMAIL}
                </a>{" "}
                with the subject &ldquo;Privacy Request&rdquo;. We may ask for
                details to verify that you control the account before we act.
              </p>
            </div>

            <p className="mt-3.5 text-xs leading-relaxed text-muted">
              Workspace data is kept while your account is active or until you
              delete it, unless the Privacy Policy says otherwise. If you
              disconnect Threads, we keep your existing workspace data until you
              delete it.
            </p>
          </section>

          <section className={`${cardClass} ${cardPad}`} aria-labelledby="settings-account-title">
            <h2 id="settings-account-title" className={sectionTitleClass}>
              Session
            </h2>
            <p className="mt-1.5 text-[0.8125rem] leading-relaxed text-body">
              {demoMode
                ? "This workspace runs in local demo mode. Accounts and data are stored in a local demo database on this server."
                : "This workspace runs on Supabase. Your account and workspace data are stored in your project with row level security."}
            </p>
            <form action={signOutAction} className="mt-4">
              <button type="submit" className={buttonSecondary}>
                <IconLogOut className="h-4 w-4" />
                Sign out
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
