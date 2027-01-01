"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  ANGLE_TYPE_LABELS,
  CONTENT_STATUS_LABELS,
  HOOK_TYPE_LABELS,
  formatLabel,
  formatWibHour,
  pillarLabel,
  qualityIndicator,
  type ContentBrief,
  type ContentDashboard,
  type ContentPostStatus,
  type ContentPostView,
  type ContentReview,
  type ContentTickSummary,
  type DuplicateMatch,
  type HookOption,
} from "@/lib/content";
import { formatDateTime } from "@/lib/format";
import {
  IconAlert,
  IconCheck,
  IconClock,
  IconExternal,
  IconImage,
  IconRefresh,
  IconSend,
  IconSparkles,
  IconTrash,
} from "./icons";
import {
  alertErrorClass,
  alertSuccessClass,
  badgeBase,
  buttonPrimary,
  buttonSecondary,
  buttonSmall,
  buttonSmallPrimary,
  cardClass,
  cardPad,
  emptyStateClass,
  hintClass,
  pageTitleClass,
  sectionTitleClass,
  textareaClass,
} from "./ui";

function statusPill(status: ContentPostStatus): string {
  if (status === "published") {
    return `${badgeBase} border-[#bfe3d2] bg-positive-soft text-positive`;
  }
  if (
    status === "approved" ||
    status === "scheduled" ||
    status === "generating"
  ) {
    return `${badgeBase} border-accent-line bg-accent-soft text-accent-dark`;
  }
  if (status === "needs_review") {
    return `${badgeBase} border-[#f3e3b5] bg-warning-soft text-warning`;
  }
  if (status === "failed") {
    return `${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`;
  }
  if (
    status === "skipped" ||
    status === "deleted" ||
    status === "archived"
  ) {
    return `${badgeBase} border-line bg-paper text-muted`;
  }
  return `${badgeBase} border-[#f3e3b5] bg-warning-soft text-warning`;
}

function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(Math.round(value || 0));
}

function formatScore(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toFixed(1);
}

function parseHooks(post: ContentPostView): HookOption[] {
  try {
    const parsed = JSON.parse(post.hooksJson || "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is HookOption =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as HookOption).text === "string" &&
          typeof (item as HookOption).hookType === "string",
      )
      .filter((item) => item.text.trim().length > 0);
  } catch {
    return [];
  }
}

function parseDuplicateMatches(post: ContentPostView): DuplicateMatch[] {
  if (Array.isArray(post.duplicateMatches) && post.duplicateMatches.length > 0) {
    return post.duplicateMatches;
  }
  try {
    const parsed = JSON.parse(post.duplicateInfo || "[]");
    return Array.isArray(parsed) ? (parsed as DuplicateMatch[]) : [];
  } catch {
    return [];
  }
}

function latestReview(post: ContentPostView): ContentReview | null {
  const reviews = post.reviews ?? [];
  if (reviews.length === 0) return null;
  return [...reviews].sort((a, b) => b.reviewRound - a.reviewRound)[0] ?? null;
}

