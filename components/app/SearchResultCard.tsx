"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { apiRequest } from "@/lib/client";
import type { SearchResultItem } from "@/lib/domain";
import { formatDateTime } from "@/lib/format";
import AnalysisFeedback from "./AnalysisFeedback";
import {
  CategoryBadge,
  PriorityBadge,
  ResultOriginBadge,
  TestDataBadge,
} from "./Badges";
import ScoreBars from "./ScoreBars";
import {
  IconAlert,
  IconArrowRight,
  IconCheck,
  IconExternal,
  IconRefresh,
} from "./icons";
import {
  alertErrorClass,
  badgeBase,
  buttonSmall,
  buttonSmallPrimary,
  tableCellClass,
  tableRowClass,
} from "./ui";

function PostDetails({
  item,
  dense = false,
}: {
  item: SearchResultItem;
  dense?: boolean;
}) {
  const { post } = item;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ResultOriginBadge
          source={post.source}
          communityId={post.communityId}
        />
        {post.source === "demo" ? <TestDataBadge /> : null}
        <span className="ml-auto whitespace-nowrap text-[0.6875rem] tabular-nums text-muted">
          {post.publishedAt ? (
            <time dateTime={post.publishedAt}>
              {formatDateTime(post.publishedAt)}
            </time>
          ) : (
            "No date"
          )}
        </span>
      </div>
      <p
        className={`break-words font-semibold text-ink ${
          dense ? "text-[0.8125rem]" : "text-sm"
        }`}
      >
        {post.authorIdentifier ? `@${post.authorIdentifier}` : "Unknown author"}
      </p>
      <p className="whitespace-pre-line break-words text-[0.8125rem] leading-relaxed text-body">
        {post.content}
      </p>
      {post.permalink ? (
        dense ? (
          <a
            href={post.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-accent underline-offset-4 hover:underline"
          >
            Open post
            <IconExternal className="h-3.5 w-3.5" />
          </a>
        ) : (
          <a
            href={post.permalink}
            target="_blank"
            rel="noopener noreferrer"
            className={`${buttonSmall} w-fit px-3 text-xs`}
          >
            Open post
            <IconExternal className="h-3.5 w-3.5" />
          </a>
        )
      ) : null}
    </div>
  );
}

function AnalysisDetails({
  item,
  analyze,
  aiAnalysisCap,
  variant,
}: {
  item: SearchResultItem;
  analyze: boolean;
  aiAnalysisCap: number;
  variant: "card" | "row";
}) {
  const { analysis } = item;
  const analysisStatus =
    item.analysisStatus ??
    (analysis ? "completed" : item.analysisError ? "failed" : "pending");
  const dense = variant === "row";

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {analysis ? (
          <>
            <PriorityBadge priority={analysis.priority} />
            <CategoryBadge category={analysis.classification} />
            <span
              className={`${badgeBase} border-accent-line bg-accent-soft font-semibold tabular-nums text-accent-dark`}
            >
              {analysis.score}/100
            </span>
          </>
        ) : analysisStatus === "pending" || analysisStatus === "running" ? (
          <span
            className={`${badgeBase} border-accent-line bg-accent-soft text-accent-dark`}
          >
            <IconRefresh className="h-3 w-3 animate-spin" />
            {analysisStatus === "running"
              ? "Analyzing..."
              : item.analysisDeferred
                ? "Queued in background"
                : "Queued for AI"}
          </span>
        ) : analysisStatus === "failed" ? (
          <span
            className={`${badgeBase} border-[#f2c6c1] bg-danger-soft text-danger`}
          >
            <IconAlert className="h-3 w-3" />
            Analysis failed
          </span>
        ) : (
          <span className={`${badgeBase} border-line bg-paper text-muted`}>
            Not analyzed
          </span>
        )}
      </div>

      {analysis ? (
        <>
          <div className="space-y-1">
            <p className="break-words text-[0.8125rem] font-semibold leading-snug text-ink">
              {analysis.intent}
            </p>
            <p className="break-words text-[0.8125rem] leading-relaxed text-body">
              {analysis.explanation}
            </p>
          </div>
          {dense ? (
            <div className="border-t border-line pt-2.5">
              <ScoreBars analysis={analysis} inline />
            </div>
          ) : (
            <ScoreBars analysis={analysis} compact />
          )}
          <AnalysisFeedback
            analysisId={analysis.id}
            initialFeedback={analysis.feedback}
            compact
          />
        </>
      ) : (
        <div className="flex items-start gap-2 rounded-control bg-paper/70 p-3 text-xs leading-relaxed text-muted">
          {analysisStatus === "pending" || analysisStatus === "running" ? (
            <IconRefresh className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-accent" />
          ) : (
            <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          )}
          <span>
            {analysisStatus === "pending" || analysisStatus === "running" ? (
              <>
                {item.analysisDeferred
                  ? "Queued for background analysis."
                  : "Analyzing this post."}{" "}
                This row updates automatically when it completes.
              </>
            ) : analysisStatus === "failed" ? (
              <>
                <span className="font-medium text-ink">AI analysis failed. </span>
                {item.analysisError ?? "The analysis could not be completed."}
              </>
            ) : item.analysisError ? (
              <>
                <span className="font-medium text-ink">
                  {analysisStatus === "skipped"
                    ? "Not analyzed. "
                    : "AI unavailable. "}
                </span>
                {item.analysisError}
              </>
            ) : analyze ? (
              <>
                Queued for AI analysis. The first {aiAnalysisCap} prioritized
                results are processed first.
              </>
            ) : (
              "AI analysis was off for this search."
            )}
          </span>
        </div>
      )}
    </div>
  );
}

