import type {
  AnalysisFeedback,
  DataSource,
  LeadCategory,
  LeadStatus,
  Priority,
  SearchScheduleRunStatus,
  SearchStatus,
  ThreadsCommunityId,
} from "@/lib/domain";
import {
  DATA_SOURCE_LABELS,
  SEARCH_STATUS_LABELS,
  getThreadsCommunity,
  normalizeSearchSource,
} from "@/lib/domain";
import type { ConnectorStatusState } from "@/lib/connectors/types";
import {
  IconAlert,
  IconCheck,
  IconClock,
  IconHome,
  IconLink,
  IconRefresh,
  IconSearch,
  IconShield,
  IconSparkles,
  IconTarget,
  IconThumbDown,
  IconThumbUp,
} from "./icons";
import { badgeBase } from "./ui";

export function PriorityBadge({ priority }: { priority: Priority }) {
  const tone =
    priority === "High"
      ? "border-accent-line bg-accent-soft text-accent-dark"
      : priority === "Medium"
        ? "border-[#f0d49b] bg-warning-soft text-warning"
        : "border-line bg-paper text-muted";
  return <span className={`${badgeBase} ${tone}`}>{priority} priority</span>;
}

export function StatusBadge({ status }: { status: LeadStatus }) {
  const tone =
    status === "New"
      ? "border-accent-line bg-accent-soft text-accent-dark"
      : status === "Qualified"
        ? "border-[#bfe3d2] bg-positive-soft text-positive"
        : status === "Contacted"
          ? "border-[#c9dcfb] bg-[#e8f0fe] text-[#1a4fa0]"
          : status === "Converted"
            ? "border-positive bg-positive text-white"
            : "border-line bg-paper text-muted";
  return <span className={`${badgeBase} ${tone}`}>{status}</span>;
}

export function CategoryBadge({ category }: { category: LeadCategory }) {
  const tone =
    category === "Not Relevant"
      ? "border-line bg-paper text-muted"
      : category === "General Business Discussion"
        ? "border-[#e3d6bd] bg-[#fbf6ec] text-warning"
        : "border-line-strong bg-surface text-body";
  return (
    <span className={`${badgeBase} ${tone}`}>
      <IconTarget className="h-3.5 w-3.5" />
      {category}
    </span>
  );
}

export function SourceBadge({ source }: { source: DataSource }) {
  // Legacy history or schedule rows may still carry threads_home_feed; the UI
  // presents the combined live Threads source and shows per-post origin badges.
  const effective = normalizeSearchSource(source) ?? source;
  const tone =
    effective === "threads"
      ? "border-ink bg-ink text-white"
      : effective === "manual"
        ? "border-[#f0d49b] bg-warning-soft text-warning"
        : effective === "ckelepel_threads"
          ? "border-accent-line bg-accent-soft text-accent-dark"
          : "border-line bg-paper text-body";
  const icon =
    effective === "threads" ? (
      <IconLink className="h-3.5 w-3.5" />
    ) : effective === "manual" ? (
      <IconCheck className="h-3.5 w-3.5" />
    ) : effective === "ckelepel_threads" ? (
      <IconShield className="h-3.5 w-3.5" />
    ) : (
      <IconSparkles className="h-3.5 w-3.5" />
    );
  return (
    <span className={`${badgeBase} ${tone}`}>
      {icon}
      {DATA_SOURCE_LABELS[effective]}
    </span>
  );
}

/**
 * Explicit result-origin badge for search result cards: distinguishes posts
 * found through normal public Threads search from posts found on the owner's
 * Threads home feed. Non-live sources fall back to their regular source badge.
 */
export function ResultOriginBadge({
  source,
  communityId,
}: {
  source: DataSource;
  communityId?: ThreadsCommunityId | null;
}) {
  const community = getThreadsCommunity(communityId);
  if (community) {
    return (
      <span
        className={`${badgeBase} border-[#c9dcfb] bg-[#e8f0fe] text-[#1a4fa0]`}
        title={`Found in the ${community.name} Threads Community`}
      >
        <IconSparkles className="h-3.5 w-3.5" />
        {community.name}
      </span>
    );
  }
  if (source === "threads_home_feed") {
    return (
      <span
        className={`${badgeBase} border-[#f0d49b] bg-warning-soft text-warning`}
        title="Found through your Threads home feed"
      >
        <IconHome className="h-3.5 w-3.5" />
        Home feed
      </span>
    );
  }
  if (source === "ckelepel_threads" || source === "threads") {
    return (
      <span
        className={`${badgeBase} border-accent-line bg-accent-soft text-accent-dark`}
        title="Found through normal public Threads search"
      >
        <IconSearch className="h-3.5 w-3.5" />
        Normal search
      </span>
    );
  }
  return <SourceBadge source={source} />;
}