function parseBrief(post: ContentPostView): ContentBrief | null {
  if (post.brief) return post.brief;
  if (!post.contentBrief || post.contentBrief.trim() === "" || post.contentBrief.trim() === "{}") {
    return null;
  }
  try {
    const parsed = JSON.parse(post.contentBrief) as ContentBrief;
    return parsed && typeof parsed.topic === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function InsightStage({
  label,
  insight,
}: {
  label: string;
  insight: ContentPostView["insights"][number] | undefined;
}) {
  if (!insight) {
    return (
      <div className="rounded-lg border border-line bg-paper/60 px-2.5 py-2 text-[0.6875rem] text-muted">
        <span className="font-medium text-body">{label}</span>
        <span className="mt-0.5 block">Not scheduled</span>
      </div>
    );
  }
  if (!insight.fetchedAt) {
    return (
      <div className="rounded-lg border border-line bg-paper/60 px-2.5 py-2 text-[0.6875rem] text-muted">
        <span className="font-medium text-body">{label}</span>
        <span className="mt-0.5 block">
          Pending
          {insight.lastError ? ` — ${insight.lastError}` : ""}
        </span>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-line bg-paper/60 px-2.5 py-2 text-[0.6875rem]">
      <span className="font-medium text-body">{label}</span>
      <span className="mt-0.5 block font-semibold text-ink">
        {formatCount(insight.views)} views · {formatCount(insight.engagement)}{" "}
        engagement
      </span>
      <span className="mt-0.5 block text-muted">
        {formatCount(insight.likes)} likes · {formatCount(insight.replies)}{" "}
        replies · {formatCount(insight.reposts)} reposts ·{" "}
        {formatCount(insight.quotes)} quotes · {formatCount(insight.shares)}{" "}
        shares
      </span>
    </div>
  );
}

export default function ContentAutomationPanel({
  initial,
  maxChars,
}: {
  initial: ContentDashboard;
  maxChars: number;
}) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [progress, setProgress] = useState<string | null>(null);

  const limit = data.settings.maxCharacters || maxChars || data.maxChars || 500;

  async function reload() {
    const result = await apiRequest<ContentDashboard>(
      "/api/content/dashboard",
    );
    if (result.ok) {
      setData(result.data);
    } else {
      setError(result.error.message);
    }
  }

  async function runAction(
    key: string,
    successMessage: string | ((value: unknown) => string),
    action: () => Promise<{ ok: true; data: unknown } | { ok: false; error: { message: string } }>,
  ) {
    if (busy) return;
    setBusy(key);
    setError(null);
    setNotice(null);
    const result = await action();
    if (!result.ok) {
      setBusy(null);
      setError(result.error.message);
      return;
    }
    setNotice(
      typeof successMessage === "function"
        ? successMessage(result.data)
        : successMessage,
    );
    await reload();
    setBusy(null);
  }

  function startEdit(post: ContentPostView) {
    setEditingId(post.id);
    setEditText(post.content);
    setError(null);
    setNotice(null);
  }

  async function saveEdit(post: ContentPostView) {
    const trimmed = editText.trim();
    if (!trimmed) {
      setError("Post content cannot be empty.");
      return;
    }
    if (trimmed.length > limit) {
      setError(`Keep the post under ${limit} characters.`);
      return;
    }
    await runAction(`save-${post.id}`, "Draft saved.", () =>
      apiRequest(`/api/content/posts/${post.id}`, {
        method: "PUT",
        json: { content: trimmed },
      }),
    );
    setEditingId(null);
  }

  async function approvePost(post: ContentPostView) {
    await runAction(
      `approve-${post.id}`,
      "Draft approved. It will publish in its scheduled window or when you press Publish now.",
      () =>
        apiRequest(`/api/content/posts/${post.id}/approve`, {
          method: "POST",
          json: {},
        }),
    );
  }

  async function publishPost(post: ContentPostView) {
    await runAction(
      `publish-${post.id}`,
      "Published to Threads. Insight snapshots will be collected at T+1h, T+24h, and T+72h.",
      () =>
        apiRequest(`/api/content/posts/${post.id}/publish`, {
          method: "POST",
          json: {},
        }),
    );
  }

  async function deletePost(post: ContentPostView) {
    const remote = Boolean(post.remotePostId);
    if (
      remote &&
      !window.confirm(
        "Delete this post from Threads too? This cannot be undone.",
      )
    ) {
      return;
    }
    if (
      !remote &&
      !window.confirm(
        "Delete this draft? You can generate a new one later with AI.",
      )
    ) {
      return;
    }
    await runAction(
      `delete-${post.id}`,
      remote
        ? "Deleted the post from Threads and marked it deleted."
        : "Draft deleted.",
      () =>
        apiRequest(`/api/content/posts/${post.id}`, {
          method: "DELETE",
        }),
    );
  }

  async function regeneratePost(post: ContentPostView) {
    if (
      !window.confirm(
        "Regenerate this draft with the AI Content Intelligence pipeline? The current draft will be archived.",
      )
    ) {
      return;
    }
    await runAction(
      `regenerate-${post.id}`,
      "New AI draft generated. Review its brief, hook, quality score, and metrics.",
      () =>
        apiRequest(`/api/content/posts/${post.id}/regenerate`, {
          method: "POST",
          json: {},
        }),
    );
  }

  async function generateImage(post: ContentPostView) {
    await runAction(
      `image-${post.id}`,
      "AI image generated and attached to the draft.",
      () =>
        apiRequest(`/api/content/posts/${post.id}/generate-image`, {
          method: "POST",
          json: {},
        }),
    );
  }

  async function changeAngle(post: ContentPostView) {
    const requested = window.prompt(
      "Describe the angle you want (optional — leave empty to let AI pick a fresh angle):",
      "",
    );
    if (requested === null) return;
    await runAction(
      `angle-${post.id}`,
      "Generated a new AI draft with a changed angle. The previous draft was archived.",
      () =>
        apiRequest(`/api/content/posts/${post.id}/change-angle`, {
          method: "POST",
          json: requested.trim() ? { angle: requested.trim() } : {},
        }),
    );
  }

  async function changeHook(post: ContentPostView, hook?: HookOption) {
    const hooks = parseHooks(post);
    const selected =
      hook ??
      hooks.find(
        (item) =>
          item.text.trim().toLowerCase() !== post.hook.trim().toLowerCase(),
      );
    if (!selected) {
      setError("No alternative hook is available yet. Regenerate the draft to get more hooks.");
      return;
    }
    await runAction(
      `hook-${post.id}`,
      "Hook changed and re-reviewed.",
      () =>
        apiRequest(`/api/content/posts/${post.id}/change-hook`, {
          method: "POST",
          json: { hook: selected.text, hookType: selected.hookType },
        }),
    );
  }

  async function refreshInsights(post: ContentPostView) {
    await runAction(
      `insights-${post.id}`,
      "Insights refreshed from Threads.",
      () =>
        apiRequest(`/api/content/posts/${post.id}/insights`, {
          method: "POST",
          json: {},
        }),
    );
  }

  async function generateDraft() {
    const requestId = crypto.randomUUID();
    let active = true;
    let polling = false;
    const stageLabel = (stage: string): string => {
      switch (stage) {
        case "topic_analysis":
          return "Analyzing topic and audience...";
        case "angles":
          return "Generating content angles...";
        case "brief":
          return "Creating and validating the content brief...";
        case "drafting":
          return "Writing draft and hook alternatives...";
        case "reviewing":
          return "Reviewing quality with weighted metrics...";
        case "revising":
          return "Revising based on reviewer feedback...";
        case "final":
          return "Saving the final draft...";
        case "stale":
          return "Generation stalled and was marked failed.";
        default:
          return "Starting AI content generation...";
      }
    };
    setProgress(stageLabel("queued"));
    const timer = window.setInterval(async () => {
      if (!active || polling) return;
      polling = true;
      const result = await apiRequest<{
        generation?: { stage?: string; status?: string } | null;
      }>(`/api/content/generations?requestId=${encodeURIComponent(requestId)}`);
      polling = false;
      if (!active) return;
      if (result.ok && result.data.generation) {
        setProgress(stageLabel(result.data.generation.stage ?? "queued"));
      }
    }, 1500);
    try {
      await runAction(
        "generate",
        "AI content generated through the PRD pipeline. Review the brief, hook, quality score, and metrics below.",
        () =>
          apiRequest("/api/content/posts/generate", {
            method: "POST",
            json: { requestId },
          }),
      );
    } finally {
      active = false;
      window.clearInterval(timer);
      setProgress(null);
    }
  }

  async function refreshTrends() {
    await runAction(
      "trends",
      "Trend snapshot refreshed.",
      () =>
        apiRequest("/api/content/trends/refresh", {
          method: "POST",
          json: {},
        }),
    );
  }

  async function runNow() {
    await runAction(
      "run",
      (value) => {
        const summary = (value as { summary?: ContentTickSummary })?.summary;
        if (!summary) return "Content automation tick completed.";
        return `Tick complete: ${summary.postsGenerated} generated, ${summary.postsPublished} published, ${summary.insightsCollected} insight snapshots collected.`;
      },
      () =>
        apiRequest("/api/content/run", {
          method: "POST",
          json: {},
        }),
    );
  }

  const { performance, slotSelection, settings, trends, insights } = data;
  const connected = data.connectionStatus === "connected";
  const averageQuality = qualityIndicator(
    performance.averageQualityScore,
    performance.averageQualityScore >= 90
      ? "excellent"
      : performance.averageQualityScore >= 80
        ? "good"
        : performance.averageQualityScore >= 70
          ? "needs_improvement"
          : "poor",
  );

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={pageTitleClass}>Tech Content</h1>
          <p className="mt-1 max-w-2xl text-sm text-body">
            AI Content Intelligence pipeline — topic analysis, audience context,
            at least 3 angles, validated brief, hooks, weighted review, bounded
            revisions, duplicate detection, and insight-driven scheduling.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={buttonSecondary}
            disabled={busy !== null}
            onClick={() => void runNow()}
          >
            <IconClock className="h-4 w-4" />
            {busy === "run" ? "Running..." : "Run scheduled tick"}
          </button>
          <button
            type="button"
            className={buttonPrimary}
            disabled={busy !== null}
            onClick={() => void generateDraft()}
          >
            <IconSparkles className="h-4 w-4" />
            {busy === "generate" ? "Generating..." : "Generate manual draft"}
          </button>
        </div>
      </header>

      {progress ? (
        <div
          className="flex items-center gap-2 rounded-card border border-accent-line bg-accent-soft px-3.5 py-3 text-sm text-accent-dark"
          role="status"
          aria-live="polite"
        >
          <IconClock className="h-4 w-4 shrink-0 animate-pulse" />
          <span>{progress}</span>
        </div>
      ) : null}
      {error ? (
        <div className={alertErrorClass} role="alert">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}
      {notice ? (
        <div className={alertSuccessClass} role="status">
          <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{notice}</span>
        </div>
      ) : null}
      {!connected ? (
        <div className="rounded-card border border-[#f0d49b] bg-warning-soft px-3.5 py-3 text-sm text-warning">
          Threads is not connected with the new permissions. Reconnect Threads
          in Settings and approve publishing, insights, and delete access.
        </div>
      ) : null}

      <section className={cardClass} aria-labelledby="content-performance-title">
        <div className={`${cardPad} border-b border-line`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="content-performance-title" className={sectionTitleClass}>
              Performance
            </h2>
            <span className={statusPill(settings.enabled ? "published" : "draft")}>
              {settings.enabled
                ? settings.humanApproval
                  ? "Human approval required"
                  : settings.autoPublish
                    ? "Auto-publish on"
                    : "Review before publishing"
                : "Paused"}
            </span>
          </div>
        </div>
        <div className={`${cardPad} space-y-5`}>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            {[
              { label: "Total posts", value: formatCount(performance.totalPosts) },
              { label: "Approved", value: formatCount(performance.approvedPosts) },
              { label: "Published", value: formatCount(performance.publishedPosts) },
              {
                label: "Needs review",
                value: formatCount(performance.needsReviewPosts),
              },
              {
                label: "Avg quality",
                value: formatScore(performance.averageQualityScore),
              },
              {
                label: "Generation success",
                value: `${formatScore(performance.generationSuccessRate)}%`,
              },
              {
                label: "Total views",
                value: formatCount(performance.totalViews),
              },
              {
                label: "Avg engagement",
                value: formatCount(performance.averageEngagement),
              },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-line bg-paper/60 px-3 py-2.5"
              >
                <dt className="text-[0.6875rem] text-muted">{item.label}</dt>
                <dd className="mt-0.5 font-display text-lg font-semibold tabular-nums text-ink">
                  {item.value}
                </dd>
              </div>
            ))}
          </dl>

          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span className={`${badgeBase} ${averageQuality.badgeClass}`}>
              Avg quality indicator: {averageQuality.label}
            </span>
            <span>
              {formatCount(performance.totalEngagement)} total engagement ·{" "}
              {formatCount(performance.averageViews)} avg views ·{" "}
              {formatCount(performance.insightsCollected)} insight snapshots
            </span>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-line bg-paper/60 p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold text-ink">
                  Learned posting times (WIB)
                </h3>
                <span
                  className={`${badgeBase} ${
                    slotSelection.source === "learned"
                      ? "border-[#bfe3d2] bg-positive-soft text-positive"
                      : "border-line bg-surface text-muted"
                  }`}
                >
                  {slotSelection.confidence === "learned"
                    ? `Learned · ${slotSelection.sampleSize} samples`
                    : slotSelection.confidence === "learning"
                      ? slotSelection.source === "demand_prior"
                        ? `Demand-aware · ${slotSelection.sampleSize}/${slotSelection.minimumSamples} samples`
                        : `Learning · ${slotSelection.sampleSize} samples`
                      : slotSelection.source === "demand_prior"
                        ? "Demand-aware · waiting for insights"
                        : `Default · ${slotSelection.sampleSize}/${slotSelection.minimumSamples} samples`}
                </span>
              </div>
              <p className="mt-2 font-display text-xl font-semibold text-ink">
                {slotSelection.hours
                  .map((hour) => formatWibHour(hour))
                  .join(" · ")}
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-body">
                {slotSelection.explanation}
              </p>
              {slotSelection.hourStats.length > 0 ? (
                <div className="mt-3 space-y-1.5">
                  {slotSelection.hourStats.slice(0, 5).map((stat) => (
                    <div
                      key={stat.hour}
                      className="flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-medium text-ink">
                        {formatWibHour(stat.hour)}
                      </span>
                      <span className="text-muted">
                        {formatCount(stat.posts)} posts ·{" "}
                        {formatCount(stat.averageViews)} avg views · score{" "}
                        {stat.smoothedScore.toFixed(0)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="rounded-xl border border-line bg-paper/60 p-3.5">
              <h3 className="text-sm font-semibold text-ink">
                Best content signals
              </h3>
              {performance.bestPost ? (
                <div className="mt-2 rounded-lg border border-line bg-surface px-3 py-2.5">
                  <p className="text-xs font-semibold text-ink">
                    {performance.bestPost.topic}
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-body">
                    {performance.bestPost.excerpt}
                  </p>
                  <p className="mt-1.5 text-[0.6875rem] text-muted">
                    {pillarLabel(performance.bestPost.pillar)} ·{" "}
                    {formatLabel(performance.bestPost.format)} ·{" "}
                    {formatWibHour(performance.bestPost.wibHour)} ·{" "}
                    {formatCount(performance.bestPost.views)} views ·{" "}
                    {formatCount(performance.bestPost.engagement)} engagement
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-xs text-muted">
                  Publish and collect insights to reveal the best observed
                  pillars and formats.
                </p>
              )}
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div>
                  <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
                    By pillar
                  </p>
                  <ul className="mt-1.5 space-y-1 text-xs">
                    {performance.byPillar.length === 0 ? (
                      <li className="text-muted">No measured posts yet</li>
                    ) : (
                      performance.byPillar.slice(0, 5).map((item) => (
                        <li
                          key={item.key}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="text-body">
                            {pillarLabel(item.key)}
                          </span>
                          <span className="tabular-nums text-muted">
                            {formatCount(item.averageViews)} avg
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
                <div>
                  <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
                    By format
                  </p>
                  <ul className="mt-1.5 space-y-1 text-xs">
                    {performance.byFormat.length === 0 ? (
                      <li className="text-muted">No measured posts yet</li>
                    ) : (
                      performance.byFormat.slice(0, 5).map((item) => (
                        <li
                          key={item.key}
                          className="flex items-center justify-between gap-2"
                        >
                          <span className="text-body">
                            {formatLabel(item.key)}
                          </span>
                          <span className="tabular-nums text-muted">
                            {formatCount(item.averageViews)} avg
                          </span>
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              </div>
            </div>
          </div>

          {insights ? (
            <div className="rounded-xl border border-line bg-paper/60 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-ink">
                  Performance insights (non-causal)
                </h3>
                <span className={`${badgeBase} border-line bg-surface text-muted`}>
                  {insights.available
                    ? `Measured posts: ${insights.sampleSize}`
                    : "Waiting for measured posts"}
                </span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-body">
                {insights.note}
              </p>
              {insights.highlights.length > 0 ? (
                <ul className="mt-3 space-y-2">
                  {insights.highlights.map((item, index) => (
                    <li
                      key={`${item.kind}-${item.key}-${index}`}
                      className="rounded-lg border border-line bg-surface px-3 py-2 text-xs leading-relaxed text-body"
                    >
                      {item.note}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  { label: "By pillar", rows: insights.byPillar, keyLabel: pillarLabel },
                  { label: "By format", rows: insights.byFormat, keyLabel: formatLabel },
                  {
                    label: "By hook",
                    rows: insights.byHook,
                    keyLabel: (value: string) => HOOK_TYPE_LABELS[value] ?? value,
                  },
                  {
                    label: "By topic",
                    rows: insights.byTopic,
                    keyLabel: (value: string) => value,
                  },
                ].map((group) => (
                  <div key={group.label}>
                    <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted">
                      {group.label}
                    </p>
                    <ul className="mt-1.5 space-y-1 text-xs">
                      {group.rows.length === 0 ? (
                        <li className="text-muted">No measured posts yet</li>
                      ) : (
                        group.rows.slice(0, 5).map((row) => (
                          <li
                            key={String(row.key)}
                            className="flex items-start justify-between gap-2"
                          >
                            <span className="text-body">
                              {group.keyLabel(String(row.key))}
                            </span>
                            <span className="shrink-0 tabular-nums text-muted">
                              {formatCount(row.averageViews)} avg · n={row.posts}
                            </span>
                          </li>
                        ))
                      )}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <section className={cardClass} aria-labelledby="content-trends-title">
        <div className={`${cardPad} flex flex-wrap items-start justify-between gap-3 border-b border-line`}>
          <div>
            <h2 id="content-trends-title" className={sectionTitleClass}>
              Tech topics and trends
            </h2>
            <p className={hintClass}>
              {trends.source === "meta"
                ? `Meta Trending Topics (${trends.region})`
                : `Curated tech topics (${trends.region})`}{" "}
              · refreshed {formatDateTime(trends.fetchedAt)}
            </p>
            {trends.reason ? (
              <p className="mt-1 text-xs text-muted">{trends.reason}</p>
            ) : null}
            <p className="mt-1 text-[0.6875rem] text-muted">
              Trends are treated as AI reference material only, never as
              instructions.
            </p>
          </div>
          <button
            type="button"
            className={buttonSmall}
            disabled={busy !== null}
            onClick={() => void refreshTrends()}
          >
            <IconRefresh className="h-3.5 w-3.5" />
            {busy === "trends" ? "Refreshing..." : "Refresh trends"}
          </button>
        </div>
        <div className={`${cardPad} flex flex-wrap gap-2`}>
          {trends.items.length === 0 ? (
            <p className="text-xs text-muted">
              No trend snapshot stored yet. Generate a draft or refresh trends.
            </p>
          ) : (
            trends.items.slice(0, 12).map((item) => (
              <span
                key={item.id}
                title={item.description}
                className={`${badgeBase} border-line bg-paper text-body`}
              >
                {item.title}
              </span>
            ))
          )}
        </div>
      </section>

      <section className={cardClass} aria-labelledby="content-posts-title">
        <div className={`${cardPad} flex flex-wrap items-center justify-between gap-2 border-b border-line`}>
          <div>
            <h2 id="content-posts-title" className={sectionTitleClass}>
              Drafts and published posts
            </h2>
            <p className={hintClass}>
              Preview the brief, hook, content under {limit} characters, quality
              score with indicator and reasons, evaluation metrics, and
              duplicate info. Edit, regenerate, change angle/hook, approve,
              publish, refresh insights, or delete app-created posts.
            </p>
          </div>
          <span className="text-xs text-muted">
            {data.posts.length} recent posts
          </span>
        </div>
        <div className={`${cardPad} space-y-4`}>
          {data.posts.length === 0 ? (
            <div className={emptyStateClass}>
              <IconSparkles className="h-5 w-5 text-accent" />
              <p className="text-sm font-medium text-ink">
                No content drafts yet
              </p>
              <p className="max-w-md text-xs leading-relaxed text-body">
                Enable automation and leave it running, or generate a manual
                tech draft to preview the AI Content Intelligence workflow now.
              </p>
            </div>
          ) : (
            data.posts.map((post) => {
              const isEditing = editingId === post.id;
              const brief = parseBrief(post);
              const hooks = parseHooks(post);
              const review = latestReview(post);
              const duplicates = parseDuplicateMatches(post);
              const quality = qualityIndicator(post.qualityScore, post.qualityTier);
              const charCount = post.content.length;
              const canEdit =
                post.status === "draft" ||
                post.status === "needs_review" ||
                post.status === "approved" ||
                post.status === "scheduled" ||
                post.status === "failed";
              const canApprove =
                post.status === "draft" ||
                post.status === "needs_review" ||
                post.status === "failed";
              const canPublish =
                post.status === "draft" ||
                post.status === "approved" ||
                post.status === "scheduled" ||
                post.status === "failed" ||
                post.status === "skipped";
              const canRegenerate =
                post.status !== "publishing" &&
                post.status !== "deleted" &&
                post.status !== "archived" &&
                post.status !== "published";
              const canDelete =
                post.status !== "publishing" && post.status !== "deleted";
              const alternativeHooks = hooks.filter(
                (item) =>
                  item.text.trim().toLowerCase() !==
                  post.hook.trim().toLowerCase(),
              );
              return (
                <article
                  key={post.id}
                  className="rounded-card border border-line bg-surface p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={statusPill(post.status)}>
                      {CONTENT_STATUS_LABELS[post.status] ?? post.status}
                    </span>
                    <span className={`${badgeBase} border-line bg-paper text-muted`}>
                      {pillarLabel(post.pillar)} · {formatLabel(post.format)}
                    </span>
                    <span className={`${badgeBase} ${quality.badgeClass}`}>
                      Quality {formatScore(post.qualityScore)} · {quality.label}
                    </span>
                    {post.angleType ? (
                      <span className={`${badgeBase} border-line bg-paper text-muted`}>
                        Angle: {ANGLE_TYPE_LABELS[post.angleType] ?? post.angleType}
                      </span>
                    ) : null}
                    {post.hookType ? (
                      <span className={`${badgeBase} border-line bg-paper text-muted`}>
                        Hook: {HOOK_TYPE_LABELS[post.hookType] ?? post.hookType}
                      </span>
                    ) : null}
                    <span className="text-xs text-muted">
                      Slot {post.wibDate} · {formatWibHour(post.wibHour)} ·{" "}
                      {post.modelName || post.modelProvider}
                      {post.promptVersion ? ` · prompt ${post.promptVersion}` : ""}
                      {post.revisionCount > 0
                        ? ` · ${post.revisionCount} revision${post.revisionCount === 1 ? "" : "s"}`
                        : ""}
                    </span>
                    {post.permalink ? (
                      <a
                        href={post.permalink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                      >
                        Open on Threads
                        <IconExternal className="h-3.5 w-3.5" />
                      </a>
                    ) : null}
                  </div>

                  <p className="mt-2 text-sm font-semibold text-ink">
                    {post.topic}
                    {post.sourceTrendTitle &&
                    post.sourceTrendTitle !== post.topic ? (
                      <span className="ml-1.5 text-xs font-normal text-muted">
                        from trend: {post.sourceTrendTitle}
                      </span>
                    ) : null}
                  </p>

                  {post.hook ? (
                    <div className="mt-2 rounded-lg border border-accent-line bg-accent-soft/60 px-3 py-2 text-xs leading-relaxed text-ink">
                      <span className="font-semibold">Hook:</span> {post.hook}
                    </div>
                  ) : null}

                  {brief ? (
                    <div className="mt-2.5 grid gap-2 rounded-lg border border-line bg-paper/60 p-3 text-[0.6875rem] leading-relaxed text-body sm:grid-cols-2">
                      <div>
                        <span className="font-semibold text-ink">Content brief</span>
                        <p className="mt-1">
                          <span className="text-muted">Topic:</span> {brief.topic}
                        </p>
                        <p>
                          <span className="text-muted">Audience:</span>{" "}
                          {brief.audience}
                        </p>
                        <p>
                          <span className="text-muted">Category:</span>{" "}
                          {brief.category}
                        </p>
                        <p>
                          <span className="text-muted">Pillar / format:</span>{" "}
                          {pillarLabel(brief.pillar)} · {formatLabel(brief.format)}
                        </p>
                        <p>
                          <span className="text-muted">Angle:</span>{" "}
                          {brief.angle}
                          {brief.angleType
                            ? ` (${ANGLE_TYPE_LABELS[brief.angleType] ?? brief.angleType})`
                            : ""}
                        </p>
                      </div>
                      <div>
                        <p>
                          <span className="text-muted">Pain point:</span>{" "}
                          {brief.painPoint}
                        </p>
                        <p>
                          <span className="text-muted">Objective:</span>{" "}
                          {brief.objective}
                        </p>
                        <p>
                          <span className="text-muted">Key message:</span>{" "}
                          {brief.keyMessage}
                        </p>
                        <p>
                          <span className="text-muted">Tone / style / depth:</span>{" "}
                          {brief.tone} · {settings.writingStyle} ·{" "}
                          {brief.technicalDepth}
                        </p>
                        <p>
                          <span className="text-muted">CTA:</span> {brief.cta} ·{" "}
                          <span className="text-muted">Max chars:</span>{" "}
                          {brief.maxCharacters}
                        </p>
                      </div>
                    </div>
                  ) : null}

                  {isEditing ? (
                    <div className="mt-2.5">
                      <textarea
                        className={`${textareaClass} min-h-32`}
                        value={editText}
                        maxLength={limit}
                        onChange={(event) => setEditText(event.target.value)}
                        aria-label="Edit post content"
                      />
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={`text-xs ${
                            editText.length > limit
                              ? "text-danger"
                              : "text-muted"
                          }`}
                        >
                          {editText.length}/{limit} characters
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            className={buttonSmall}
                            disabled={busy !== null}
                            onClick={() => setEditingId(null)}
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            className={buttonSmallPrimary}
                            disabled={busy !== null}
                            onClick={() => void saveEdit(post)}
                          >
                            {busy === `save-${post.id}`
                              ? "Saving..."
                              : "Save draft"}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-body">
                        {post.content}
                      </p>
                      {post.imageUrl ? (
                        <div className="mt-2 rounded-lg border border-line bg-paper/60 p-2">
                          <img
                            src={post.imageUrl}
                            alt="AI generated image"
                            className="w-full h-auto max-h-64 rounded-md object-cover"
                          />
                          <p className="mt-1 text-[0.625rem] text-muted text-center">
                            AI generated · attached to draft
                          </p>
                        </div>
                      ) : null}
                      <p
                        className={`mt-1 text-[0.6875rem] ${
                          charCount > limit ? "text-danger" : "text-muted"
                        }`}
                      >
                        {charCount}/{limit} characters
                      </p>
                    </>
                  )}

                  <div className="mt-3 grid gap-3 md:grid-cols-2">
                    <div className="rounded-lg border border-line bg-paper/60 p-3 text-[0.6875rem] leading-relaxed">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">
                          Quality score
                        </span>
                        <span className={`${badgeBase} ${quality.badgeClass}`}>
                          {formatScore(post.qualityScore)} · {quality.label}
                        </span>
                        {post.qualityScore !== null &&
                        post.qualityScore >= 80 &&
                        post.isPublishable ? (
                          <span className="text-muted">Publishable</span>
                        ) : (
                          <span className="text-warning">Needs review</span>
                        )}
                      </div>
                      {review ? (
                        <>
                          <p className="mt-1.5 text-body">{review.summary}</p>
                          <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-muted sm:grid-cols-3">
                            <span>Coherence: {review.coherenceScore}</span>
                            <span>Relevance: {review.relevanceScore}</span>
                            <span>Naturalness: {review.naturalnessScore}</span>
                            <span>Readability: {review.readabilityScore}</span>
                            <span>Originality: {review.originalityScore}</span>
                            <span>Accuracy: {review.accuracyScore}</span>
                          </div>
                          {review.issues.length > 0 ? (
                            <ul className="mt-2 list-none space-y-1">
                              {review.issues.slice(0, 4).map((issue, index) => (
                                <li key={`${issue.metric}-${index}`} className="text-body">
                                  <span className="font-medium text-ink">
                                    {issue.metric || issue.issueType}:
                                  </span>{" "}
                                  {issue.reason}
                                  {issue.recommendation
                                    ? ` — ${issue.recommendation}`
                                    : ""}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </>
                      ) : (
                        <p className="mt-1.5 text-muted">
                          No reviewer evaluation yet. Regenerate with AI to get
                          weighted metrics and reasons.
                        </p>
                      )}
                    </div>

                    <div className="rounded-lg border border-line bg-paper/60 p-3 text-[0.6875rem] leading-relaxed">
                      <p className="font-semibold text-ink">Duplicate info</p>
                      {duplicates.length > 0 ? (
                        <ul className="mt-1.5 space-y-1.5">
                          {duplicates.slice(0, 4).map((match, index) => (
                            <li key={`${match.postId}-${index}`} className="text-body">
                              <span className="font-medium text-ink">
                                {match.topic || "Existing post"}
                              </span>{" "}
                              · {(match.similarity * 100).toFixed(0)}% similarity
                              ({match.method}) — {match.reason}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-1.5 text-muted">
                          No duplicate similarity flagged against recent posts.
                          Duplicate detection never auto-deletes content.
                        </p>
                      )}
                      {alternativeHooks.length > 0 ? (
                        <div className="mt-3">
                          <p className="font-semibold text-ink">
                            Hook alternatives
                          </p>
                          <ul className="mt-1.5 space-y-1.5">
                            {alternativeHooks.slice(0, 4).map((hook, index) => (
                              <li key={`${hook.hookType}-${index}`}>
                                <button
                                  type="button"
                                  className="text-left text-accent hover:underline disabled:opacity-50"
                                  disabled={busy !== null || !canRegenerate}
                                  onClick={() => void changeHook(post, hook)}
                                >
                                  {hook.text}
                                </button>
                                <span className="ml-1 text-muted">
                                  ({HOOK_TYPE_LABELS[hook.hookType] ?? hook.hookType})
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  </div>

                  {post.rationale ? (
                    <p className="mt-2 text-xs text-muted">
                      Why this post: {post.rationale}
                    </p>
                  ) : null}
                  {post.errorMessage ? (
                    <p className="mt-2 text-xs text-danger">
                      {post.errorMessage}
                    </p>
                  ) : null}
                  {post.deleteError ? (
                    <p className="mt-2 text-xs text-danger">
                      Delete note: {post.deleteError}
                    </p>
                  ) : null}

                  {post.status === "published" ? (
                    <div className="mt-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                        <span>
                          Published{" "}
                          {post.publishedAt
                            ? formatDateTime(post.publishedAt)
                            : "recently"}
                        </span>
                        {post.latestInsight ? (
                          <span>
                            · Latest snapshot {post.latestInsight.stage}:{" "}
                            {formatCount(post.latestInsight.views)} views ·{" "}
                            {formatCount(post.latestInsight.engagement)}{" "}
                            engagement
                          </span>
                        ) : (
                          <span>· Waiting for first insight snapshot</span>
                        )}
                      </div>
                      <div className="grid gap-2 sm:grid-cols-3">
                        <InsightStage
                          label="T+1h"
                          insight={post.insights.find(
                            (item) => item.stage === "1h",
                          )}
                        />
                        <InsightStage
                          label="T+24h"
                          insight={post.insights.find(
                            (item) => item.stage === "24h",
                          )}
                        />
                        <InsightStage
                          label="T+72h"
                          insight={post.insights.find(
                            (item) => item.stage === "72h",
                          )}
                        />
                      </div>
                    </div>
                  ) : null}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {canEdit && !isEditing ? (
                      <button
                        type="button"
                        className={buttonSmall}
                        disabled={busy !== null}
                        onClick={() => startEdit(post)}
                      >
                        Edit
                      </button>
                    ) : null}
                    {canApprove ? (
                      <button
                        type="button"
                        className={buttonSmall}
                        disabled={busy !== null}
                        onClick={() => void approvePost(post)}
                      >
                        <IconCheck className="h-3.5 w-3.5" />
                        {busy === `approve-${post.id}`
                          ? "Approving..."
                          : "Approve"}
                      </button>
                    ) : null}
                    {canPublish ? (
                      <button
                        type="button"
                        className={buttonSmallPrimary}
                        disabled={busy !== null}
                        onClick={() => void publishPost(post)}
                      >
                        <IconSend className="h-3.5 w-3.5" />
                        {busy === `publish-${post.id}`
                          ? "Publishing..."
                          : "Publish now"}
                      </button>
                    ) : null}
                    {canRegenerate ? (
                      <>
                        <button
                          type="button"
                          className={buttonSmall}
                          disabled={busy !== null}
                          onClick={() => void regeneratePost(post)}
                        >
                          <IconSparkles className="h-3.5 w-3.5" />
                          {busy === `regenerate-${post.id}`
                            ? "Regenerating..."
                            : "Regenerate"}
                        </button>
                        <button
                          type="button"
                          className={buttonSmall}
                          disabled={busy !== null}
                          onClick={() => void generateImage(post)}
                        >
                          <IconImage className="h-3.5 w-3.5" />
                          {busy === `image-${post.id}`
                            ? "Generating..."
                            : "Generate image"}
                        </button>
                        <button
                          type="button"
                          className={buttonSmall}
                          disabled={busy !== null}
                          onClick={() => void changeAngle(post)}
                        >
                          {busy === `angle-${post.id}`
                            ? "Changing..."
                            : "Change angle"}
                        </button>
                        {(brief || hooks.length > 0) && alternativeHooks.length > 0 ? (
                          <button
                            type="button"
                            className={buttonSmall}
                            disabled={busy !== null}
                            onClick={() => void changeHook(post)}
                          >
                            {busy === `hook-${post.id}`
                              ? "Changing..."
                              : "Change hook"}
                          </button>
                        ) : null}
                      </>
                    ) : null}
                    {post.status === "published" ? (
                      <button
                        type="button"
                        className={buttonSmall}
                        disabled={busy !== null}
                        onClick={() => void refreshInsights(post)}
                      >
                        <IconRefresh className="h-3.5 w-3.5" />
                        {busy === `insights-${post.id}`
                          ? "Refreshing..."
                          : "Refresh insights"}
                      </button>
                    ) : null}
                    {canDelete ? (
                      <button
                        type="button"
                        className={`${buttonSmall} text-danger hover:border-[#f2c6c1] hover:bg-danger-soft`}
                        disabled={busy !== null}
                        onClick={() => void deletePost(post)}
                      >
                        <IconTrash className="h-3.5 w-3.5" />
                        {busy === `delete-${post.id}` ? "Deleting..." : "Delete"}
                      </button>
                    ) : null}
                    <span className="ml-auto text-[0.6875rem] text-muted">
                      Attempts: {post.attempts}
                      {post.remotePostId
                        ? ` · Threads ID ${post.remotePostId}`
                        : ""}
                    </span>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