export default function SearchResultCard({
  item,
  analyze = true,
  aiAnalysisCap = 10,
  variant = "row",
}: {
  item: SearchResultItem;
  analyze?: boolean;
  aiAnalysisCap?: number;
  variant?: "row" | "card";
}) {
  const router = useRouter();
  const { post, analysis } = item;
  const analysisStatus =
    item.analysisStatus ??
    (analysis ? "completed" : item.analysisError ? "failed" : "pending");
  const canSave =
    Boolean(analysis) ||
    analysisStatus === "failed" ||
    analysisStatus === "skipped";
  const [leadId, setLeadId] = useState<string | null>(item.leadId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  async function saveLead() {
    if (saving || !canSave || leadId) return;
    setSaveError(null);
    setSaving(true);
    const result = await apiRequest<{ lead: { id: string } }>("/api/leads", {
      method: "POST",
      json: analysis
        ? { postId: post.id, analysisId: analysis.id }
        : { postId: post.id },
    });
    setSaving(false);
    if (!result.ok) {
      setSaveError(result.error.message);
      return;
    }
    setLeadId(result.data.lead.id);
    router.refresh();
  }

  const dense = variant === "row";

  const actions = leadId ? (
    <Link
      href={`/leads/${leadId}`}
      className={`${buttonSmall} ${
        dense ? "w-full px-3 text-xs" : "min-h-11 w-full justify-center px-3 text-xs"
      } text-positive`}
    >
      <IconCheck className="h-3.5 w-3.5" />
      Saved
      <IconArrowRight className="h-3.5 w-3.5" />
    </Link>
  ) : canSave ? (
    <button
      type="button"
      className={`${buttonSmallPrimary} ${
        dense ? "w-full px-3 text-xs" : "min-h-11 w-full justify-center px-3 text-xs"
      }`}
      onClick={() => void saveLead()}
      disabled={saving}
    >
      {saving ? "Saving..." : "Save as lead"}
    </button>
  ) : (
    <span className="text-xs text-muted">Awaiting analysis</span>
  );

  const saveErrorBlock = saveError ? (
    <div className={`${alertErrorClass} mt-2 text-xs`} role="alert">
      <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{saveError}</span>
    </div>
  ) : null;

  if (variant === "card") {
    return (
      <li className="min-w-0 rounded-card border border-line bg-surface p-4">
        <PostDetails item={item} />
        <div className="mt-3 border-t border-line pt-3">
          <AnalysisDetails
            item={item}
            analyze={analyze}
            aiAnalysisCap={aiAnalysisCap}
            variant="card"
          />
          {saveErrorBlock}
          <div className="mt-3.5">{actions}</div>
        </div>
      </li>
    );
  }

  return (
    <tr className={tableRowClass}>
      <td className={tableCellClass}>
        <PostDetails item={item} dense />
      </td>
      <td className={tableCellClass}>
        <AnalysisDetails
          item={item}
          analyze={analyze}
          aiAnalysisCap={aiAnalysisCap}
          variant="row"
        />
        {saveErrorBlock}
      </td>
      <td className={tableCellClass}>{actions}</td>
    </tr>
  );
}