export function TestDataBadge() {
  return (
    <span
      className={`${badgeBase} border-[#f0d49b] bg-warning-soft text-warning`}
    >
      <IconSparkles className="h-3.5 w-3.5" />
      Test data
    </span>
  );
}

const CONNECTOR_STATE_LABELS: Record<ConnectorStatusState, string> = {
  available: "Available",
  connected: "Connected",
  not_connected: "Not connected",
  expired: "Expired",
  disabled: "Unavailable",
  authorization_pending: "Unavailable",
  not_configured: "Unavailable",
  unavailable: "Unavailable",
};

export function ConnectorStateBadge({
  state,
}: {
  state: ConnectorStatusState;
}) {
  const positive = state === "available" || state === "connected";
  const warning = state === "expired" || state === "authorization_pending";
  const tone = positive
    ? "border-[#bfe3d2] bg-positive-soft text-positive"
    : warning
      ? "border-[#f0d49b] bg-warning-soft text-warning"
      : "border-line bg-paper text-muted";
  return (
    <span className={`${badgeBase} ${tone}`}>
      {CONNECTOR_STATE_LABELS[state]}
    </span>
  );
}

export function SearchStatusBadge({ status }: { status: SearchStatus }) {
  const active = status === "queued" || status === "running";
  const tone = active
    ? "border-accent-line bg-accent-soft text-accent-dark"
    : status === "completed"
      ? "border-[#bfe3d2] bg-positive-soft text-positive"
      : status === "empty"
        ? "border-line bg-paper text-muted"
        : status === "rate_limited" || status === "partial"
          ? "border-[#f0d49b] bg-warning-soft text-warning"
          : "border-[#f2c6c1] bg-danger-soft text-danger";
  const icon =
    status === "completed" ? (
      <IconCheck className="h-3.5 w-3.5" />
    ) : active ? (
      <IconRefresh
        className={`h-3.5 w-3.5 ${status === "running" ? "animate-spin" : ""}`}
      />
    ) : status === "rate_limited" || status === "partial" ? (
      <IconClock className="h-3.5 w-3.5" />
    ) : status === "failed" ? (
      <IconRefresh className="h-3.5 w-3.5" />
    ) : null;
  return (
    <span className={`${badgeBase} ${tone}`}>
      {icon}
      {SEARCH_STATUS_LABELS[status]}
    </span>
  );
}

export function ScheduleRunStatusBadge({
  status,
}: {
  status: SearchScheduleRunStatus;
}) {
  const tone =
    status === "success"
      ? "border-[#bfe3d2] bg-positive-soft text-positive"
      : status === "partial"
        ? "border-[#f0d49b] bg-warning-soft text-warning"
        : "border-[#f2c6c1] bg-danger-soft text-danger";
  const label =
    status === "success"
      ? "Succeeded"
      : status === "partial"
        ? "Finished with notes"
        : "Failed";
  return (
    <span className={`${badgeBase} ${tone}`}>
      {status === "success" ? (
        <IconCheck className="h-3.5 w-3.5" />
      ) : status === "partial" ? (
        <IconClock className="h-3.5 w-3.5" />
      ) : (
        <IconAlert className="h-3.5 w-3.5" />
      )}
      {label}
    </span>
  );
}

export function ProviderBadge({ provider }: { provider: string }) {
  const model = provider.startsWith("groq:")
    ? provider.slice("groq:".length).trim()
    : "";
  const label = model
    ? model
    : provider === "demo-heuristic"
      ? "Built-in analyzer"
      : "AI";
  return (
    <span className={`${badgeBase} border-line bg-paper text-muted`}>
      <IconSparkles className="h-3.5 w-3.5" />
      {label}
    </span>
  );
}

export function FeedbackBadge({
  feedback,
}: {
  feedback: AnalysisFeedback | null;
}) {
  if (!feedback) return null;
  const relevant = feedback === "relevant";
  return (
    <span
      className={`${badgeBase} ${
        relevant
          ? "border-[#bfe3d2] bg-positive-soft text-positive"
          : "border-[#f2c6c1] bg-danger-soft text-danger"
      }`}
    >
      {relevant ? (
        <IconThumbUp className="h-3.5 w-3.5" />
      ) : (
        <IconThumbDown className="h-3.5 w-3.5" />
      )}
      {relevant ? "Marked relevant" : "Marked not relevant"}
    </span>
  );
}
