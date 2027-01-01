import type { Metadata } from "next";
import Link from "next/link";
import { signOutAction } from "@/app/actions/auth";
import ContentSettingsForm from "@/components/app/ContentSettingsForm";
import DeleteWorkspaceDataButton from "@/components/app/DeleteWorkspaceDataButton";
import RetrainLearningButton from "@/components/app/RetrainLearningButton";
import SettingsProfileForm from "@/components/app/SettingsProfileForm";
import SettingsScheduleForm, {
  type ScheduleFormValues,
  type ScheduleSourceOption,
} from "@/components/app/SettingsScheduleForm";
import ThreadsDisconnectButton from "@/components/app/ThreadsDisconnectButton";
import ThreadsHomeFeedCookieForm from "@/components/app/ThreadsHomeFeedCookieForm";
import { ConnectorStateBadge } from "@/components/app/Badges";
import {
  IconAlert,
  IconArrowRight,
  IconCheck,
  IconLogOut,
} from "@/components/app/icons";
import {
  alertSuccessClass,
  alertWarningClass,
  badgeBase,
  buttonPrimary,
  buttonSecondary,
  cardClass,
  cardPad,
  pageTitleClass,
  sectionTitleClass,
} from "@/components/app/ui";
import { getAiProviderInfo } from "@/lib/ai";
import { requireUser } from "@/lib/auth";
import {
  THREADS_COMMUNITIES,
  defaultThreadsCommunityIds,
  normalizeSearchSource,
  normalizeThreadsCommunityIds,
  type SearchSource,
  type ThreadsCommunityId,
} from "@/lib/domain";
import { getSearchLimits, isThreadsConfigured } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { normalizeLearnedPreferences } from "@/lib/learning-preferences";
import { isThreadsHomeFeedOwner } from "@/lib/owner";
import { CONTACT_EMAIL, privacyMailto } from "@/lib/site";
import { listDataSourcesForUser } from "@/lib/services/data-sources";
import { getContentSettingsData } from "@/lib/services/content";
import { getThreadsHomeFeedCookieStatusForUser } from "@/lib/services/threads-home-feed";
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
      "Threads did not complete the connection. Please try again.",
  },
  unconfigured: {
    tone: "warning",
    message:
      "Threads account connection is not available right now. Use Live Threads search on the Search page instead.",
  },
};

const pillConnected = `${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`;
const pillExpired = `${badgeBase} border-[#f0d49b] bg-warning-soft text-warning`;
const pillNeutral = `${badgeBase} border-line bg-paper text-muted`;

