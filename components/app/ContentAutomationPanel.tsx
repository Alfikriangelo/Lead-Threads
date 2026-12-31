"use client";

import { useState } from "react";
import { apiRequest } from "@/lib/client";
import {
  CONTENT_STATUS_LABELS,
  formatLabel,
  formatWibHour,
  pillarLabel,
  type ContentDashboard,
  type ContentPostStatus,
  type ContentPostView,
  type ContentTickSummary,
} from "@/lib/content";
import { formatDateTime } from "@/lib/format";
import {
  IconAlert,
  IconCheck,
  IconClock,
  IconExternal,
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
  if (status === "approved") {
    return `${badgeBase} border-accent-line bg-accent-soft text-accent-dark`;
  }
  if (status === "failed") {
    return `${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`;
  }
  if (status === "skipped" || status === "deleted") {
    return `${badgeBase} border-line bg-paper text-muted`;
  }
  return `${badgeBase} border-[#f3e3b5] bg-warning-soft text-warning`;
}

function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(Math.round(value || 0));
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

  const limit = maxChars || data.maxChars || 500;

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
      "Draft approved. It will auto-publish in its scheduled window.",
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
    await runAction(
      "generate",
      "Manual tech draft generated. Review, edit, approve, or publish it below.",
      () =>
        apiRequest("/api/content/posts/generate", {
          method: "POST",
          json: {},
        }),
    );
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

  const { performance, slotSelection, settings, trends } = data;
  const connected = data.connectionStatus === "connected";

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className={pageTitleClass}>Tech Content</h1>
          <p className="mt-1 max-w-2xl text-sm text-body">
            Two standalone tech posts per WIB day, generated from trending or
            curated tech topics, measured with Threads insights, and scheduled
            at the hours that earn the most views.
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
                ? settings.autoPublish
                  ? "Auto-publish on"
                  : "Review before publishing"
                : "Paused"}
            </span>
          </div>
        </div>
        <div className={`${cardPad} space-y-5`}>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            {[
              { label: "Posts", value: formatCount(performance.totalPosts) },
              {
                label: "Published",
                value: formatCount(performance.publishedPosts),
              },
              { label: "Drafts", value: formatCount(performance.draftPosts) },
              {
                label: "With insights",
                value: formatCount(performance.insightsCollected),
              },
              {
                label: "Total views",
                value: formatCount(performance.totalViews),
              },
              {
                label: "Avg views",
                value: formatCount(performance.averageViews),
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
                      ? `Learning · ${slotSelection.sampleSize} samples`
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
                  Publish and collect insights to reveal winning pillars and
                  formats.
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
              Preview, edit under {limit} characters, approve, publish, refresh
              insights, or delete app-created posts.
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
                tech draft to preview the workflow now.
              </p>
            </div>
          ) : (
            data.posts.map((post) => {
              const isEditing = editingId === post.id;
              const canEdit =
                post.status === "draft" ||
                post.status === "approved" ||
                post.status === "failed";
              const canPublish =
                post.status === "draft" ||
                post.status === "approved" ||
                post.status === "failed" ||
                post.status === "skipped";
              const canDelete =
                post.status !== "publishing" && post.status !== "deleted";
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
                    <span className="text-xs text-muted">
                      Slot {post.wibDate} · {formatWibHour(post.wibHour)} ·{" "}
                      {post.modelProvider}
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
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-body">
                      {post.content}
                    </p>
                  )}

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
                    {post.status === "draft" ? (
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