export default async function SettingsPage({ searchParams }: SettingsPageProps) {
  const user = await requireUser();
  const store = await getStore();
  const params = await searchParams;

  const isOwner = isThreadsHomeFeedOwner(user);
  const [
    connection,
    dataSources,
    schedule,
    learningProfile,
    homeFeedCookie,
    contentSettings,
  ] = await Promise.all([
      store.getConnection(user.id, "threads"),
      listDataSourcesForUser(user.id),
      store.getSearchSchedule(user.id),
      // Settings must still render if the learning profile table has not been
      // migrated yet; the Retrain button surfaces the safe error instead.
      store.getUserLearningProfile(user.id).catch(() => null),
      isOwner
        ? getThreadsHomeFeedCookieStatusForUser(user.id, store, user).catch(
            () => ({ hasCookie: false, updatedAt: null }),
          )
        : Promise.resolve({ hasCookie: false, updatedAt: null }),
      getContentSettingsData().catch(() => ({
        available: false as const,
        reason: "Tech content automation is not available right now.",
      })),
    ]);
  const threadsStatus = dataSources.find(
    (source) => source.source === "threads",
  );
  const threadsConfigured = threadsStatus
    ? threadsStatus.state !== "not_configured"
    : isThreadsConfigured();
  const otherSources = dataSources.filter(
    (source) => source.source !== "threads",
  );
  const provider = getAiProviderInfo();
  const searchLimits = getSearchLimits();
  const learnedPreferences = learningProfile
    ? normalizeLearnedPreferences(learningProfile.preferences)
    : null;

  const scheduleSources: ScheduleSourceOption[] = dataSources
    .filter(
      (source) => source.source !== "manual" && source.source !== "demo",
    )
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
    scheduleSources[0]?.source ??
    "ckelepel_threads";
  const normalizedScheduleSource = schedule
    ? normalizeSearchSource(schedule.source)
    : null;
  const savedScheduleSource =
    normalizedScheduleSource && normalizedScheduleSource !== "demo"
      ? normalizedScheduleSource
      : defaultScheduleSource;
  const savedCommunityIds = normalizeThreadsCommunityIds(
    schedule?.communityIds ?? [],
  );
  const initialCommunityIds: ThreadsCommunityId[] =
    isOwner && savedScheduleSource === "ckelepel_threads"
      ? savedCommunityIds.length > 0
        ? savedCommunityIds
        : defaultThreadsCommunityIds()
      : [];
  const initialSchedule: ScheduleFormValues = {
    enabled: schedule?.enabled ?? false,
    goal: schedule?.goal ?? "",
    keywords: schedule?.keywords ?? [],
    source: savedScheduleSource,
    language: schedule?.language ?? "all",
    limit: Math.min(
      schedule?.limit ?? Math.min(20, searchLimits.maxResults),
      searchLimits.maxResults,
    ),
    autoReply: schedule?.autoReply ?? false,
    maxRepliesPerRun: schedule?.maxRepliesPerRun ?? 3,
    communityIds: initialCommunityIds,
  };
  const threadsConnected = connection?.connectionStatus === "connected";
  const threadsExpired = connection?.connectionStatus === "expired";
  const autoReplyAvailable = threadsConfigured && threadsConnected;
  const autoReplyUnavailableReason = !threadsConfigured
    ? "Auto-send is currently unavailable. The scheduled search still runs and saves leads, but replies stay unsent."
    : threadsExpired
      ? "Your Threads connection is expired. Reconnect Threads above to enable auto-send."
      : !threadsConnected
        ? "Connect your Threads account above to enable auto-send. Until then, the scheduled search still runs and saves leads."
        : null;

  const threadsKey =
    typeof params.threads === "string" ? params.threads : undefined;
  const notice = threadsKey ? THREADS_NOTICES[threadsKey] : undefined;

  return (
    <div className="space-y-5">
      <header>
        <h1 className={pageTitleClass}>Settings</h1>
        <p className="mt-1 max-w-xl text-sm text-body">
          Profile, sources, automation, and workspace data.
        </p>
      </header>

      {notice ? (
        <div
          className={
            notice.tone === "success" ? alertSuccessClass : alertWarningClass
          }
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

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] xl:items-start">
        <div className="min-w-0 space-y-5">
          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="settings-profile-title"
          >
            <h2 id="settings-profile-title" className={sectionTitleClass}>
              Profile
            </h2>
            <dl className="mt-3 flex flex-col gap-1 text-xs text-muted sm:flex-row sm:flex-wrap sm:gap-x-5">
              <div className="min-w-0">
                <dt className="inline">Email </dt>
                <dd className="inline break-all font-medium text-ink">
                  {user.email}
                </dd>
              </div>
              <div>
                <dt className="inline">Member since </dt>
                <dd className="inline font-medium text-ink">
                  {formatDate(user.createdAt)}
                </dd>
              </div>
            </dl>
            <SettingsProfileForm initialFullName={user.fullName} />
          </section>

          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="settings-sources-title"
          >
            <h2 id="settings-sources-title" className={sectionTitleClass}>
              Data sources
            </h2>

            <ul className="mt-3 divide-y divide-line">
              {threadsConfigured || connection ? (
                <li className="pb-4">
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

                  {!threadsConnected ? (
                    <p className="mt-1.5 text-xs leading-relaxed text-body">
                      {threadsExpired
                        ? "Connection expired. Reconnect to keep searching live posts."
                        : "Connect Threads to search live public posts."}
                    </p>
                  ) : null}

                  {!threadsConfigured ? (
                    <p className={`${alertWarningClass} mt-3 text-xs`}>
                      <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Threads connection is unavailable right now. Use Live
                        Threads search instead.
                      </span>
                    </p>
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {threadsConfigured ? (
                      <a
                        href="/api/auth/threads"
                        className={
                          threadsConnected ? buttonSecondary : buttonPrimary
                        }
                      >
                        {threadsConnected || threadsExpired
                          ? "Reconnect Threads"
                          : "Connect Threads"}
                        <IconArrowRight className="h-4 w-4" />
                      </a>
                    ) : null}
                    {connection ? (
                      <ThreadsDisconnectButton username={connection.username} />
                    ) : null}
                  </div>
                </li>
              ) : null}

              {otherSources.map((source) => {
                const healthy =
                  source.state === "available" ||
                  source.state === "connected";
                return (
                  <li key={source.source} className="py-4 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-ink">
                        {source.label}
                      </p>
                      <ConnectorStateBadge state={source.state} />
                    </div>
                    {!healthy && source.message ? (
                      <p className="mt-1 text-xs leading-relaxed text-body">
                        {source.message}
                      </p>
                    ) : null}
                    {source.source === "manual" ? (
                      <Link
                        href="/search"
                        className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline"
                      >
                        Open Search
                        <IconArrowRight className="h-3.5 w-3.5" />
                      </Link>
                    ) : null}
                    {source.source === "ckelepel_threads" && isOwner ? (
                      <ThreadsHomeFeedCookieForm initial={homeFeedCookie} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>

          <section
            id="tech-content-automation"
            className={`${cardClass} ${cardPad} scroll-mt-6`}
            aria-labelledby="settings-content-title"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="settings-content-title" className={sectionTitleClass}>
                Tech content automation
              </h2>
              <span
                className={
                  contentSettings.available && contentSettings.data.settings.enabled
                    ? pillConnected
                    : pillNeutral
                }
              >
                {contentSettings.available
                  ? contentSettings.data.settings.enabled
                    ? "Enabled"
                    : "Paused"
                  : "Unavailable"}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">
              Publish two standalone tech Threads posts per WIB day with
              preview, approval, insight snapshots, and learned posting times.
            </p>
            <ContentSettingsForm
              initial={
                contentSettings.available
                  ? contentSettings.data.settings
                  : {
                      userId: user.id,
                      enabled: false,
                      autoPublish: false,
                      region: "US",
                      language: "id",
                      topicFocus: "",
                      tone: "casual",
                      writingStyle: "conversational",
                      technicalDepth: "intermediate",
                      maxCharacters: 500,
                      autoRevision: true,
                      maxRevision: 2,
                      duplicateDetection: true,
                      humanApproval: true,
                      primaryAudience: "Software developers",
                      secondaryAudience:
                        "Tech enthusiasts, freelancers, startup founders, business owners, digital product builders",
                      writingPersonality:
                        "Hands-on builder sharing practical observations",
                      lastRunAt: null,
                      lastRunStatus: null,
                      lastRunError: null,
                      createdAt: "",
                      updatedAt: "",
                    }
              }
              slotSelection={
                contentSettings.available
                  ? contentSettings.data.slotSelection
                  : null
              }
              connectionStatus={
                contentSettings.available
                  ? contentSettings.data.connectionStatus
                  : connection?.connectionStatus ?? "not_connected"
              }
              available={contentSettings.available}
              unavailableReason={
                contentSettings.available
                  ? undefined
                  : contentSettings.reason
              }
            />
            <Link
              href="/content"
              className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-accent hover:underline"
            >
              Open Tech Content dashboard
              <IconArrowRight className="h-3.5 w-3.5" />
            </Link>
          </section>

          <section
            id="hourly-automation"
            className={`${cardClass} ${cardPad} scroll-mt-6`}
            aria-labelledby="settings-schedule-title"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="settings-schedule-title" className={sectionTitleClass}>
                20-minute automation
              </h2>
              <span
                className={
                  initialSchedule.enabled ? pillConnected : pillNeutral
                }
              >
                {initialSchedule.enabled ? "Enabled" : "Paused"}
              </span>
            </div>
            <p className="mt-1 text-xs text-muted">
              Runs your saved search every 20 minutes and saves matching leads.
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
              communities={isOwner ? THREADS_COMMUNITIES : []}
              maxKeywords={searchLimits.maxKeywords}
              maxResults={searchLimits.maxResults}
              autoReplyAvailable={autoReplyAvailable}
              autoReplyUnavailableReason={autoReplyUnavailableReason}
            />
          </section>
        </div>

        <div className="min-w-0 space-y-5">
          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="settings-ai-title"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="settings-ai-title" className={sectionTitleClass}>
                AI analysis
              </h2>
              <span
                className={
                  provider.kind !== "heuristic" ? pillConnected : pillNeutral
                }
              >
                {provider.kind !== "heuristic" ? "Active" : "Built-in"}
              </span>
            </div>
            <p className="mt-2 text-sm font-medium text-ink">
              {provider.kind !== "heuristic"
                ? provider.model
                : "Built-in analyzer"}
            </p>
            <p className="mt-1 text-xs leading-relaxed text-body">
              Classifies, scores, and drafts replies. Review output before
              acting on it.
            </p>
            <Link
              href="/privacy-policy#ai-and-providers"
              className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              How AI is used
              <IconArrowRight className="h-3.5 w-3.5" />
            </Link>
          </section>

          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="settings-learning-title"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="settings-learning-title" className={sectionTitleClass}>
                Feedback learning
              </h2>
              <span className={learningProfile ? pillConnected : pillNeutral}>
                {learningProfile ? "Active" : "Not trained"}
              </span>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs text-muted">Feedback</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">
                  {learningProfile?.feedbackCount ?? 0}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Relevant</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">
                  {learningProfile?.relevantCount ?? 0}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Not relevant</dt>
                <dd className="mt-0.5 font-semibold tabular-nums text-ink">
                  {learningProfile?.irrelevantCount ?? 0}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Last trained</dt>
                <dd className="mt-0.5 font-semibold text-ink">
                  {learningProfile
                    ? formatDate(learningProfile.lastLearnedAt)
                    : "Never"}
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-body">
              Feedback retrains automatically on every Relevant / Not relevant
              label and in the 20-minute background sweep. Learned signals
              personalize the next search plan, candidate ranking, analysis
              calibration, and auto-lead filtering.
            </p>
            {learningProfile && learnedPreferences ? (
              <div className="mt-4 space-y-3 text-xs">
                {learnedPreferences.relevanceCauses.length > 0 ? (
                  <div>
                    <p className="font-medium text-ink">
                      Signals from relevant feedback
                    </p>
                    <ul className="mt-1 list-disc space-y-1 pl-4 text-body">
                      {learnedPreferences.relevanceCauses
                        .slice(0, 4)
                        .map((cause) => (
                          <li key={cause}>{cause}</li>
                        ))}
                    </ul>
                  </div>
                ) : null}
                {learnedPreferences.preferredTopics.length > 0 ||
                learnedPreferences.preferredKeywords.length > 0 ? (
                  <div>
                    <p className="font-medium text-ink">Learned preferences</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {Array.from(
                        new Set([
                          ...learnedPreferences.preferredTopics,
                          ...learnedPreferences.preferredKeywords,
                        ]),
                      )
                        .slice(0, 12)
                        .map((term) => (
                          <span
                            key={term}
                            className={`${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`}
                          >
                            {term}
                          </span>
                        ))}
                    </div>
                  </div>
                ) : null}
                {learnedPreferences.suppressedTopics.length > 0 ||
                learnedPreferences.suppressedKeywords.length > 0 ? (
                  <div>
                    <p className="font-medium text-ink">
                      Downranked from not-relevant feedback
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {Array.from(
                        new Set([
                          ...learnedPreferences.suppressedTopics,
                          ...learnedPreferences.suppressedKeywords,
                        ]),
                      )
                        .slice(0, 12)
                        .map((term) => (
                          <span
                            key={term}
                            className={`${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`}
                          >
                            {term}
                          </span>
                        ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="mt-4">
              <RetrainLearningButton />
            </div>
          </section>

          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="settings-privacy-title"
          >
            <h2 id="settings-privacy-title" className={sectionTitleClass}>
              Privacy and data
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-body">
              See how data is handled in the{" "}
              <Link
                href="/privacy-policy"
                className="font-medium text-accent hover:underline"
              >
                Privacy Policy
              </Link>
              .
            </p>

            <div className="mt-4 border-t border-line pt-4">
              <p className="text-sm font-medium text-ink">
                Delete workspace data
              </p>
              <p className="mt-1 text-xs leading-relaxed text-body">
                Removes leads, notes, replies, history, analyses, and the
                Threads connection. Your login stays active.
              </p>
              <div className="mt-3">
                <DeleteWorkspaceDataButton />
              </div>
            </div>

            <p className="mt-4 border-t border-line pt-3 text-xs leading-relaxed text-body">
              To delete your account too, email{" "}
              <a
                href={privacyMailto}
                className="font-medium text-accent hover:underline"
              >
                {CONTACT_EMAIL}
              </a>{" "}
              with the subject &ldquo;Privacy Request&rdquo;.
            </p>
          </section>

          <section
            className={`${cardClass} ${cardPad}`}
            aria-labelledby="settings-account-title"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="settings-account-title" className={sectionTitleClass}>
                Session
              </h2>
              <form action={signOutAction}>
                <button type="submit" className={buttonSecondary}>
                  <IconLogOut className="h-4 w-4" />
                  Sign out
                </button>
              </form>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
